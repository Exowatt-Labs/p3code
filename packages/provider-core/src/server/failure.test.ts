import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderSetupError,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  knownProviderFailureMessage,
  makeProviderFailure,
  makeProviderFailureTurnItem,
  MAX_PROVIDER_FAILURE_MESSAGE_LENGTH,
  ContextHandoffBudgetError,
  ContextHandoffBackgroundWorkError,
} from "./failure.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

it("redacts credentials and URL secrets from provider failures", () => {
  const failure = makeProviderFailure({
    message:
      'request failed: Authorization: Bearer bearer-secret https://user:pass@example.test/path?access_token=url-secret#fragment {"token":"json-secret"} api_key=key-secret sk-abcdefghijklmnop',
    code: "provider_rejected",
    class: "provider_error",
  });

  assert.equal(failure.class, "provider_error");
  assert.equal(failure.code, "provider_rejected");
  assert.include(failure.message, "[REDACTED]");
  assert.include(failure.message, "https://example.test/path");
  assert.notInclude(failure.message, "bearer-secret");
  assert.notInclude(failure.message, "user:pass");
  assert.notInclude(failure.message, "url-secret");
  assert.notInclude(failure.message, "json-secret");
  assert.notInclude(failure.message, "key-secret");
  assert.notInclude(failure.message, "sk-abcdefghijklmnop");
});

it("redacts credentials whose key names end in a credential word", () => {
  const failure = makeProviderFailure({
    code: '{"refresh_token":"code value"}',
    message:
      'oauth refresh failed: client_secret=client-value refresh_token=refresh-value {"client_secret":"json-value"} clientSecret: camel-value X-Auth-Token: header-value max_tokens=4096',
  });

  assert.equal(failure.code, '{"refresh_token":"[REDACTED]"}');
  assert.equal(
    failure.message,
    'oauth refresh failed: client_secret=[REDACTED] refresh_token=[REDACTED] {"client_secret":"[REDACTED]"} clientSecret: [REDACTED] X-Auth-Token: [REDACTED] max_tokens=4096',
  );
});

it("redacts complete quoted paths and colon-separated path lists without mangling URLs", () => {
  const failure = makeProviderFailure({
    message:
      'file "/Users/Alice Smith/.config/provider/credential.json" PATH=/Users/alice/private:/Users/bob/private https://example.test/safe/path?token=private',
  });
  assert.notInclude(failure.message, "Alice Smith");
  assert.notInclude(failure.message, "/Users/alice/private");
  assert.notInclude(failure.message, "/Users/bob/private");
  assert.include(failure.message, "https://example.test/safe/path");
  assert.notInclude(failure.message, "token=private");
});

it("redacts file URLs, UNC paths, and quoted paths containing apostrophes", () => {
  const failure = makeProviderFailure({
    message: `file "/Users/O'Connor/private/credential.json" "C:\\Users\\O'Connor\\private.txt" "C:/Users/Alice Smith/private/provider.json" file:///Users/O'Connor/private/provider.json \\\\server\\users\\Alice\\provider.json`,
  });
  for (const secret of ["O'Connor", "Alice", "provider.json", "\\\\server\\users"]) {
    assert.notInclude(failure.message, secret);
  }
});

it("redacts entire unquoted path tokens with punctuation and Windows path lists", () => {
  const failure = makeProviderFailure({
    message:
      "file /Users/alice/private;credentials.json PATH=C:\\private;D:\\private https://example.test/safe/path",
  });
  for (const secret of ["credentials.json", "C:\\private", "D:\\private", "/Users/alice/private"]) {
    assert.notInclude(failure.message, secret);
  }
  assert.include(failure.message, "https://example.test/safe/path");
});

