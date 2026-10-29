import { expect, it } from "vite-plus/test";
import { ONNX_WASM_PATHS } from "./wasmAssets";

it("resolves the bundled jsep wasm binary in the {wasm} shape onnxruntime-web 1.22 accepts", () => {
  expect(Object.keys(ONNX_WASM_PATHS)).toEqual(["wasm"]);
  expect(ONNX_WASM_PATHS.wasm).toMatch(/ort-wasm-simd-threaded\.jsep\.wasm/);
  // Never a CDN URL: a relative/same-origin asset path either way the test runner serves it.
  expect(ONNX_WASM_PATHS.wasm).not.toMatch(/^https?:\/\//);
});
