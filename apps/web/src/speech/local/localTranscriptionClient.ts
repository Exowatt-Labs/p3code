import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import type { AggregatedDownloadProgress } from "./progressAggregator";
import type {
  LocalVoiceDeleteResult,
  LocalVoiceDownloadResult,
  LocalVoiceModelStatusResult,
  LocalVoiceWorkerRequest,
  LocalVoiceWorkerRequestWithoutId,
  LocalVoiceWorkerResponse,
} from "./workerProtocol";

/**
 * The slice of the DOM `Worker` API the client needs. Lets tests inject a
 * fake worker instead of spinning up the real one (which would dynamic-import
 * `@huggingface/transformers` and hit the network).
 */
export type LocalVoiceWorkerLike = {
  postMessage(message: LocalVoiceWorkerRequest): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<LocalVoiceWorkerResponse>) => void,
  ): void;
  addEventListener(type: "error", listener: (event: ErrorEvent | Event) => void): void;
  terminate(): void;
};

export type LocalTranscriptionClientDependencies = {
  readonly createWorker: () => LocalVoiceWorkerLike;
};

/** The subset `LocalModelStatusStore` depends on; satisfied structurally by the real client or a test fake. */
export type LocalTranscriptionClientLike = Pick<
  LocalTranscriptionClient,
  "status" | "download" | "deleteModel"
>;

function createRealWorker(): LocalVoiceWorkerLike {
  return new Worker(new URL("./transcription.worker.ts", import.meta.url), { type: "module" });
}

/**
 * Owns the single, reused local-dictation Worker. One pipeline per model
 * stays loaded inside the worker, so this client's job is request/response
 * multiplexing (via `id`) over the worker's single message channel.
 */
export class LocalTranscriptionClient {
  private readonly createWorker: () => LocalVoiceWorkerLike;
  private worker: LocalVoiceWorkerLike | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (response: LocalVoiceWorkerResponse) => void;
      readonly reject: (error: Error) => void;
      readonly onProgress?: (progress: AggregatedDownloadProgress) => void;
    }
  >();

  constructor(
    dependencies: LocalTranscriptionClientDependencies = { createWorker: createRealWorker },
  ) {
    this.createWorker = dependencies.createWorker;
  }

  private ensureWorker(): LocalVoiceWorkerLike {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.addEventListener("message", (event) => {
      this.handleResponse(event.data);
    });
    worker.addEventListener("error", () => {
      this.failAllPending("The local transcription worker crashed.");
      // Drop the crashed worker: the next call spawns a fresh one instead of
      // posting into a worker that already failed.
      if (this.worker === worker) {
        worker.terminate();
        this.worker = null;
      }
    });
    this.worker = worker;
    return worker;
  }

  private handleResponse(response: LocalVoiceWorkerResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    if (response.type === "download-progress") {
      entry.onProgress?.(response.progress);
      return;
    }
    this.pending.delete(response.id);
    if (response.type === "error") {
      entry.reject(
        response.code === "model-unavailable"
          ? new VoiceTranscriptionError("unavailable", response.message)
          : new Error(response.message),
      );
      return;
    }
    entry.resolve(response);
  }

  private failAllPending(message: string): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.reject(new Error(message));
  }

  private send<R extends LocalVoiceWorkerResponse["type"]>(
    request: LocalVoiceWorkerRequestWithoutId,
    expected: R,
    onProgress?: (progress: AggregatedDownloadProgress) => void,
  ): Promise<Extract<LocalVoiceWorkerResponse, { type: R }>> {
    const worker = this.ensureWorker();
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (response) => {
          if (response.type !== expected) {
            reject(new Error(`Unexpected local transcription worker response: ${response.type}`));
            return;
          }
          resolve(response as Extract<LocalVoiceWorkerResponse, { type: R }>);
        },
        reject,
        ...(onProgress ? { onProgress } : {}),
      });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage has no targetOrigin param; that's window.postMessage only
      worker.postMessage({ ...request, id } as LocalVoiceWorkerRequest);
    });
  }

  async status(modelId: ExowattLocalVoiceModel): Promise<LocalVoiceModelStatusResult> {
    const response = await this.send({ type: "status", modelId }, "status-result");
    return response.result;
  }

  async download(
    modelId: ExowattLocalVoiceModel,
    onProgress?: (progress: AggregatedDownloadProgress) => void,
  ): Promise<LocalVoiceDownloadResult> {
    const response = await this.send({ type: "download", modelId }, "download-result", onProgress);
    return response.result;
  }

  async transcribe(
    modelId: ExowattLocalVoiceModel,
    sampleRate: number,
    audio: Float32Array,
  ): Promise<string> {
    const request: LocalVoiceWorkerRequestWithoutId = {
      type: "transcribe",
      modelId,
      sampleRate,
      audio,
    };
    const response = await this.send(request, "transcribe-result");
    return response.text;
  }

  async deleteModel(modelId: ExowattLocalVoiceModel): Promise<LocalVoiceDeleteResult> {
    const response = await this.send({ type: "delete", modelId }, "delete-result");
    return response.result;
  }

  /** Test-only: drops the worker instance so the next call creates a fresh one. */
  resetForTests(): void {
    this.worker?.terminate();
    this.worker = null;
    this.failAllPending("Local transcription client reset.");
  }
}

export const localTranscriptionClient = new LocalTranscriptionClient();
