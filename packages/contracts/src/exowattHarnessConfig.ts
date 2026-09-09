import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ExowattHarnessId = Schema.Literals([
  "phi",
  "codex",
  "claude",
  "cursor",
  "grok",
  "opencode",
]);
export type ExowattHarnessId = typeof ExowattHarnessId.Type;

export const ExowattHarnessItemStatus = Schema.Literals(["enabled", "disabled"]);
export type ExowattHarnessItemStatus = typeof ExowattHarnessItemStatus.Type;

export const ExowattMcpTransport = Schema.Literals(["stdio", "http"]);
export type ExowattMcpTransport = typeof ExowattMcpTransport.Type;

export const ExowattMcpServer = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  status: ExowattHarnessItemStatus,
  sourcePath: TrimmedNonEmptyString,
  transport: ExowattMcpTransport,
  command: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  args: Schema.Array(Schema.String),
  envNames: Schema.Array(Schema.String),
});
export type ExowattMcpServer = typeof ExowattMcpServer.Type;

export const ExowattHarnessMcpInventory = Schema.Struct({
  harness: ExowattHarnessId,
  label: TrimmedNonEmptyString,
  rootPath: TrimmedNonEmptyString,
  sourcePaths: Schema.Array(Schema.String),
  supportsToggle: Schema.Boolean,
  supportsAdd: Schema.Boolean,
  /**
   * Whether an HTTP server written here can carry a credential. True for every
   * harness P3 currently writes to: the JSON ones take a `headers` object next
   * to `url`, Codex spells it `http_headers` in `config.toml` and Grok
   * `headers`. A client that sees `false` (an older server, or a format added
   * later with nowhere to put one) must not offer to add a connector that
   * needs a token.
   */
  supportsHttpHeaders: Schema.Boolean,
  servers: Schema.Array(ExowattMcpServer),
  warnings: Schema.Array(Schema.String),
});
export type ExowattHarnessMcpInventory = typeof ExowattHarnessMcpInventory.Type;

export const ExowattHarnessMcpInventoryResult = Schema.Struct({
  harnesses: Schema.Array(ExowattHarnessMcpInventory),
});
export type ExowattHarnessMcpInventoryResult = typeof ExowattHarnessMcpInventoryResult.Type;

export const ExowattHarnessMcpListInput = Schema.Struct({});
export type ExowattHarnessMcpListInput = typeof ExowattHarnessMcpListInput.Type;

export const ExowattMcpEnvironmentVariable = Schema.Struct({
  name: TrimmedNonEmptyString,
  value: Schema.String,
});
export type ExowattMcpEnvironmentVariable = typeof ExowattMcpEnvironmentVariable.Type;

export const ExowattMcpHeader = Schema.Struct({
  name: TrimmedNonEmptyString,
  value: Schema.String,
});
export type ExowattMcpHeader = typeof ExowattMcpHeader.Type;

export const ExowattHarnessMcpAddInput = Schema.Struct({
  harness: ExowattHarnessId,
  name: TrimmedNonEmptyString,
  transport: ExowattMcpTransport,
  command: Schema.optionalKey(TrimmedNonEmptyString),
  url: Schema.optionalKey(TrimmedNonEmptyString),
  args: Schema.Array(Schema.String),
  env: Schema.Array(ExowattMcpEnvironmentVariable),
  /** HTTP-transport only; ignored for stdio, which uses `env` instead. */
  headers: Schema.optionalKey(Schema.Array(ExowattMcpHeader)),
});
export type ExowattHarnessMcpAddInput = typeof ExowattHarnessMcpAddInput.Type;

