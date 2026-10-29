// Exowatt: IPC surface for on-device Phonon-2 dictation (Apple silicon Macs).
import {
  ExowattPhononStatusSchema,
  ExowattPhononTranscribeInputSchema,
  ExowattPhononTranscriptionSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopPhonon from "../../phonon/DesktopPhonon.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const exowattPhononIsAvailable = DesktopIpc.makeSyncIpcMethod({
  channel: IpcChannels.EXOWATT_PHONON_IS_AVAILABLE_CHANNEL,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.exowattPhonon.isAvailable")(function* () {
    return yield* (yield* DesktopPhonon.DesktopPhonon).isAvailable;
  }),
});

const statusMethod = (
  channel: string,
  name: string,
  pick: (
    phonon: DesktopPhonon.DesktopPhonon["Service"],
  ) => Effect.Effect<typeof ExowattPhononStatusSchema.Type>,
) =>
  DesktopIpc.makeIpcMethod({
    channel,
    payload: Schema.Undefined,
    result: ExowattPhononStatusSchema,
    handler: Effect.fn(`desktop.ipc.exowattPhonon.${name}`)(function* () {
      return yield* pick(yield* DesktopPhonon.DesktopPhonon);
    }),
  });

export const exowattPhononGetStatus = statusMethod(
  IpcChannels.EXOWATT_PHONON_GET_STATUS_CHANNEL,
  "getStatus",
  (phonon) => phonon.getStatus,
);
export const exowattPhononDownload = statusMethod(
  IpcChannels.EXOWATT_PHONON_DOWNLOAD_CHANNEL,
  "download",
  (phonon) => phonon.download,
);
export const exowattPhononCancelDownload = statusMethod(
  IpcChannels.EXOWATT_PHONON_CANCEL_DOWNLOAD_CHANNEL,
  "cancelDownload",
  (phonon) => phonon.cancelDownload,
);
export const exowattPhononDeleteModel = statusMethod(
  IpcChannels.EXOWATT_PHONON_DELETE_MODEL_CHANNEL,
  "deleteModel",
  (phonon) => phonon.deleteModel,
);

export const exowattPhononTranscribe = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.EXOWATT_PHONON_TRANSCRIBE_CHANNEL,
  payload: ExowattPhononTranscribeInputSchema,
  result: ExowattPhononTranscriptionSchema,
  handler: Effect.fn("desktop.ipc.exowattPhonon.transcribe")(function* ({ pcm }) {
    return yield* (yield* DesktopPhonon.DesktopPhonon).transcribe(pcm);
  }),
});
