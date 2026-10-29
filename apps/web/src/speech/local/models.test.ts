import { expect, it } from "vite-plus/test";

import { asrPipelineOptions, LOCAL_VOICE_MODELS } from "./models";

it("passes Whisper's chunk_length_s/stride_length_s so audio past its ~30s per-call limit isn't silently truncated", () => {
  expect(asrPipelineOptions(LOCAL_VOICE_MODELS["whisper-large-v3-turbo"])).toEqual({
    chunk_length_s: 30,
    stride_length_s: 5,
  });
});

it("passes no chunking options for Moonshine, which has no such per-call limit", () => {
  expect(asrPipelineOptions(LOCAL_VOICE_MODELS["moonshine-base"])).toEqual({});
});
