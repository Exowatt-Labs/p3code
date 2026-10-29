// @effect-diagnostics nodeBuiltinImport:off -- Isolated fake child-process streams; no helper is spawned.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import { expect, it, vi } from "vite-plus/test";

import { PhononHelperError, PhononHelperProcess } from "./PhononHelperProcess.ts";

function startFakeHelper() {
  const requests: Record<string, unknown>[] = [];
  const child = Object.assign(new NodeEvents.EventEmitter(), {
    stdin: new NodeStream.PassThrough(),
    stdout: new NodeStream.PassThrough(),
    stderr: new NodeStream.PassThrough(),
    kill: vi.fn(() => true),
  });
  const received = new NodeStream.PassThrough();
  child.stdin.pipe(received);
  const nextRequest = () =>
    new Promise<Record<string, unknown>>((resolve) => {
      received.once("data", (chunk: Buffer) => {
        const request = JSON.parse(chunk.toString("utf8").trim()) as Record<string, unknown>;
        requests.push(request);
        resolve(request);
      });
    });
  const send = (message: Record<string, unknown>) =>
    child.stdout.write(`${JSON.stringify(message)}\n`);
  const progress: string[] = [];
  const spawn = vi.fn(() => child);
  const helper = new PhononHelperProcess({
    helperPath: "/app/phonon-helper/p3-phonon-helper",
    modelDir: "/models/phonon-2/rev",
    onProgress: (phase) => progress.push(phase),
    spawn,
  });
  return { helper, child, send, nextRequest, progress, spawn, requests };
}

it("spawns the helper on the model folder and reports load progress until ready", async () => {
  const { helper, send, progress, spawn } = startFakeHelper();

  send({ event: "progress", phase: "loading enc_15s", t: 0.1 });
  send({ event: "ready", loadMs: 340, compileMs: 0 });

  await expect(helper.ready).resolves.toEqual({ loadMs: 340, compileMs: 0 });
  expect(progress).toEqual(["loading enc_15s"]);
  expect(spawn).toHaveBeenCalledWith("/app/phonon-helper/p3-phonon-helper", [
    "/models/phonon-2/rev",
  ]);
});

it("sends a transcribe request with the PCM path and resolves with the reply", async () => {
  const { helper, send, nextRequest } = startFakeHelper();
  send({ event: "ready", loadMs: 1, compileMs: 0 });

  const transcription = helper.transcribePcmFile("/tmp/p3-phonon/a.f32");
  const request = await nextRequest();
  send({ id: request.id, text: "hello world", ms: 12, audioS: 1.5 });

  expect(request).toMatchObject({ op: "transcribe", pcmPath: "/tmp/p3-phonon/a.f32" });
  await expect(transcription).resolves.toEqual({ text: "hello world", ms: 12 });
});

it("rejects a request the helper answers with an error", async () => {
  const { helper, send, nextRequest } = startFakeHelper();
  send({ event: "ready", loadMs: 1, compileMs: 0 });

  const transcription = helper.transcribePcmFile("/tmp/missing.f32");
  const request = await nextRequest();
  send({ id: request.id, error: "The file couldn't be opened." });

  await expect(transcription).rejects.toThrow(
    new PhononHelperError("The file couldn't be opened."),
  );
});

it("rejects loading when the helper reports a fatal error", async () => {
  const { helper, send } = startFakeHelper();

  send({ event: "fatal", error: "decoder.bin was exported from a different container" });

  await expect(helper.ready).rejects.toThrow("decoder.bin was exported from a different container");
});

it("treats a stdin error (e.g. EPIPE) as the helper going away, without throwing unhandled", async () => {
  const { helper, child, send, nextRequest } = startFakeHelper();
  send({ event: "ready", loadMs: 1, compileMs: 0 });
  const exits: Error[] = [];
  helper.onExit((error) => exits.push(error));

  const transcription = helper.transcribePcmFile("/tmp/a.f32");
  await nextRequest();
  child.stdin.emit("error", new Error("EPIPE"));

  await expect(transcription).rejects.toThrow(PhononHelperError);
  expect(helper.isRunning).toBe(false);
  expect(exits).toHaveLength(1);
});

it("treats a stdout error as the helper going away", async () => {
  const { helper, child, send, nextRequest } = startFakeHelper();
  send({ event: "ready", loadMs: 1, compileMs: 0 });
  const exits: Error[] = [];
  helper.onExit((error) => exits.push(error));

  const transcription = helper.transcribePcmFile("/tmp/a.f32");
  await nextRequest();
  child.stdout.emit("error", new Error("stream error"));

  await expect(transcription).rejects.toThrow(PhononHelperError);
  expect(helper.isRunning).toBe(false);
  expect(exits).toHaveLength(1);
});

it("fails pending work and reports the exit when the helper dies", async () => {
  const { helper, child, send, nextRequest } = startFakeHelper();
  send({ event: "ready", loadMs: 1, compileMs: 0 });
  const exits: Error[] = [];
  helper.onExit((error) => exits.push(error));

  const transcription = helper.transcribePcmFile("/tmp/a.f32");
  await nextRequest();
  const stderrSeen = new Promise<void>((resolve) => child.stderr.once("data", () => resolve()));
  child.stderr.write("p3-phonon-helper: out of memory\n");
  await stderrSeen;
  child.emit("exit", null, "SIGKILL");

  await expect(transcription).rejects.toThrow(
    "The Phonon helper exited (SIGKILL): p3-phonon-helper: out of memory",
  );
  expect(helper.isRunning).toBe(false);
  expect(exits).toHaveLength(1);
  await expect(helper.request("status")).rejects.toThrow(PhononHelperError);
});
