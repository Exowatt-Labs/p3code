// @effect-diagnostics nodeBuiltinImport:off -- Downloads into isolated temp dirs only.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vite-plus/test";

import {
  PhononChecksumError,
  PhononDownloadAbortedError,
  type PhononDownloadProgress,
  type PhononFetch,
  PhononModelDownloader,
} from "./PhononModelDownloader.ts";
import type { PhononModelFile } from "./phononModelFiles.ts";
import { fakeFetch, fakeModel, makeTempDir } from "./phononTestFixtures.ts";

const model = fakeModel({
  "manifest.json": '{"multifunction":"Phonon-2.mlpackage"}',
  "Phonon-2.mlpackage/Data/weights/weight.bin": "0123456789abcdefghijklmnopqrstuvwxyz",
});
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

async function makeDownloader(fetch: PhononFetch, files: readonly PhononModelFile[] = model.files) {
  const rootDir = await makeTempDir();
  tempDirs.push(rootDir);
  return new PhononModelDownloader({
    rootDir,
    revision: "rev1",
    files,
    fileUrl: (file) => `fake://${encodeURIComponent(file.path)}`,
    fetch,
  });
}

it("downloads, verifies and publishes the model folder only when complete", async () => {
  const { fetch } = fakeFetch(model.bytes);
  const downloader = await makeDownloader(fetch);
  const progress: PhononDownloadProgress[] = [];
  expect(await downloader.isComplete()).toBe(false);

  await downloader.download(new AbortController().signal, (p) => progress.push(p));

  expect(await downloader.isComplete()).toBe(true);
  const weights = await NodeFSP.readFile(
    NodePath.join(downloader.modelDir, "Phonon-2.mlpackage/Data/weights/weight.bin"),
    "utf8",
  );
  expect(weights).toBe("0123456789abcdefghijklmnopqrstuvwxyz");
  expect(progress.at(-1)).toEqual({
    downloadedBytes: downloader.totalBytes,
    totalBytes: downloader.totalBytes,
  });
  await expect(NodeFSP.stat(`${downloader.modelDir}.partial`)).rejects.toThrow();
});

it("rejects a file whose checksum does not match and keeps nothing of it", async () => {
  const tampered = model.files.map((file) =>
    file.path === "manifest.json" ? { ...file, sha256: "0".repeat(64) } : file,
  );
  const downloader = await makeDownloader(fakeFetch(model.bytes).fetch, tampered);

  await expect(downloader.download(new AbortController().signal, () => {})).rejects.toThrow(
    PhononChecksumError,
  );
  expect(await downloader.isComplete()).toBe(false);
  await expect(
    NodeFSP.stat(NodePath.join(`${downloader.modelDir}.partial`, "manifest.json.part")),
  ).rejects.toThrow();
});

it("resumes an interrupted file with a range request", async () => {
  const weightsPath = "Phonon-2.mlpackage/Data/weights/weight.bin";
  const { fetch, requests } = fakeFetch(model.bytes, (filePath, attempt) =>
    filePath === weightsPath && attempt === 0 ? { failAfter: 1 } : {},
  );
  const downloader = await makeDownloader(fetch);

  await expect(downloader.download(new AbortController().signal, () => {})).rejects.toThrow(
    "connection reset",
  );
  await downloader.download(new AbortController().signal, () => {});

  const weightRequests = requests.filter((request) => request.path === weightsPath);
  expect(weightRequests.map((request) => request.range)).toEqual([undefined, "bytes=18-"]);
  // The manifest finished the first time and is not fetched again.
  expect(requests.filter((request) => request.path === "manifest.json")).toHaveLength(1);
  expect(await downloader.isComplete()).toBe(true);
});

it("starts a file over when the server ignores the range", async () => {
  const weightsPath = "Phonon-2.mlpackage/Data/weights/weight.bin";
  const { fetch } = fakeFetch(model.bytes, (filePath, attempt) =>
    filePath === weightsPath ? (attempt === 0 ? { failAfter: 1 } : { ignoreRange: true }) : {},
  );
  const downloader = await makeDownloader(fetch);
  await downloader.download(new AbortController().signal, () => {}).catch(() => undefined);

  const progress: PhononDownloadProgress[] = [];
  await downloader.download(new AbortController().signal, (p) => progress.push(p));

  expect(await downloader.isComplete()).toBe(true);
  expect(progress.at(-1)?.downloadedBytes).toBe(downloader.totalBytes);
});

it("cancels mid-file and resumes from the bytes already on disk", async () => {
  const { fetch, requests } = fakeFetch(model.bytes);
  const downloader = await makeDownloader(fetch);
  const manifestBytes = model.bytes.get("manifest.json")!.byteLength;
  const controller = new AbortController();

  await expect(
    downloader.download(controller.signal, ({ downloadedBytes }) => {
      if (downloadedBytes > manifestBytes) controller.abort();
    }),
  ).rejects.toThrow(PhononDownloadAbortedError);
  expect(await downloader.isComplete()).toBe(false);

  await downloader.download(new AbortController().signal, () => {});
  expect(requests.at(-1)?.range).toBe("bytes=18-");
  expect(await downloader.isComplete()).toBe(true);
});

it("prunes every other entry under the root once a revision publishes", async () => {
  const rootDir = await makeTempDir();
  tempDirs.push(rootDir);
  const downloader = new PhononModelDownloader({
    rootDir,
    revision: "rev2",
    files: model.files,
    fileUrl: (file) => `fake://${encodeURIComponent(file.path)}`,
    fetch: fakeFetch(model.bytes).fetch,
  });
  // A stale older revision and a stale interrupted-download leftover.
  await NodeFSP.mkdir(NodePath.join(rootDir, "rev1"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(rootDir, "rev1", "marker"), "old");
  await NodeFSP.mkdir(NodePath.join(rootDir, "rev2.partial.stale"), { recursive: true });

  await downloader.download(new AbortController().signal, () => {});

  expect(await NodeFSP.readdir(rootDir)).toEqual(["rev2"]);
});

it("deletes every revision and partial download", async () => {
  const downloader = await makeDownloader(fakeFetch(model.bytes).fetch);
  await downloader.download(new AbortController().signal, () => {});

  await downloader.deleteAll();

  expect(await downloader.isComplete()).toBe(false);
  await expect(NodeFSP.stat(NodePath.dirname(downloader.modelDir))).rejects.toThrow();
});