it("exowatt: keeps slash-command guidance while redacting real paths", () => {
  const failure = makeProviderFailure({
    message:
      "Claude stopped: the prompt exceeds the model's context window. Run /compact or start a new thread (/login, /clear). Config: /Users/alice/.claude/settings.json",
  });
  assert.include(failure.message, "Run /compact or start a new thread (/login, /clear).");
  assert.notInclude(failure.message, "/Users/alice");
  assert.include(failure.message, "Config: [REDACTED_PATH]");
});

it("exowatt: keeps sentence punctuation after a redacted path", () => {
  assert.equal(
    makeProviderFailure({ message: "Config not found at /a/b/c. Fix the path and retry." }).message,
    "Config not found at [REDACTED_PATH]. Fix the path and retry.",
  );
  const withExtension = makeProviderFailure({
    message:
      "Could not read /a/b/file.json. Also tried (C:\\private\\x.json), ~/.config/y.toml; done",
  }).message;
  assert.equal(
    withExtension,
    "Could not read [REDACTED_PATH]. Also tried ([REDACTED_PATH]), [REDACTED_PATH]; done",
  );
  for (const secret of ["file.json", "x.json", "y.toml", "private"]) {
    assert.notInclude(withExtension, secret);
  }
});

it("redacts network and relative path prefixes without redacting HTTP URLs", () => {
  const failure = makeProviderFailure({
    message: `open '//server/users/Alice Smith/provider.json' open ../.config/provider/credential.json open ~/.config/provider/token.json open "../private/Alice Smith/credential.json" https://example.test/safe/path`,
  });
  for (const secret of [
    "Alice Smith",
    "credential.json",
    "provider.json",
    "token.json",
    "//server/users",
  ]) {
    assert.notInclude(failure.message, secret);
  }
  assert.include(failure.message, "https://example.test/safe/path");
});

it("reports an oversized provider request as not retryable instead of the gateway's error page", () => {
  for (const message of [
    "413 <html>\n<head><title>413 Request Entity Too Large</title></head>\n<body>\n<center><h1>413 Request Entity Too Large</h1></center>\n<hr><center>nginx</center>\n</body>\n</html>",
    "unexpected status 413 Payload Too Large: request body exceeds the limit",
    'API Error: 413 {"type":"error","error":{"type":"request_too_large"}}',
  ]) {
    const failure = makeProviderFailure({ message, class: "provider_error", retryable: true });

    assert.equal(failure.class, "provider_error");
    assert.equal(failure.retryable, false);
    assert.equal(
      failure.message,
      "This thread's request is too large for the provider (HTTP 413), so retrying fails the same way. Start a fresh session with /clear, or continue in a new thread.",
    );
  }
  for (const message of [
    "Request too large for gpt-4o on tokens per min (TPM): Limit 30000, Requested 41300.",
    "Rate limited after 413 requests.",
    "Tool result content too large to return.",
  ]) {
    const failure = makeProviderFailure({ message, retryable: true });
    assert.equal(failure.message, message);
    assert.equal(failure.retryable, true);
  }
});

it("does not expose arbitrary cause messages and preserves explicit messages", () => {
  const cause = new Error("Adapter failed", {
    cause: new Error("Session expired. Sign in again."),
  });
  for (const value of [
    cause,
    Cause.fail(cause),
    "Session expired. Sign in again.",
    { message: "Session expired. Sign in again." },
  ]) {
    assert.equal(makeProviderFailure({ cause: value }).message, "Provider turn failed.");
    assert.equal(
      makeProviderFailure({ cause: value, message: "Provider connection closed." }).message,
      "Provider connection closed.",
    );
  }
});

