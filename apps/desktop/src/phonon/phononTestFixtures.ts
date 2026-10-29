// @effect-diagnostics nodeBuiltinImport:off -- Test fixtures: in-memory model files and temp dirs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { PhononFetch, PhononFetchResponse } from "./PhononModelDownloader.ts";
import type { PhononModelFile } from "./phononModelFiles.ts";

export function fakeModel(contents: Record<string, string>): {
  readonly files: readonly PhononModelFile[];
  readonly bytes: ReadonlyMap<string, Uint8Array>;
} {
  const bytes = new Map<string, Uint8Array>();
  const files = Object.entries(contents).map(([filePath, text]) => {
    const data = new TextEncoder().encode(text);
    bytes.set(filePath, data);
    return {
      path: filePath,
      sha256: NodeCrypto.createHash("sha256").update(data).digest("hex"),
      sizeBytes: data.byteLength,
    };
  });
  return { files, bytes };
}

export interface FakeFetchRequest {
  readonly path: string;
  readonly range: string | undefined;
}

/**
 * Serves `bytes` by path. `plan(path, attempt)` can cut a body short (throws
 * after `failAfter` bytes), hold it until `gate` resolves, or ignore ranges.
 */
export function fakeFetch(
  bytes: ReadonlyMap<string, Uint8Array>,
  plan: (
    filePath: string,
    attempt: number,
  ) => {
    readonly failAfter?: number;
    readonly gate?: Promise<void>;
    readonly ignoreRange?: boolean;
  } = () => ({}),
): { readonly fetch: PhononFetch; readonly requests: FakeFetchRequest[] } {
  const requests: FakeFetchRequest[] = [];
  const attempts = new Map<string, number>();
  const fetch: PhononFetch = async (url, init) => {
    const filePath = decodeURIComponent(url.replace(/^fake:\/\//, ""));
    const attempt = attempts.get(filePath) ?? 0;
    attempts.set(filePath, attempt + 1);
    requests.push({ path: filePath, range: init.headers.Range });
    const data = bytes.get(filePath);
    if (!data) return { status: 404, ok: false, body: null } satisfies PhononFetchResponse;
    const options = plan(filePath, attempt);
    const rangeStart = init.headers.Range?.match(/^bytes=(\d+)-$/)?.[1];
    const start = rangeStart && !options.ignoreRange ? Number(rangeStart) : 0;
    const body = (async function* () {
      if (options.gate) await options.gate;
      const half = Math.max(1, Math.floor((data.byteLength - start) / 2));
      for (const [from, to] of [
        [start, start + half],
        [start + half, data.byteLength],
      ] as const) {
        if (init.signal.aborted) throw new Error("aborted");
        if (options.failAfter !== undefined && from - start >= options.failAfter) {
          throw new Error("connection reset");
        }
        if (to > from) yield data.slice(from, to);
      }
    })();
    return { status: start > 0 ? 206 : 200, ok: true, body };
  };
  return { fetch, requests };
}

/** Simulates the helper compiling `sourcePackage` beside the model folder. */
export function touchCompiledModel(modelDir: string, sourcePackage: string): void {
  const compiledName = `${sourcePackage.replace(/\.mlpackage$/, "")}.mlmodelc`;
  NodeFS.mkdirSync(NodePath.join(modelDir, compiledName), { recursive: true });
}

export async function makeTempDir(): Promise<string> {
  return NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "p3-phonon-test-"));
}

export function deferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