export const ExowattHarnessMcpToggleInput = Schema.Struct({
  harness: ExowattHarnessId,
  name: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type ExowattHarnessMcpToggleInput = typeof ExowattHarnessMcpToggleInput.Type;

export const ExowattHarnessMcpToggleResult = Schema.Struct({
  harness: ExowattHarnessId,
  name: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  /** Raw-config harnesses return refreshed inventory; Phi owns effective state externally. */
  inventory: Schema.NullOr(ExowattHarnessMcpInventoryResult),
});
export type ExowattHarnessMcpToggleResult = typeof ExowattHarnessMcpToggleResult.Type;

export const ExowattMcpRuntimeStatus = Schema.Struct({
  name: TrimmedNonEmptyString,
  transport: ExowattMcpTransport,
  enabled: Schema.Boolean,
  authMode: Schema.Literals(["oauth", "none", "static"]),
  credential: Schema.Literals(["valid", "expired", "absent", "n/a"]),
  expiresAt: Schema.optionalKey(Schema.String),
  needsLogin: Schema.Boolean,
  loginInProgress: Schema.Boolean,
  // Added in phi 0.83.0-exo.34; optional so older phi builds still decode.
  // A non-null configError means phi dropped the server at load time (parse or
  // unresolved ${VAR}); it says nothing about the remote. Names only, never values.
  configError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  missingEnv: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ExowattMcpRuntimeStatus = typeof ExowattMcpRuntimeStatus.Type;

export const ExowattHarnessMcpStatusInput = Schema.Struct({
  harness: ExowattHarnessId,
});
export type ExowattHarnessMcpStatusInput = typeof ExowattHarnessMcpStatusInput.Type;

export const ExowattHarnessMcpStatusResult = Schema.Struct({
  available: Schema.Boolean,
  /** True only when the installed Phi advertises the sidecar-backed control CLI. */
  supportsEnablement: Schema.optionalKey(Schema.Boolean),
  servers: Schema.Array(ExowattMcpRuntimeStatus),
});
export type ExowattHarnessMcpStatusResult = typeof ExowattHarnessMcpStatusResult.Type;

export const ExowattHarnessMcpConnectInput = Schema.Struct({
  harness: ExowattHarnessId,
  name: TrimmedNonEmptyString,
});
export type ExowattHarnessMcpConnectInput = typeof ExowattHarnessMcpConnectInput.Type;

export const ExowattHarnessMcpConnectResult = Schema.Struct({
  connected: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
export type ExowattHarnessMcpConnectResult = typeof ExowattHarnessMcpConnectResult.Type;

export const ExowattHarnessAssetKind = Schema.Literals(["skills", "plugins", "extensions"]);
export type ExowattHarnessAssetKind = typeof ExowattHarnessAssetKind.Type;

export const ExowattHarnessAsset = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  status: ExowattHarnessItemStatus,
  sourcePath: TrimmedNonEmptyString,
});
export type ExowattHarnessAsset = typeof ExowattHarnessAsset.Type;

export const ExowattHarnessAssetInventory = Schema.Struct({
  harness: ExowattHarnessId,
  label: TrimmedNonEmptyString,
  kind: ExowattHarnessAssetKind,
  sourcePaths: Schema.Array(Schema.String),
  supportsToggle: Schema.Boolean,
  assets: Schema.Array(ExowattHarnessAsset),
  warnings: Schema.Array(Schema.String),
});
export type ExowattHarnessAssetInventory = typeof ExowattHarnessAssetInventory.Type;

export const ExowattHarnessAssetInventoryResult = Schema.Struct({
  harnesses: Schema.Array(ExowattHarnessAssetInventory),
});
export type ExowattHarnessAssetInventoryResult = typeof ExowattHarnessAssetInventoryResult.Type;

export const ExowattHarnessAssetListInput = Schema.Struct({
  kind: ExowattHarnessAssetKind,
});
export type ExowattHarnessAssetListInput = typeof ExowattHarnessAssetListInput.Type;

export const ExowattHarnessAssetToggleInput = Schema.Struct({
  harness: ExowattHarnessId,
  kind: ExowattHarnessAssetKind,
  name: TrimmedNonEmptyString,
  sourcePath: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type ExowattHarnessAssetToggleInput = typeof ExowattHarnessAssetToggleInput.Type;

export class ExowattHarnessConfigError extends Schema.TaggedErrorClass<ExowattHarnessConfigError>()(
  "ExowattHarnessConfigError",
  {
    operation: Schema.String,
    path: Schema.optionalKey(Schema.String),
    reason: Schema.String,
  },
) {}