it("preserves actionable T3 errors wrapped by turn startup", () => {
  for (const error of [
    new ContextHandoffBudgetError(),
    new ContextHandoffBackgroundWorkError(),
    new ProviderSetupError({
      instanceId: ProviderInstanceId.make("codex"),
      operation: "runtime",
      detail: "Codex 0.144.3 does not work with this T3 Code release.",
    }),
  ]) {
    const cause = new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: ProviderDriverKind.make("codex"),
      threadId: ThreadId.make("thread:handoff-error"),
      providerThreadId: ProviderThreadId.make("provider-thread:handoff-error"),
      runId: RunId.make("run:handoff-error"),
      cause: error,
    });
    assert.equal(makeProviderFailure({ cause: Cause.fail(cause) }).message, error.message);
  }
  const unanswered = {
    _tag: "CodexAppServerUnresponsiveError",
    message: "Codex app-server did not answer turn/start within 2 minutes.",
  };
  assert.equal(
    makeProviderFailure({
      cause: Cause.fail({ _tag: "ProviderAdapterEventStreamError", cause: unanswered }),
    }).message,
    unanswered.message,
  );
});

it("tells the user to sign in only when an ACP agent answers auth_required", () => {
  const providerSessionId = ProviderSessionId.make("provider-session:private-id");
  const sessionOpenFailure = (code: number) => ({
    _tag: "ProviderSessionOpenError",
    cause: new ProviderAdapter.ProviderAdapterOpenSessionError({
      driver: ProviderDriverKind.make("acpRegistry"),
      providerSessionId,
      cause: Cause.fail({ _tag: "AcpRequestError", code, errorMessage: "Private agent text" }),
    }),
  });

  assert.equal(
    makeProviderFailure({ cause: Cause.fail(sessionOpenFailure(-32000)) }).message,
    "The provider needs you to sign in. Sign in from its provider settings or with its own CLI or app, then retry the turn.",
  );
  assert.isUndefined(knownProviderFailureMessage(sessionOpenFailure(-32603)));
});

it("surfaces Codex managed requirements rejections for simple and compound policy variants", () => {
  const codexRejection = (message: string) =>
    new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: ProviderDriverKind.make("codex"),
      threadId: ThreadId.make("thread:codex-requirements"),
      providerThreadId: ProviderThreadId.make("provider-thread:codex-requirements"),
      runId: RunId.make("run:codex-requirements"),
      cause: {
        _tag: "CodexAppServerRequestError",
        method: "turn/start",
        message,
      },
    });

  assert.equal(
    makeProviderFailure({
      cause: Cause.fail(
        codexRejection(
          "invalid thread settings override: invalid value for `approval_policy`: `Never` is not in the allowed set [OnRequest, UnlessTrusted]",
        ),
      ),
    }).message,
    "Codex's managed requirements do not allow `approval_policy` `Never`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.",
  );

  assert.equal(
    makeProviderFailure({
      cause: Cause.fail(
        codexRejection(
          "invalid thread settings override: invalid value for `approval_policy`: `Granular(GranularApprovalConfig { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: true })` is not in the allowed set [Never, OnRequest, UnlessTrusted]",
        ),
      ),
    }).message,
    "Codex's managed requirements do not allow `approval_policy` `Granular`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.",
  );

  const sandboxFailure = makeProviderFailure({
    cause: Cause.fail(
      codexRejection(
        'invalid thread settings override: invalid value for `sandbox_mode`: `WorkspaceWrite { writable_roots: ["/private/secret"] }` is not in the allowed set [ReadOnly]',
      ),
    ),
  });
  assert.equal(
    sandboxFailure.message,
    "Codex's managed requirements do not allow `sandbox_mode` `WorkspaceWrite`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.",
  );
  assert.notInclude(sandboxFailure.message, "/private/secret");

  // Codex 0.177's permission-profile requirements reject Full access with this wording.
  const profileFailure = makeProviderFailure({
    cause: Cause.fail(codexRejection("managed requirements do not allow `:danger-full-access`")),
  });
  assert.include(profileFailure.message, "managed requirements");
  assert.include(profileFailure.message, "Switch the thread to an access mode the policy allows.");

  assert.isUndefined(
    knownProviderFailureMessage(codexRejection("unrelated internal codex error with secret=xyz")),
  );
});

