import { expect, it, vi } from "vite-plus/test";
import { VoiceInputController, type VoiceDraftSnapshot } from "@t3tools/client-runtime/voice-input";

const captured: VoiceDraftSnapshot = {
  ownerKey: "thread-1",
  text: "before after",
  selection: { start: 7, end: 7 },
  revision: 3,
};

it("does not overwrite a draft edited while transcription is in flight", async () => {
  let draft = captured;
  const commitDraft = vi.fn();
  const recorder = {
    uri: "blob:recording",
    prepareToRecordAsync: async () => undefined,
    record: () => undefined,
    stop: async () => undefined,
  };
  const controller = new VoiceInputController({
    recorder,
    getTranscriber: () => ({
      prepare: async () => ({
        locale: "en-US",
        transcribe: async () => "middle",
      }),
    }),
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => undefined,
    releaseRecording: async () => undefined,
    deleteRecording: () => undefined,
    readDraft: () => draft,
    commitDraft,
    onStateChange: () => undefined,
  });

  await controller.start();
  draft = { ...captured, text: "edited after", revision: 4 };
  await controller.stop();

  expect(commitDraft).not.toHaveBeenCalled();
  expect(controller.currentState.phase).toBe("error");
  expect(controller.currentState.error).toContain("draft changed");
});
