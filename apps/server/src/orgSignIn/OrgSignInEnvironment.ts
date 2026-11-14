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

/** exowatt: the organization's OTel export settings for Phi (P3 Cloud bootstrap `telemetry`). */
export interface OrgTelemetry {
  readonly endpoint: string;
  readonly protocol: string | null;
  /** `OTEL_EXPORTER_OTLP_HEADERS`, a secret. */
  readonly headers: string | null;
}

/**
 * exowatt: Phi's OTel variables, set together or not at all. Content capture (`PHI_OTEL_LOG_*`)
 * is never among them: organization policy keeps it off.
 */
const OTEL_VARIABLES = [
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "PHI_OTEL",
] as const;

/** Any of these set by the person (per-signal ones included) keeps all of the org's out. */
const OWN_TELEMETRY_VARIABLES: ReadonlyArray<string> = [
  ...OTEL_VARIABLES,
  ...["TRACES", "METRICS", "LOGS"].flatMap((signal) =>
    ["ENDPOINT", "PROTOCOL", "HEADERS"].map((part) => `OTEL_EXPORTER_OTLP_${signal}_${part}`),
  ),
];

export const orgTelemetryVariables = (telemetry: OrgTelemetry): Record<string, string> => ({
  OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
  ...(telemetry.protocol ? { OTEL_EXPORTER_OTLP_PROTOCOL: telemetry.protocol } : {}),
  ...(telemetry.headers ? { OTEL_EXPORTER_OTLP_HEADERS: telemetry.headers } : {}),
  PHI_OTEL: "1",
});

/**
 * The credential variables to add to a Phi launch; a variable the person set themselves wins.
 * exowatt: the OTel variables are one group: when the person set any of them (their own
 * collector, or `PHI_OTEL=0`), none of the organization's are added, so its headers never go
 * to another endpoint.
 */
export const orgCredentialOverlay = (
  environment: Readonly<NodeJS.ProcessEnv>,
  credentials: Readonly<Record<string, string>>,
): Record<string, string> => {
  const ownTelemetry = OWN_TELEMETRY_VARIABLES.some((name) => environment[name]);
  return Object.fromEntries(
    Object.entries(credentials).filter(
      ([name]) =>
        !environment[name] &&
        !(ownTelemetry && (OTEL_VARIABLES as ReadonlyArray<string>).includes(name)),
    ),
  );
};
