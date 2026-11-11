import type { OrgSignInStatus } from "@t3tools/contracts";

export type P3CloudProfile =
  | { readonly kind: "signed-out"; readonly connecting: boolean }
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
  const person = status.person;
  if (person === null || status.phase === "signed-out" || status.phase === "waiting") {
    return { kind: "signed-out", connecting: status.phase !== "signed-out" };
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
