// @effect-diagnostics nodeBuiltinImport:off extendsNativeError:off -- Plain-TypeScript errors, mapped at the Effect boundary. Owns the native helper child process and its stdio protocol, no shell.
// Exowatt: client for native/phonon-helper's line-delimited JSON protocol
// (documented in its main.swift). One process keeps Phonon-2 resident; the
// helper answers requests one at a time and in order.
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";
import * as NodeReadline from "node:readline";

export interface PhononHelperChild {
  readonly stdin: NodeStream.Writable | null;
  readonly stdout: NodeStream.Readable | null;
  readonly stderr: NodeStream.Readable | null;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  kill(signal?: NodeJS.Signals): boolean;
}

export type PhononHelperSpawn = (command: string, args: readonly string[]) => PhononHelperChild;

export interface PhononHelperReady {
  readonly loadMs: number;
  readonly compileMs: number;
}

export interface PhononTranscription {
  readonly text: string;
  readonly ms: number;
}

export class PhononHelperError extends Error {
  override readonly name = "PhononHelperError";
}

type Pending = {
  readonly resolve: (reply: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
};

const defaultSpawn: PhononHelperSpawn = (command, args) =>
  NodeChildProcess.spawn(command, [...args], { stdio: ["pipe", "pipe", "pipe"] });

export class PhononHelperProcess {
  readonly ready: Promise<PhononHelperReady>;
  private readonly child: PhononHelperChild;
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private exited: PhononHelperError | null = null;
  private readonly exitListeners = new Set<(error: PhononHelperError) => void>();
  private stderrTail = "";

  constructor(input: {
    readonly helperPath: string;
    readonly modelDir: string;
    readonly onProgress?: (phase: string) => void;
    readonly spawn?: PhononHelperSpawn;
  }) {
    this.child = (input.spawn ?? defaultSpawn)(input.helperPath, [input.modelDir]);
    let settleReady!: { resolve: (r: PhononHelperReady) => void; reject: (e: Error) => void };
    this.ready = new Promise<PhononHelperReady>((resolve, reject) => {
      settleReady = { resolve, reject };
    });
    // A caller that only uses requests should not see an unhandled rejection.
    this.ready.catch(() => undefined);

    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-2_000);
    });
    const lines = NodeReadline.createInterface({ input: this.child.stdout! });
    // readline forwards its input's "error" to itself; the stdout listener
    // below already turns it into onGone, so this just avoids an unhandled
    // "error" event on the Interface (EventEmitter throws with no listener).
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (message.event === "progress" && typeof message.phase === "string") {
        input.onProgress?.(message.phase);
      } else if (message.event === "ready") {
        settleReady.resolve({
          loadMs: Number(message.loadMs ?? 0),
          compileMs: Number(message.compileMs ?? 0),
        });
      } else if (message.event === "fatal") {
        settleReady.reject(
          new PhononHelperError(String(message.error ?? "Phonon failed to load.")),
        );
      } else if (typeof message.id === "string") {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (typeof message.error === "string") pending.reject(new PhononHelperError(message.error));
        else pending.resolve(message);
      }
    });

    const onGone = (error: PhononHelperError) => {
      if (this.exited) return;
      this.exited = error;
      settleReady.reject(error);
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
      for (const listener of this.exitListeners) listener(error);
    };
    this.child.stdin?.on("error", (error) => onGone(new PhononHelperError(error.message)));
    this.child.stdout?.on("error", (error) => onGone(new PhononHelperError(error.message)));
    this.child.on("error", (error) => onGone(new PhononHelperError(error.message)));
    this.child.on("exit", (code, signal) => {
      const detail = this.stderrTail.trim().split("\n").at(-1);
      onGone(
        new PhononHelperError(
          `The Phonon helper exited (${signal ?? `code ${String(code)}`})${detail ? `: ${detail}` : ""}`,
        ),
      );
    });
  }

  get isRunning(): boolean {
    return this.exited === null;
  }

  onExit(listener: (error: PhononHelperError) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  request(op: string, fields: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.exited) return Promise.reject(this.exited);
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin!.write(`${JSON.stringify({ ...fields, id, op })}\n`);
    });
  }

  async transcribePcmFile(pcmPath: string): Promise<PhononTranscription> {
    await this.ready;
    const reply = await this.request("transcribe", { pcmPath });
    return { text: String(reply.text ?? ""), ms: Number(reply.ms ?? 0) };
  }

  stop(): void {
    if (this.exited) return;
    this.child.stdin?.end();
    this.child.kill("SIGTERM");
  }
}
