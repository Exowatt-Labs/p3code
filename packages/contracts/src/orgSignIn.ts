/**
 * "Sign in with <organization>": the managed policy's `organization.connectUrl` names a server
 * that signs a person in with a device code and then hands this machine its setup (a gateway
 * key for Phi, hub bundles, MCP servers, a default model). The status never carries a secret.
 */
import * as Schema from "effect/Schema";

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

export const OrgSignInStatus = Schema.Struct({
  phase: OrgSignInPhase,
  organization: Schema.NullOr(Schema.String),
  /** The code the person checks on the approval page while `waiting`. */
  userCode: Schema.NullOr(Schema.String),
  /** The approval page to open in the system browser while `waiting`. */
  verifyUrl: Schema.NullOr(Schema.String),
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
