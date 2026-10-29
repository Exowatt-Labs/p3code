// onnxruntime-web has no `exports` entry for `dist/*.wasm`, so `import.meta.glob`
// resolves this as a bundled, same-origin asset, never a CDN fetch. Only
// `.jsep` is ever requested (its proxy-worker init hardcodes that filename
// regardless of device backend), so the plain variant is excluded.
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
 * `Env.Wasm.wasmPaths` only accepts a URL-prefix string or a `{ wasm, mjs }`
 * object, never a filename -> URL map; no `.mjs` override is needed since the
 * proxy worker module is already bundled.
 */
export const ONNX_WASM_PATHS: Readonly<{ wasm: string }> = { wasm: jsepWasmUrl };
