// @effect-diagnostics nodeBuiltinImport:off - this guard reads repository files synchronously.
// exowatt-context-usage-guard: the context-window hover's cost and prompt-cache rows cross four
// packages, and upstream merges have dropped pieces of it without a compile error (the
// orchestration-v2 port lost the cache figures; the cost line is one prop away from dead).
// See docs/internals/exowatt-delta.md before deleting a line here.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { assert, it } from "@effect/vitest";

const read = (path: string) =>
  NodeFS.readFileSync(NodeURL.fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

it("keeps Phi's session cost flowing from the adapter to the provider turn", () => {
  assert.include(read("packages/contracts/src/orchestrationV2.ts"), "costUsd: Schema.optional(");
  const adapter = read("packages/provider-pi/src/server/adapter.ts");
  assert.include(adapter, 'recordNumber(stats, "cost")');
  assert.include(adapter, "costUsd: statsUsage.costUsd");
});

it("keeps the composer feeding provider turns into the meter and the meter rendering P3's rows", () => {
  assert.include(
    read("apps/web/src/components/ChatView.tsx"),
    "contextWindowProviderTurns={serverProjection?.providerTurns ?? []}",
  );
  const composer = read("apps/web/src/components/chat/ChatComposer.tsx");
  assert.include(composer, "withProviderTurnCost(");
  assert.include(composer, "contextWindowProviderTurns,");
  assert.include(
    read("apps/web/src/components/chat/ContextWindowMeter.tsx"),
    "<ExowattContextUsageDetails usage={usage} />",
  );
});
