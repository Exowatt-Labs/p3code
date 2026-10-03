/**
 * Exowatt: Phi's version policy and distribution endpoints.
 *
 * Phi is a Pi fork that speaks Pi's RPC protocol, so the transport and adapter
 * are upstream's Pi stack (`orchestration-v2/Adapters/PiRpc.ts`,
 * `PiAdapterV2.ts`). This file keeps only what differs: where Phi ships from
 * and which builds P3 accepts. `exowatt/check-phi-floor.mjs` reads the version
 * literals below by name — keep each a plain string literal on its line.
 */
import { compareSemverVersions } from "@t3tools/shared/semver";

/**
 * Phi ships from the internal Forca registry, not npm. This feed is the one
 * phi's own `/upgrade` reads; `latest.version` carries the full `0.83.0-exo.N`
 * prerelease so P3 can tell exo.26 from exo.29.
 */
export const PHI_VERSIONS_MANIFEST_URL = "https://forca.apps.exowatt.com/downloads/versions.json";
/**
 * The only way to update a standalone (Forca) phi. The compiled binary refuses
 * `phi update --self` and points here; the script is idempotent POSIX sh that
 * replaces ~/.local/share/phi and needs no TTY.
 */
export const PHI_INSTALLER_URL = "https://forca.apps.exowatt.com/downloads/phi-install.sh";
export const DEFAULT_PHI_BINARY = "phi";

/** Parses `phi --version`, keeping the `-exo.N` prerelease npm-style parsers drop. */
export function parsePhiCliVersion(output: string): string | null {
  return output.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/)?.[1] ?? null;
}

/**
 * The ONE place P3 states which Phi it needs. The provider probe refuses
 * anything older, so raise it only for a change the Pi transport cannot live
 * without.
 */
export const MINIMUM_PHI_VERSION = "0.83.0";
/**
 * The Phi P3 keeps installs at: the first build whose `set_model` honours
 * `persist: false`. Older builds accept the field and persist anyway, so a
 * thread's model pick also becomes the user's Phi default. Below it the
 * provider snapshot carries an update advisory.
 */
export const RECOMMENDED_PHI_VERSION = "0.83.0-exo.35";

/**
 * Semver ranks every prerelease below its release, so against a release floor
 * ("0.83.0") the prerelease is dropped: 0.83.0-exo.1 satisfies 0.83.0. A floor
 * that names a prerelease itself ("0.83.0-exo.35") compares in full.
 */
function meetsPhiVersionFloor(version: string, floor: string): boolean {
  const candidate = floor.includes("-") ? version : (version.split("-")[0] ?? version);
  return compareSemverVersions(candidate, floor) >= 0;
}

export function isSupportedPhiVersion(version: string): boolean {
  return meetsPhiVersionFloor(version, MINIMUM_PHI_VERSION);
}

export function isRecommendedPhiVersion(version: string): boolean {
  return meetsPhiVersionFloor(version, RECOMMENDED_PHI_VERSION);
}
