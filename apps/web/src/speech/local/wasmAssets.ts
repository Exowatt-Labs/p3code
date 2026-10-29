// onnxruntime-web has no `exports` entry for `dist/*.wasm`, so `import.meta.glob`
// (not a deep `?url` import) is what resolves these as bundled, same-origin
// assets - never a CDN fetch at runtime.
const wasmAssetUrls = import.meta.glob<string>(
  "../../../node_modules/onnxruntime-web/dist/*.wasm",
  {
    query: "?url",
    import: "default",
    eager: true,
  },
);

/** Filename (as onnxruntime-web requests it) -> bundled, same-origin asset URL. */
export const ONNX_WASM_PATHS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(wasmAssetUrls).map(([path, url]) => [path.split("/").pop()!, url]),
);