it("diagnoses a provider-start stage without exposing arbitrary argv, environment or credentials", () => {
  const wrap = (cause: unknown) =>
    new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: ProviderDriverKind.make("codex"),
      threadId: ThreadId.make("thread:provider-start-diagnostic"),
      providerThreadId: ProviderThreadId.make("provider-thread:provider-start-diagnostic"),
      runId: RunId.make("run:provider-start-diagnostic"),
      cause,
    });
  const nested = new Error(
    "spawn ENOENT: --provider-key=unlabelled-private-value /Users/alice/.config/provider/credential.json API_URL=https://user:pass@example.test/start?token=url-secret MY_ENV=plain-private-value",
  );
  const failure = makeProviderFailure({ cause: Cause.fail(wrap(nested)), class: "provider_error" });

  assert.equal(
    failure.message,
    "Provider turn startup failed (spawn): executable or file not found (ENOENT).",
  );
  for (const secret of ["private-value", "/Users/alice", "url-secret", "user:pass"]) {
    assert.notInclude(failure.message, secret);
  }
  assert.equal(
    makeProviderFailure({ cause: wrap(new Error("some arbitrary error with plain-private-value")) })
      .message,
    "The provider could not start this turn. Retry the turn; if it keeps failing, check the provider setup and server logs.",
  );
  assert.equal(
    makeProviderFailure({
      cause: wrap(
        Object.assign(new Error("connect ECONNREFUSED /tmp/ENOENT/provider.sock"), {
          code: "ECONNREFUSED",
        }),
      ),
    }).message,
    "Provider turn startup failed (connection): connection refused (ECONNREFUSED).",
  );
  for (const text of ["Unsupported argument --ENOENT", "spawn failed with argv --model ENOENT"]) {
    assert.equal(
      makeProviderFailure({ cause: wrap(new Error(text)) }).message,
      "The provider could not start this turn. Retry the turn; if it keeps failing, check the provider setup and server logs.",
    );
  }
  assert.equal(
    makeProviderFailure({ cause: wrap(new Error("connect ECONNREFUSED --model ENOENT")) }).message,
    "Provider turn startup failed (connection): connection refused (ECONNREFUSED).",
  );
  assert.equal(
    makeProviderFailure({ cause: wrap(new Error("spawn ENOENT: --label ECONNREFUSED")) }).message,
    "Provider turn startup failed (spawn): executable or file not found (ENOENT).",
  );
  assert.equal(
    makeProviderFailure({
      cause: wrap(Object.assign(new Error("spawn ENOENT EIO"), { code: "EIO" })),
    }).message,
    "The provider could not start this turn. Retry the turn; if it keeps failing, check the provider setup and server logs.",
  );
  for (const code of ["ENOENT", "EACCES"] as const) {
    const failure = makeProviderFailure({
      cause: wrap(Object.assign(new Error(`read ${code} /missing/attachment.png`), { code })),
    });
    assert.notInclude(failure.message, "(spawn)");
    assert.include(failure.message, code);
  }
  assert.equal(
    makeProviderFailure({ cause: wrap("This provider does not support context compaction.") })
      .message,
    "This provider does not support context compaction.",
  );
});

it("exowatt: a typed attachment reason outranks the startup code diagnosis", () => {
  const failure = makeProviderFailure({
    cause: new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: ProviderDriverKind.make("codex"),
      threadId: ThreadId.make("thread:attachment-unreadable"),
      providerThreadId: ProviderThreadId.make("provider-thread:attachment-unreadable"),
      runId: RunId.make("run:attachment-unreadable"),
      cause: new ProviderAdapter.ProviderAdapterProtocolError({
        driver: ProviderDriverKind.make("codex"),
        detail: "Failed to read attachment 'private-attachment-id'",
        reason: "attachment_unreadable",
        cause: Object.assign(new Error("read ENOENT /Users/alice/attachment.png"), {
          code: "ENOENT",
        }),
      }),
    }),
  });
  assert.equal(
    failure.message,
    "The provider could not start this turn: an attachment could not be read. Retry the turn; if it keeps failing, check the provider setup and server logs.",
  );
});

