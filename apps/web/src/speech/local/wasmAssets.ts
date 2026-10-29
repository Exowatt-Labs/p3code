// onnxruntime-web has no `exports` entry for `dist/*.wasm`, so `import.meta.glob`
// (not a deep `?url` import) is what resolves these as bundled, same-origin
// assets - never a CDN fetch at runtime.
//
// Only the `.jsep` (WebGPU/WebNN-capable) wasm binary is ever requested by the
// onnxruntime-web build transformers.js pulls in - the proxy-worker init path
// hardcodes `new URL("ort-wasm-simd-threaded.jsep.wasm", import.meta.url)`
// regardless of whether the resolved device backend is `webgpu` or `wasm` - so
// the plain `ort-wasm-simd-threaded.wasm` binary is never loaded and is
// deliberately excluded here (narrower glob = exactly one bundled copy).
const wasmAssetUrls = import.meta.glob<string>(
  "../../../node_modules/onnxruntime-web/dist/*.jsep.wasm",
  {
    query: "?url",
    import: "default",
    eager: true,
  },
);

const jsepWasmUrl = Object.values(wasmAssetUrls)[0];
if (!jsepWasmUrl) {
  throw new Error("Could not resolve the bundled onnxruntime-web jsep wasm asset.");
}

/**
 * onnxruntime-web 1.22's `Env.Wasm.wasmPaths` only accepts a URL-prefix string
 * or a `{ wasm, mjs }` override object - never a filename -> URL map. This is
 * the exact shape (and only the `wasm` key - no bundled `.mjs` override is
 * needed, since the proxy worker module itself is already bundled) its own
 * default jsDelivr-avoidance path uses internally.
 */
export const ONNX_WASM_PATHS: Readonly<{ wasm: string }> = { wasm: jsepWasmUrl };
