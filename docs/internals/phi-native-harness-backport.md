# Phi native harness backport

## Decision

Do not register Phi as a provider on the current stable architecture. P3 Code's
`exowatt/main` still uses the legacy provider-session facade, while upstream T3
Code PR #7211 is built on the completed Orchestration V2 cutover. Advertising
Phi as enabled or making it the default before its lifecycle is represented
would create a provider that appears usable but cannot preserve the semantics
the upstream adapter requires.

The focused prerequisite in this branch is the native `phi --mode rpc` JSONL
transport and launch policy. It deliberately uses the `phi` binary from
`@earendil-works/pi-coding-agent`, defaults the model to inherit, and does not
disable Phi's extensions, packages, skills, context files, auth, models, or
native session store under `~/.pi/agent`.

## Why PR #7211 cannot be cherry-picked safely

At the reviewed revisions, the stable branch has no
`apps/server/src/orchestration-v2` tree. The upstream Pi branch is 439 commits
ahead of the common ancestor and differs across 1,117 files. PR #7211 relies on
V2 contracts and services for:

- native provider-thread identity, session adoption, turn refs, and rollback;
- ordered session and turn event ingestion with `agent_settled` terminalization;
- blocking extension UI requests for permissions and structured user input;
- provider stop/restart ownership and active steering;
- scoped T3 MCP credentials injected before provider session open;
- portable handoff, forks, subagent projection, and per-turn token usage.

The legacy adapter interface has similarly named operations, but not the V2
state model that makes their ordering and persistence guarantees explicit.
Translating only the method names would reproduce the weaker bridge behavior
this integration is intended to avoid.

## Safe delivery sequence

1. Land the native Phi JSONL transport and launch-policy tests from this branch.
2. Rebase P3 Code onto the upstream Orchestration V2 cutover (or merge the
   equivalent upstream stack), preserving Exowatt branding and release changes.
3. Port PR #7211's Pi provider as `phi`, with:
   - driver kind and display name `phi` / `Phi`;
   - default executable `phi`, package `@earendil-works/pi-coding-agent`;
   - version floor compatible with the installed 0.83.0 package;
   - native state rooted in Phi's unchanged `~/.pi/agent`;
   - the inherited/default model sentinel selected by default;
   - the T3-owned MCP extension renamed for P3/Phi but otherwise retaining the
     scoped bearer, permission hook, and system-prompt injection design.
4. Make Phi enabled and the default provider only after adapter replay tests,
   provider discovery, permissions, stop/steer, rollback, MCP injection, and a
   real 0.83.0 smoke test pass.
5. Keep upstream Pi compatibility as an optional binary override if desired;
   do not use the Grok/ACP adapter for Phi.

## Current feature status

This branch does **not** make Phi first-class or default. It provides the
native transport boundary and the state-preserving launch contract needed by
the eventual V2 adapter. Session/event/tool/permission projection, T3 MCP
injection, discovery UI, text generation, rollback, steering, subagents, and
default-provider selection remain blocked on the V2 cutover.
