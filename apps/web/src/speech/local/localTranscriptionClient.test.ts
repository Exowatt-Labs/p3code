import { expect, it } from "vite-plus/test";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import { LocalTranscriptionClient, type LocalVoiceWorkerLike } from "./localTranscriptionClient";
import type { LocalVoiceWorkerRequest, LocalVoiceWorkerResponse } from "./workerProtocol";

/** A fake, in-process "worker" driven entirely by the test: no real Worker, no transformers.js. */
function createFakeWorker() {
  const messageListeners: Array<(event: MessageEvent<LocalVoiceWorkerResponse>) => void> = [];
  const errorListeners: Array<() => void> = [];
  const sent: LocalVoiceWorkerRequest[] = [];
  let terminated = false;

  const worker: LocalVoiceWorkerLike = {
    postMessage(message) {
      sent.push(message);
    },
    addEventListener(type: "message" | "error", listener: never) {
      if (type === "message") messageListeners.push(listener);
      else errorListeners.push(listener);
    },
    terminate() {
      terminated = true;
    },
  };

  return {
    worker,
    sent,
    isTerminated: () => terminated,
    emit(response: LocalVoiceWorkerResponse) {
      for (const listener of messageListeners) {
        listener({ data: response } as MessageEvent<LocalVoiceWorkerResponse>);
      }
    },
    emitError() {
      for (const listener of errorListeners) listener();
    },
  };
}

it("matches responses back to their request by id", async () => {
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({ createWorker: () => fake.worker });

  const statusPromise = client.status("moonshine-base");
  expect(fake.sent).toEqual([{ id: 1, type: "status", modelId: "moonshine-base" }]);

  fake.emit({ id: 1, type: "status-result", result: { cached: true, sizeBytes: 1_000 } });
  await expect(statusPromise).resolves.toEqual({ cached: true, sizeBytes: 1_000 });
});

it("reuses one worker across multiple calls and assigns increasing ids", async () => {
  let createCount = 0;
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({
    createWorker: () => {
      createCount++;
      return fake.worker;
    },
  });

  const first = client.status("moonshine-base");
  fake.emit({ id: 1, type: "status-result", result: { cached: false, sizeBytes: 0 } });
  await first;

  const second = client.status("whisper-large-v3-turbo");
  expect(fake.sent[1]).toEqual({ id: 2, type: "status", modelId: "whisper-large-v3-turbo" });
  fake.emit({ id: 2, type: "status-result", result: { cached: true, sizeBytes: 500 } });
  await second;

  expect(createCount).toBe(1);
});

it("routes download-progress messages to the onProgress callback without resolving", async () => {
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({ createWorker: () => fake.worker });
  const progressUpdates: Array<{ downloaded: number; total: number }> = [];

  const downloadPromise = client.download("moonshine-base", (progress) =>
    progressUpdates.push(progress),
  );

  fake.emit({ id: 1, type: "download-progress", progress: { downloaded: 10, total: 100 } });
  fake.emit({ id: 1, type: "download-progress", progress: { downloaded: 50, total: 100 } });
  expect(progressUpdates).toEqual([
    { downloaded: 10, total: 100 },
    { downloaded: 50, total: 100 },
  ]);

  fake.emit({ id: 1, type: "download-result", result: { sizeBytes: 1_234 } });
  await expect(downloadPromise).resolves.toEqual({ sizeBytes: 1_234 });
});

it("rejects the pending call when the worker reports an error", async () => {
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({ createWorker: () => fake.worker });

  const transcribePromise = client.transcribe("moonshine-base", 16_000, new Float32Array([0]));
  fake.emit({ id: 1, type: "error", message: "model failed to load" });

  await expect(transcribePromise).rejects.toThrow("model failed to load");
});

it("rejects with a VoiceTranscriptionError when the worker reports a model-unavailable error, so transcribeWavLocally never re-downloads it", async () => {
  // Finding: a transcribe for a model deleted mid-recording must surface a
  // specific, actionable error rather than the generic transcription-failed one.
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({ createWorker: () => fake.worker });

  const transcribePromise = client.transcribe("moonshine-base", 16_000, new Float32Array([0]));
  fake.emit({
    id: 1,
    type: "error",
    message:
      "The local dictation model was deleted. Download it again in Settings \u203a General \u203a Dictation.",
    code: "model-unavailable",
  });

  const error = await transcribePromise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(VoiceTranscriptionError);
  expect((error as VoiceTranscriptionError).code).toBe("unavailable");
  expect((error as Error).message).toContain("The local dictation model was deleted");
});

it("fails every pending call when the worker itself errors", async () => {
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({ createWorker: () => fake.worker });

  const first = client.status("moonshine-base");
  const second = client.status("whisper-large-v3-turbo");
  fake.emitError();

  await expect(first).rejects.toThrow(/crashed/);
  await expect(second).rejects.toThrow(/crashed/);
});

it("deletes a model and reports freed bytes", async () => {
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({ createWorker: () => fake.worker });

  const deletePromise = client.deleteModel("moonshine-base");
  expect(fake.sent).toEqual([{ id: 1, type: "delete", modelId: "moonshine-base" }]);
  fake.emit({ id: 1, type: "delete-result", result: { freedBytes: 2_048 } });

  await expect(deletePromise).resolves.toEqual({ freedBytes: 2_048 });
});

it("terminates and drops the worker on an error event, so the next call spawns a fresh one", async () => {
  const fakeOne = createFakeWorker();
  const fakeTwo = createFakeWorker();
  let createCount = 0;
  const client = new LocalTranscriptionClient({
    createWorker: () => (++createCount === 1 ? fakeOne.worker : fakeTwo.worker),
  });

  const pending = client.status("moonshine-base");
  fakeOne.emitError();
  await expect(pending).rejects.toThrow(/crashed/);
  expect(fakeOne.isTerminated()).toBe(true);

  const second = client.status("whisper-large-v3-turbo");
  expect(createCount).toBe(2);
  fakeTwo.emit({ id: 2, type: "status-result", result: { cached: false, sizeBytes: 0 } });
  await expect(second).resolves.toEqual({ cached: false, sizeBytes: 0 });
});

it("terminates the worker and fails pending calls on resetForTests", async () => {
  const fake = createFakeWorker();
  const client = new LocalTranscriptionClient({ createWorker: () => fake.worker });

  const pending = client.status("moonshine-base");
  client.resetForTests();

  await expect(pending).rejects.toThrow(/reset/);
  expect(fake.isTerminated()).toBe(true);
});
