// `onnxruntime-web` has no `exports` entry for its `dist/*.wasm` binaries, so a
// plain `?url` import of a deep subpath is blocked by package-exports
// resolution. `import.meta.glob` resolves purely by filesystem glob (same
// technique `pdfDocument.ts` uses for `pdfjs-dist`'s wasm assets), which
// sidesteps that restriction and lets Vite still fingerprint and bundle the
// files as ordinary same-origin assets - never a CDN fetch at runtime.
const wasmAssetUrls = import.meta.glob<string>("../../../node_modules/onnxruntime-web/dist/*.wasm", {
  query: "?url",
  import: "default",
  eager: true,
});

/** Filename (as onnxruntime-web requests it) -> bundled, same-origin asset URL. */
export const ONNX_WASM_PATHS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(wasmAssetUrls).map(([path, url]) => [path.split("/").pop()!, url]),
);
