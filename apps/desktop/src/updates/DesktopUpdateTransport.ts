import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

export interface DesktopUpdateTransportCheckOptions {
  readonly force: boolean;
}

export class DesktopUpdateTransportCheckError extends Schema.TaggedErrorClass<DesktopUpdateTransportCheckError>()(
  "DesktopUpdateTransportCheckError",
  {
    cause: Schema.Defect(),
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.detail ?? "P3 Code could not check the Exowatt release feed.";
  }
}

export class DesktopUpdateTransportDownloadError extends Schema.TaggedErrorClass<DesktopUpdateTransportDownloadError>()(
  "DesktopUpdateTransportDownloadError",
  {
    cause: Schema.Defect(),
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.detail ?? "P3 Code could not prepare the available update.";
  }
}

export class DesktopUpdateTransportInstallError extends Schema.TaggedErrorClass<DesktopUpdateTransportInstallError>()(
  "DesktopUpdateTransportInstallError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "P3 Code could not start the Homebrew updater.";
  }
}

export const DesktopUpdateTransportError = Schema.Union([
  DesktopUpdateTransportCheckError,
  DesktopUpdateTransportDownloadError,
  DesktopUpdateTransportInstallError,
]);
export type DesktopUpdateTransportError = typeof DesktopUpdateTransportError.Type;

export class DesktopUpdateTransport extends Context.Service<
  DesktopUpdateTransport,
  {
    readonly disabledReason: Effect.Effect<string | null>;
    readonly previousInstallFailure: Effect.Effect<string | null>;
    readonly setChannel: (channel: string) => Effect.Effect<void>;
    readonly checkForUpdates: (
      options: DesktopUpdateTransportCheckOptions,
    ) => Effect.Effect<void, DesktopUpdateTransportCheckError>;
    readonly downloadUpdate: Effect.Effect<void, DesktopUpdateTransportDownloadError>;
    readonly quitAndInstall: Effect.Effect<void, DesktopUpdateTransportInstallError>;
    readonly on: <Args extends ReadonlyArray<unknown>>(
      eventName: string,
      listener: (...args: Args) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/updates/DesktopUpdateTransport") {}
