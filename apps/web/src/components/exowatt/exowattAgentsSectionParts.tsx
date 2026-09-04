import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { readLocalApi } from "../../localApi";

/** feads links open in the system browser (desktop shell or a new tab), never in-app. */
export function openFeadsLink(url: string): void {
  void readLocalApi()?.shell.openExternal(url);
}

/** One quiet sentence: the only shape an empty or error state takes in these sections. */
export function SectionSentence({
  children,
  tone,
}: {
  readonly children: ReactNode;
  readonly tone?: "error";
}) {
  return (
    <p
      className={
        tone === "error"
          ? "px-2 py-2 text-xs text-destructive-foreground"
          : "px-2 py-2 text-xs text-muted-foreground"
      }
    >
      {children}
    </p>
  );
}

/** Shared "not configured" sentence for every feads-fed section. */
export function FeadsUnconfiguredSentence({ what }: { readonly what: string }) {
  return (
    <SectionSentence>
      Add a feads token in{" "}
      <Link
        to="/settings/integrations"
        className="text-foreground underline-offset-2 hover:underline"
      >
        Settings › Integrations
      </Link>{" "}
      to see {what} here.
    </SectionSentence>
  );
}
