/**
 * The variables "Sign in with <organization>" gives every Phi session P3 starts: the
 * organization's credentials, such as Jev's `TYPESAFE_API_KEY`. Its own small service so the
 * Phi adapter can read it without importing the sign-in service and its provider dependencies.
 *
 * @module OrgSignInEnvironment
 */
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export class OrgSignInEnvironment extends Context.Service<
  OrgSignInEnvironment,
  {
    /** Read per session, so a sign-in or sign-out applies to the next Phi session. */
    readonly forPhi: Effect.Effect<Readonly<Record<string, string>>>;
  }
>()("t3/orgSignIn/OrgSignInEnvironment") {}

/** The credential variables to add to a Phi launch; a variable the person set themselves wins. */
export const orgCredentialOverlay = (
  environment: Readonly<NodeJS.ProcessEnv>,
  credentials: Readonly<Record<string, string>>,
): Record<string, string> =>
  Object.fromEntries(Object.entries(credentials).filter(([name]) => !environment[name]));
