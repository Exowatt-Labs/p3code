// Exowatt distro: the feads integration (Settings › Integrations › feads and
// the /agents Agentwatch + My board panels). The bearer token lives in the
// server's secret store and never crosses the wire; every schema here is
// what the web client is allowed to see.
import * as Schema from "effect/Schema";

export const EXOWATT_FEADS_DEFAULT_BASE_URL = "https://feads.apps.exowatt.com";

/**
 * Where the token in force came from. `environment` means `P3_FEADS_TOKEN`
 * is set on the server process, which wins over anything saved from Settings
 * and cannot be edited or cleared from the client.
 */
export const ExowattFeadsTokenSource = Schema.Literals(["none", "settings", "environment"]);
export type ExowattFeadsTokenSource = typeof ExowattFeadsTokenSource.Type;

export const ExowattFeadsStatus = Schema.Struct({
  configured: Schema.Boolean,
  baseUrl: Schema.String,
  /** Actor the token resolved to on the last successful identity check or poll. */
  actor: Schema.NullOr(Schema.String),
  defaultBoard: Schema.NullOr(Schema.String),
  /** ISO timestamp of the last poll that reached feads (success or refusal). */
  lastPollAt: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  tokenSource: ExowattFeadsTokenSource,
});
export type ExowattFeadsStatus = typeof ExowattFeadsStatus.Type;

export const ExowattFeadsConfigureInput = Schema.Struct({
  /** Write-only. Omit to keep the stored token; the empty string is refused. */
  token: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
  /** `null` or an empty string clears the default board. */
  defaultBoard: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ExowattFeadsConfigureInput = typeof ExowattFeadsConfigureInput.Type;

export const ExowattFeadsTestResult = Schema.Struct({
  ok: Schema.Boolean,
  actor: Schema.NullOr(Schema.String),
  /** Stable code (`not_configured`, `not_identified`, `http_503`, `network`) or a message. */
  error: Schema.NullOr(Schema.String),
});
export type ExowattFeadsTestResult = typeof ExowattFeadsTestResult.Type;

export class ExowattFeadsError extends Schema.TaggedErrorClass<ExowattFeadsError>()(
  "ExowattFeadsError",
  {
    operation: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `feads ${this.operation} failed: ${this.reason}`;
  }
}

/** Dashboard deep link for a bead; opened in the system browser, never in-app. */
export function exowattFeadsIssueUrl(baseUrl: string, issueId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/#/issues?issue=${encodeURIComponent(issueId)}`;
}
