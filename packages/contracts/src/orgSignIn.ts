/**
 * "Sign in with <organization>": the managed policy's `organization.connectUrl` names a server
 * that signs a person in through the browser (straight back to this machine, or with a device
 * code) and then hands this machine its setup (a gateway key for Phi, hub bundles, MCP servers,
 * a default model). The status never carries a secret.
 */
import * as Schema from "effect/Schema";
import { ProviderInstanceId } from "./providerInstance.ts";

export const OrgSignInPhase = Schema.Literals([
  /** The policy names no sign-in server, so the feature is off. */
  "unavailable",
  "signed-out",
  /** A device code is out; waiting for the person to approve it in their browser. */
  "waiting",
  /** Approved; the server is fetching and applying this machine's setup. */
  "setting-up",
  "ready",
  /** Signed in, but the organization has not approved a model budget for this person yet. */
  "pending-approval",
]);
export type OrgSignInPhase = typeof OrgSignInPhase.Type;

export const OrgSignInPerson = Schema.Struct({
  email: Schema.String,
  displayName: Schema.String,
  /** An https profile picture, when the sign-in server sends one. */
  avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
});
export type OrgSignInPerson = typeof OrgSignInPerson.Type;

/**
 * exowatt: how a `waiting` sign-in finishes. `browser`: the sign-in server sends the browser
 * straight back to this machine, no code. `code`: the person approves a code in the browser.
 */
export const OrgSignInFlow = Schema.Literals(["browser", "code"]);
export type OrgSignInFlow = typeof OrgSignInFlow.Type;

export const OrgSignInStartInput = Schema.Struct({
  /**
   * exowatt: the browser the client opens runs on the server's machine (the desktop app and its
   * own server), so sign-in may finish in one click. Absent or false: the code flow.
   */
  loopback: Schema.optionalKey(Schema.Boolean),
});
export type OrgSignInStartInput = typeof OrgSignInStartInput.Type;

export const OrgSignInStatus = Schema.Struct({
  phase: OrgSignInPhase,
  organization: Schema.NullOr(Schema.String),
  /** The code the person checks on the approval page while `waiting`; null in the browser flow. */
  userCode: Schema.NullOr(Schema.String),
  /** The sign-in page to open in the system browser while `waiting`. */
  verifyUrl: Schema.NullOr(Schema.String),
  /** exowatt: how the `waiting` sign-in finishes; absent from servers before the browser flow. */
  flow: Schema.optionalKey(OrgSignInFlow),
  expiresAt: Schema.NullOr(Schema.String),
  person: Schema.NullOr(OrgSignInPerson),
  tier: Schema.NullOr(Schema.String),
  /** How many gateway models the organization gives this person, when its server lists them. */
  modelCount: Schema.NullOr(Schema.Number),
  /** What the organization said, such as why access is pending. */
  message: Schema.NullOr(Schema.String),
  /** The setup step running now while `setting-up`. */
  progress: Schema.NullOr(Schema.String),
  /** The last failure: a sign-in that did not finish, a sync that did not reach the server. */
  error: Schema.NullOr(Schema.String),
  lastSyncedAt: Schema.NullOr(Schema.String),
  /**
   * exowatt: personal-default. The organization's default model for new threads while signed in;
   * absent from servers before it, null when the organization sets none.
   */
  defaultModel: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ instanceId: ProviderInstanceId, model: Schema.String })),
  ),
});
export type OrgSignInStatus = typeof OrgSignInStatus.Type;

export class OrgSignInError extends Schema.TaggedError<OrgSignInError>()("OrgSignInError", {
  operation: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}