it("does not expose defect text nested inside a known error category", () => {
  const failure = makeProviderFailure({
    cause: {
      _tag: "ProviderAdapterEventStreamError",
      cause: new Error(
        `Session rejected: Bearer nested-secret https://user:pass@example.test/path?token=secret ${"x".repeat(5000)}`,
      ),
    },
  });
  assert.include(failure.message, "provider event stream closed unexpectedly");
  assert.notInclude(failure.message, "Session rejected:");
  assert.notInclude(failure.message, "nested-secret");
  assert.notInclude(failure.message, "user:pass");
  assert.notInclude(failure.message, "token=secret");
  assert.isBelow(failure.message.length, MAX_PROVIDER_FAILURE_MESSAGE_LENGTH);
});

it("truncates long provider failure messages at whole grapheme clusters", () => {
  const limit = MAX_PROVIDER_FAILURE_MESSAGE_LENGTH - 1;
  for (const cluster of ["\u{1F1E9}\u{1F1EA}", "\u{1F469}\u200D\u{1F4BB}", "e\u0301"]) {
    const kept = "x".repeat(limit - cluster.length + 1);
    const failure = makeProviderFailure({ message: `${kept}${cluster} tail` });
    assert.equal(failure.message, `${kept}…`);
  }
});

it("keeps only trusted Google account verification URLs on provider failures", () => {
  const validUrls = [
    "https://accounts.google.com/v3/signin/continue?plt=fixture&flowName=GlifWebSignIn",
    "https://accounts.google.com/signin/continue?sarp=1&scc=1&plt=fixture",
  ];
  for (const url of validUrls) {
    assert.equal(makeProviderFailure({ verificationUrl: url }).verificationUrl, url);
  }
  for (const invalid of [
    undefined,
    "",
    "http://accounts.google.com/v3/signin/continue?plt=fixture",
    "https://accounts.google.com/v3/signin/continue?",
    "https://accounts.google.com/logout?continue=https://example.invalid",
    "https://accounts.google.com.example.invalid/v3/signin/continue?plt=fixture",
    "https://accounts.google.com/v3/signin/continue?plt=fixture#frag",
    "https://accounts.google.com/v3/signin/continue?plt=fixture\u0007",
  ]) {
    assert.isUndefined(makeProviderFailure({ verificationUrl: invalid }).verificationUrl);
  }
});

it.effect("keys terminal failure items by provider turn across retries and fallback paths", () =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const driver = ProviderDriverKind.make("codex");
    const runId = RunId.make("run:provider-failure-id");
    const base = {
      idAllocator,
      driver,
      threadId: ThreadId.make("thread:provider-failure-id"),
      runId,
      nodeId: NodeId.make("node:provider-failure-id"),
      providerThreadId: ProviderThreadId.make("provider-thread:provider-failure-id"),
      itemOrdinal: 101,
      failure: makeProviderFailure({ message: "Provider failed" }),
      occurredAt: DateTime.makeUnsafe("2026-06-22T12:00:00.000Z"),
    } as const;
    const firstTurnId = ProviderTurnId.make("provider-turn:provider-failure-id:first");
    const secondTurnId = ProviderTurnId.make("provider-turn:provider-failure-id:second");

    const firstAttempt = makeProviderFailureTurnItem({
      ...base,
      providerTurnId: firstTurnId,
    });
    const retriedAttempt = makeProviderFailureTurnItem({
      ...base,
      providerTurnId: secondTurnId,
    });
    const ingestorFallback = makeProviderFailureTurnItem({
      ...base,
      runId: null,
      nodeId: null,
      providerTurnId: firstTurnId,
    });

    assert.notEqual(firstAttempt.id, retriedAttempt.id);
    assert.equal(firstAttempt.id, ingestorFallback.id);
    assert.equal(firstAttempt.ordinal, 101);
  }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)))),
);
