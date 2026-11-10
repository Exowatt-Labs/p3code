// @effect-diagnostics nodeBuiltinImport:off extendsNativeError:off -- Plain-TypeScript errors, mapped at the Effect boundary. Streams a ~330 MB download to disk with incremental hashing; plain Node keeps it testable with a fake fetch.
// Exowatt: downloads the pinned Phonon-2 files into
// <root>/<revision>.partial/, verifies each against its pinned SHA-256, and
// renames the folder to <root>/<revision>/ only once every file checks out.
// An interrupted or cancelled download resumes with HTTP range requests.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { PhononModelFile } from "./phononModelFiles.ts";

export interface PhononFetchResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly body: AsyncIterable<Uint8Array> | null;
}

export type PhononFetch = (
  url: string,
  init: { readonly headers: Record<string, string>; readonly signal: AbortSignal },
) => Promise<PhononFetchResponse>;

export interface PhononDownloadProgress {
  readonly downloadedBytes: number;
  readonly totalBytes: number;
}

export class PhononChecksumError extends Error {
  override readonly name = "PhononChecksumError";
}

export class PhononDownloadAbortedError extends Error {
  override readonly name = "PhononDownloadAbortedError";
  constructor() {
    super("The download was cancelled.");
  }
}

const COMPLETE_MARKER = ".p3-download-complete";

async function exists(target: string): Promise<boolean> {
  return NodeFSP.stat(target).then(
    () => true,
    () => false,
  );
}

async function fileSize(target: string): Promise<number> {
  return NodeFSP.stat(target).then(
    (stat) => stat.size,
    () => 0,
  );
}

async function hashExisting(hash: NodeCrypto.Hash, target: string): Promise<void> {
  const handle = await NodeFSP.open(target, "r");
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk as Buffer);
  } finally {
    await handle.close();
  }
}

export interface PhononModelDownloaderInput {
  readonly rootDir: string;
  readonly revision: string;
  readonly files: readonly PhononModelFile[];
  readonly fileUrl: (file: PhononModelFile) => string;
  readonly fetch: PhononFetch;
}

export class PhononModelDownloader {
  readonly modelDir: string;
  private readonly partialDir: string;

  private readonly input: PhononModelDownloaderInput;

  constructor(input: PhononModelDownloaderInput) {
    this.input = input;
    this.modelDir = NodePath.join(input.rootDir, input.revision);
    this.partialDir = NodePath.join(input.rootDir, `${input.revision}.partial`);
  }

  get totalBytes(): number {
    return this.input.files.reduce((total, file) => total + file.sizeBytes, 0);
  }

  isComplete(): Promise<boolean> {
    return exists(NodePath.join(this.modelDir, COMPLETE_MARKER));
  }

  async download(
    signal: AbortSignal,
    onProgress: (progress: PhononDownloadProgress) => void,
  ): Promise<void> {
    if (await this.isComplete()) return;
    const totalBytes = this.totalBytes;
    let downloadedBytes = 0;
    const report = () => onProgress({ downloadedBytes, totalBytes });

    for (const file of this.input.files) {
      if (signal.aborted) throw new PhononDownloadAbortedError();
      const destination = NodePath.join(this.partialDir, file.path);
      // Only a verified file is ever renamed to its final name.
      if ((await fileSize(destination)) === file.sizeBytes) {
        downloadedBytes += file.sizeBytes;
        report();
        continue;
      }
      await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
      const partPath = `${destination}.part`;
      let offset = await fileSize(partPath);
      if (offset > file.sizeBytes) {
        await NodeFSP.rm(partPath, { force: true });
        offset = 0;
      }
      let hash = NodeCrypto.createHash("sha256");
      if (offset > 0) await hashExisting(hash, partPath);
      downloadedBytes += offset;
      report();

      if (offset < file.sizeBytes) {
        hash = await this.fetchInto(
          { file, partPath, offset, hash, signal },
          {
            onRestart: () => {
              downloadedBytes -= offset;
              report();
            },
            onBytes: (n) => {
              downloadedBytes += n;
              report();
            },
          },
        );
      }

      const finalSize = await fileSize(partPath);
      const digest = hash.digest("hex");
      if (finalSize !== file.sizeBytes || digest !== file.sha256) {
        await NodeFSP.rm(partPath, { force: true });
        throw new PhononChecksumError(
          `${file.path} failed verification (expected ${file.sha256}, got ${digest}, ${String(finalSize)} bytes).`,
        );
      }
      await NodeFSP.rename(partPath, destination);
    }

    await NodeFSP.writeFile(
      NodePath.join(this.partialDir, COMPLETE_MARKER),
      `${this.input.revision}\n`,
    );
    await NodeFSP.rm(this.modelDir, { recursive: true, force: true });
    await NodeFSP.rename(this.partialDir, this.modelDir);
    await this.pruneOtherRevisions();
  }

  /** Removes every sibling of the current revision: old revisions and stale `.partial` folders. */
  private async pruneOtherRevisions(): Promise<void> {
    const currentName = NodePath.basename(this.modelDir);
    const entries = await NodeFSP.readdir(this.input.rootDir, { withFileTypes: true }).catch(
      () => [],
    );
    await Promise.all(
      entries
        .filter((entry) => entry.name !== currentName)
        .map((entry) =>
          NodeFSP.rm(NodePath.join(this.input.rootDir, entry.name), {
            recursive: true,
            force: true,
          }),
        ),
    );
  }

  /** Streams one file into `partPath`, resuming at `offset` when the server honours the range. */
  private async fetchInto(
    request: {
      readonly file: PhononModelFile;
      readonly partPath: string;
      readonly offset: number;
      readonly hash: NodeCrypto.Hash;
      readonly signal: AbortSignal;
    },
    listeners: { readonly onRestart: () => void; readonly onBytes: (n: number) => void },
  ): Promise<NodeCrypto.Hash> {
    const { file, partPath, offset, signal } = request;
    let response: PhononFetchResponse;
    try {
      response = await this.input.fetch(this.input.fileUrl(file), {
        headers: offset > 0 ? { Range: `bytes=${String(offset)}-` } : {},
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new PhononDownloadAbortedError();
      throw error;
    }
    if (!response.ok || !response.body) {
      throw new Error(`Downloading ${file.path} failed (HTTP ${String(response.status)}).`);
    }
    const resumed = offset > 0 && response.status === 206;
    let hash = request.hash;
    if (!resumed && offset > 0) {
      // The server ignored the range and sent the whole file; start over.
      hash = NodeCrypto.createHash("sha256");
      listeners.onRestart();
    }
    const handle = await NodeFSP.open(partPath, resumed ? "a" : "w");
    try {
      for await (const chunk of response.body) {
        if (signal.aborted) throw new PhononDownloadAbortedError();
        await handle.write(chunk);
        hash.update(chunk);
        listeners.onBytes(chunk.byteLength);
      }
    } catch (error) {
      if (signal.aborted) throw new PhononDownloadAbortedError();
      throw error;
    } finally {
      await handle.close();
    }
    return hash;
  }

  /** Removes every revision and any partial download under the root. */
  async deleteAll(): Promise<void> {
    await NodeFSP.rm(this.input.rootDir, { recursive: true, force: true });
  }
}
