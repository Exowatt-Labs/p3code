import { expect, it } from "vite-plus/test";
import { ONNX_WASM_PATHS } from "./wasmAssets";

it("resolves the two onnxruntime-web wasm binaries to bundled, same-origin URLs", () => {
  const filenames = Object.keys(ONNX_WASM_PATHS).sort();
  expect(filenames).toEqual(["ort-wasm-simd-threaded.jsep.wasm", "ort-wasm-simd-threaded.wasm"]);
  for (const url of Object.values(ONNX_WASM_PATHS)) {
    // Never a CDN URL: a relative/same-origin asset path either way the test runner serves it.
    expect(url).not.toMatch(/^https?:\/\//);
  }
});
