import type { OrgSignInStatus } from "@t3tools/contracts";

export type P3CloudProfile =
  | { readonly kind: "signed-out" }
  /** The browser is open: the one-click sign-in (`code: null`) or a device code to approve. */
  | { readonly kind: "waiting"; readonly code: string | null }
  /** Signed in; this machine is being set up (`progress` is the step running now). */
  | { readonly kind: "setting-up"; readonly progress: string | null }
  | {
      readonly kind: "signed-in";
      readonly name: string;
      readonly email: string;
      readonly avatarUrl: string | null;
      readonly initials: string;
      readonly pending: boolean;
    };

/** `null` hides the P3 Cloud row: sign-in is off, or its status has not loaded yet. */
export function resolveP3CloudProfile(status: OrgSignInStatus | null): P3CloudProfile | null {
  if (status === null || status.phase === "unavailable") return null;
  if (status.phase === "waiting") {
    return { kind: "waiting", code: status.flow === "browser" ? null : status.userCode };
  }
  const person = status.person;
  if (person === null || status.phase === "signed-out") {
    return status.phase === "setting-up"
      ? { kind: "setting-up", progress: status.progress }
      : { kind: "signed-out" };
  }
  const name = person.displayName || person.email;
  return {
    kind: "signed-in",
    name,
    email: person.email,
    avatarUrl: person.avatarUrl ?? null,
    initials: initialsFor(name),
    pending: status.phase === "pending-approval",
  };
}

function initialsFor(name: string): string {
  const words = (name.split("@")[0] ?? "").trim().split(/\s+/).filter(Boolean);
  const letter = (word: string | undefined) => (word ? (Array.from(word)[0] ?? "") : "");
  const initials = letter(words[0]) + (words.length > 1 ? letter(words.at(-1)) : "");
  return initials.toUpperCase() || "?";
}
