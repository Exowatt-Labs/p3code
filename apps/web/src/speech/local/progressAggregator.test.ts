import { expect, it } from "vite-plus/test";
import { DownloadProgressAggregator, progressPercent } from "./progressAggregator";

it("aggregates loaded/total across multiple files into one overall progress", () => {
  const aggregator = new DownloadProgressAggregator();

  aggregator.update({ status: "initiate", file: "encoder_model.onnx" });
  aggregator.update({ status: "initiate", file: "decoder_model_merged.onnx" });
  expect(aggregator.snapshot()).toEqual({ downloaded: 0, total: 0 });

  aggregator.update({
    status: "progress",
    file: "encoder_model.onnx",
    loaded: 50,
    total: 100,
  });
  expect(aggregator.snapshot()).toEqual({ downloaded: 50, total: 100 });

  aggregator.update({
    status: "progress",
    file: "decoder_model_merged.onnx",
    loaded: 20,
    total: 200,
  });
  expect(aggregator.snapshot()).toEqual({ downloaded: 70, total: 300 });

  aggregator.update({
    status: "progress",
    file: "encoder_model.onnx",
    loaded: 100,
    total: 100,
  });
  expect(aggregator.snapshot()).toEqual({ downloaded: 120, total: 300 });

  const afterDone = aggregator.update({ status: "done", file: "decoder_model_merged.onnx" });
  expect(afterDone).toEqual({ downloaded: 300, total: 300 });
});

it("does not double-count a file whose done event arrives without a prior progress event", () => {
  const aggregator = new DownloadProgressAggregator();
  aggregator.update({ status: "initiate", file: "tokenizer.json" });
  const afterDone = aggregator.update({ status: "done", file: "tokenizer.json" });
  // Cached-and-instant files never report a total, so they cannot contribute bytes.
  expect(afterDone).toEqual({ downloaded: 0, total: 0 });
});

it("reports empty progress before any file starts", () => {
  expect(new DownloadProgressAggregator().snapshot()).toEqual({ downloaded: 0, total: 0 });
});

it("converts progress to a clamped, rounded percentage", () => {
  expect(progressPercent({ downloaded: 0, total: 0 })).toBe(0);
  expect(progressPercent({ downloaded: 1, total: 3 })).toBe(33);
  expect(progressPercent({ downloaded: 300, total: 300 })).toBe(100);
  expect(progressPercent({ downloaded: 310, total: 300 })).toBe(100);
});
