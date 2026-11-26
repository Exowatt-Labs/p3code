import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClientSettingsPatch,
  ClientServerSettingsPatch,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  idleCompactionPatch,
  isSameModelFavorite,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("composer context row in threads", () => {
  it("is on for everyone, including installs that stored the old key's default", () => {
    expect(decodeClientSettings({}).composerContextStripInThreads).toBe(true);
    // The old key's persisted `false` was only ever its default, so it no longer applies.
    expect(
      decodeClientSettings({ persistComposerContextStrip: false }).composerContextStripInThreads,
    ).toBe(true);
  });

  it("keeps a choice to turn it off", () => {
    const off = decodeClientSettings({ composerContextStripInThreads: false });
    expect(off.composerContextStripInThreads).toBe(false);
    expect(decodeClientSettings(encodeClientSettings(off)).composerContextStripInThreads).toBe(
      false,
    );
  });
});

describe("ServerSettings response streaming", () => {
  // exowatt: P3 keeps token streaming and makes it the default.
  it("defaults to token streaming", () => {
    expect(decodeServerSettings({}).responseStreamingMode).toBe("token");
  });

  it.each(["turn", "paragraph", "token"])(
    "round-trips %s as an environment setting and project override",
    (responseStreamingMode) => {
      const input = {
        responseStreamingMode,
        projectSettingsOverrides: { project: { responseStreamingMode } },
      };
      expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
      expect(decodeServerSettingsPatch(input)).toEqual(input);
    },
  );

  it.each(["unsupported"])("rejects %s in settings snapshots and writes", (mode) => {
    for (const input of [
      { responseStreamingMode: mode },
      { projectSettingsOverrides: { project: { responseStreamingMode: mode } } },
    ]) {
      expect(() => decodeServerSettings(input)).toThrow();
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

describe("ServerSettings FluxBots link (P3)", () => {
  it("decodes a settings file written before the link existed as off", () => {
    expect(decodeServerSettings({ exowattPeerInbound: "off" }).exowattFluxbotsLink).toEqual({
      enabled: false,
      botAccess: {},
    });
  });

  it("keeps per-bot access levels, defaults to none, and rejects an unknown level", () => {
    expect(
      decodeServerSettings({ exowattFluxbotsLink: { enabled: true } }).exowattFluxbotsLink,
    ).toEqual({ enabled: true, botAccess: {} });
    const exowattFluxbotsLink = { enabled: true, botAccess: { bot_1: "full", bot_2: "reply" } };
    expect(decodeServerSettings({ exowattFluxbotsLink }).exowattFluxbotsLink).toEqual(
      exowattFluxbotsLink,
    );
    expect(() =>
      decodeServerSettings({
        exowattFluxbotsLink: { enabled: true, botAccess: { bot_1: "root" } },
      }),
    ).toThrow();
  });

  it("round-trips the switch and patches it whole", () => {
    const exowattFluxbotsLink = { enabled: true, botAccess: { bot_1: "reply" as const } };
    expect(encodeServerSettings(decodeServerSettings({ exowattFluxbotsLink }))).toMatchObject({
      exowattFluxbotsLink,
    });
    expect(decodeServerSettingsPatch({ exowattFluxbotsLink })).toEqual({ exowattFluxbotsLink });
  });

  it("drops a baseUrl an older build wrote: the address is the FluxBots integration's", () => {
    expect(
      decodeServerSettings({
        exowattFluxbotsLink: { enabled: true, baseUrl: "https://fluxbots.apps.exowatt.com" },
      }).exowattFluxbotsLink,
    ).toEqual({ enabled: true, botAccess: {} });
  });

  it("is not client-writable through a settings patch and needs access:write if it gets there", () => {
    const exowattFluxbotsLink = { enabled: true, botAccess: { bot_1: "full" as const } };
    expect(
      decodeClientServerSettingsPatch({ exowattFluxbotsLink, newWorktreesStartFromOrigin: false }),
    ).toEqual({ newWorktreesStartFromOrigin: false });
    expect(requiredScopesForServerSettingsPatch({ exowattFluxbotsLink })).toEqual(["access:write"]);
  });
});

it("drops theme defaults from a client's settings patch but keeps a project's theme", () => {
  // exowatt: a project theme is an override a client may set from project settings.
  const projectSettingsOverrides = { project: { defaultTheme: "ember" } };
  expect(
    decodeClientServerSettingsPatch({
      newWorktreesStartFromOrigin: false,
      defaultTheme: "grove",
      defaultThemeSetAt: "2026-11-13T00:00:00.000Z",
      defaultAppearance: "dark",
      defaultAppearanceSetAt: "2026-11-13T00:00:00.000Z",
      projectSettingsOverrides,
    }),
  ).toEqual({ newWorktreesStartFromOrigin: false, projectSettingsOverrides });
  expect(decodeServerSettings({ projectSettingsOverrides }).projectSettingsOverrides).toEqual(
    projectSettingsOverrides,
  );
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("accepts partial custom patches but requires complete stored project rules", () => {
    expect(
      decodeServerSettingsPatch({
        worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } },
      }),
    ).toEqual({ worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } });
    expect(() =>
      decodeServerSettings({
        projectSettingsOverrides: {
          project: { worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } },
        },
      }),
    ).toThrow();
    expect(
      decodeServerSettings({
        projectSettingsOverrides: {
          project: {
            worktreeCleanup: {
              mode: "custom",
              rules: {
                worktreeAfterDays: null,
                worktreeOnMerge: false,
                worktreeOnDelete: false,
                worktreeUnchanged: false,
              },
            },
          },
        },
      }).projectSettingsOverrides[ProjectId.make("project")]?.worktreeCleanup,
    ).toMatchObject({
      mode: "custom",
      rules: { worktreeSettledAfterDays: null, worktreeKeepWhen: "uncommitted-changes" },
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings usage price overrides", () => {
  const prices = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };

  it("rejects empty model IDs and incomplete input/output pricing", () => {
    for (const usagePriceOverrides of [
      { " ": prices },
      { "example-model": { inputCostPerMillionTokens: 2 } },
      { "example-model": { outputCostPerMillionTokens: 8 } },
    ]) {
      expect(() => decodeServerSettingsPatch({ usagePriceOverrides })).toThrow();
    }
  });

  it("ignores an invalid model filter without dropping the other settings", () => {
    const valid = { include: [{ provider: "newer-provider", model: "orbit-1" }] };
    expect(decodeServerSettings({ usageModelFilter: valid }).usageModelFilter).toEqual(valid);
    const settings = decodeServerSettings({
      usageModelFilter: { exclude: [{ model: "" }] },
      usageModelAliases: { "drift-9": "orbit-1" },
    });
    expect(settings.usageModelFilter).toBeUndefined();
    expect(settings.usageModelAliases).toEqual({ "drift-9": "orbit-1" });
  });
});

it("drops a hand-edited non-string hidden tag and keeps the rest of the settings", () => {
  const settings = decodeServerSettings({
    hiddenThreadTags: ["private", 123],
    hideTaggedThreads: true,
  });
  expect(settings.hiddenThreadTags).toEqual(["private"]);
  expect(settings.hideTaggedThreads).toBe(true);
});

describe("ServerSettings secret providers", () => {
  const onePassword = (account: string) => ({
    kind: "one_password",
    label: "Personal",
    config: { account },
  });

  it("keeps an unknown kind or a longer label from invalidating the rest of the settings", () => {
    const openbao = { kind: "openbao", label: "V".repeat(65), config: { address: "https://x" } };
    const decoded = decodeServerSettings({
      worktreesDirectory: "/work",
      secretProviders: { vault: openbao, personal: onePassword("my.1password.com") },
    });
    expect(decoded.worktreesDirectory).toBe("/work");
    expect(encodeServerSettings(decoded).secretProviders).toEqual({
      vault: openbao,
      personal: onePassword("my.1password.com"),
    });
  });

  it("accepts slug ids and null removals but no id that is not a slug", () => {
    expect(
      decodeServerSettingsPatch({
        secretProviders: { "1password": onePassword("my.1password.com"), work: null },
      }).secretProviders,
    ).toEqual({ "1password": onePassword("my.1password.com"), work: null });
    for (const id of ["", "My Vault", "a/b", "-vault"]) {
      expect(() =>
        decodeServerSettingsPatch({ secretProviders: { [id]: onePassword("my.1password.com") } }),
      ).toThrow();
    }
    expect(() =>
      decodeServerSettingsPatch({
        secretProviders: { work: { ...onePassword("my.1password.com"), label: "V".repeat(65) } },
      }),
    ).toThrow();
  });

  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("reads the mode from the legacy switch, in either form servers saved it", () => {
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: true }))).toBe(
      "beforeCacheExpires",
    );
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: "off" }))).toBe("off");
    expect(globalIdleCompaction(decodeServerSettings({}))).toBe("onReturn");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });

  it("patches the field the server reads", () => {
    expect(
      idleCompactionPatch({ compactIdleThreads: false, idleCompaction: "onReturn" }, "off"),
    ).toEqual({
      idleCompaction: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: "onReturn" }, "off")).toEqual({
      compactIdleThreads: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: false }, "beforeCacheExpires")).toEqual({
      compactIdleThreads: true,
    });
  });
});

describe("ClientSettings notifications", () => {
  it("requires opt-in when existing settings omit notification preferences", () => {
    expect(decodeClientSettings({}).notificationMode).toBe("off");
    expect(decodeClientSettings({}).inAppNotificationsEnabled).toBe(false);
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("inAppNotificationsEnabled");
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("notificationMode");
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("ClientSettings sidebar (P3)", () => {
  // exowatt: upstream defaults the Working shelf on (3de45c6254); it would bypass P3's saved sort.
  it("keeps the Working shelf off by default and patchable", () => {
    expect(decodeClientSettings({}).sidebarWorkingShelfEnabled).toBe(false);
    expect(
      decodeClientSettings({ sidebarWorkingShelfEnabled: true }).sidebarWorkingShelfEnabled,
    ).toBe(true);
    expect(
      decodeClientSettingsPatch({ sidebarWorkingShelfEnabled: true }).sidebarWorkingShelfEnabled,
    ).toBe(true);
  });
});

describe("ClientSettings upstream 0.1.3 keys in the P3 patch", () => {
  it("decodes the math and browser search keys in client settings and patches", () => {
    const defaults = decodeClientSettings({});
    expect(defaults.mathRenderingEnabled).toBe(false);
    expect(defaults.browserSearchEngine).toBe("duckduckgo");
    // The retired redesign switch still decodes from older settings (ignored).
    expect(decodeClientSettings({ redesignEnabled: false })).not.toHaveProperty("redesignEnabled");
    const patch = {
      mathRenderingEnabled: true,
      browserSearchEngine: "custom",
      browserCustomSearchUrl: "https://search.example/?q=%s",
    };
    expect(decodeClientSettingsPatch(patch)).toEqual(patch);
  });
});

describe("ClientSettings context window meter", () => {
  it("ignores upstream's retired switch and P3's retired opt-out", () => {
    expect(decodeClientSettings({ contextWindowMeterEnabled: true })).not.toHaveProperty(
      "contextWindowMeterEnabled",
    );
    expect(decodeClientSettings({ "exowatt.contextWindowMeterHidden": true })).not.toHaveProperty(
      "exowatt.contextWindowMeterHidden",
    );
  });
});

describe("ClientSettings retired Orchestrator tab", () => {
  it("still decodes settings a build with the tab saved, without its keys", () => {
    const settings = decodeClientSettings({
      "exowatt.orchestratorTab": true,
      "exowatt.orchestratorThread": { environmentId: "env", threadId: "thread" },
      "exowatt.sidebarSort": "name",
    });
    expect(settings).not.toHaveProperty("exowatt.orchestratorTab");
    expect(settings).not.toHaveProperty("exowatt.orchestratorThread");
    expect(settings["exowatt.sidebarSort"]).toBe("name");
  });
});

describe("ClientSettings Exowatt customization", () => {
  it("defaults to the P3 visual profile", () => {
    const settings = decodeClientSettings({});

    expect(settings["exowatt.accent"]).toBe("default");
    expect(settings["exowatt.newThreadSunrise"]).toBe(true);
    expect(settings["exowatt.statusLightBlink"]).toBe("standard");
    expect(settings["exowatt.sidebarDensity"]).toBe("compact");
    expect(settings["exowatt.sidebarSort"]).toBe("activity");
    expect(settings["exowatt.sidebarSortReversed"]).toBe(false);
    expect(settings["exowatt.sidebarGroupByProject"]).toBe(false);
    expect(settings["exowatt.workspaceStateCallouts"]).toBe(true);
    expect(settings["exowatt.sidebarNestDispatched"]).toBe(false);
    expect(settings["exowatt.sidebarProjectSort"]).toBe("activity");
    expect(settings["exowatt.fluxbotsSidebar"]).toBe(true);
    expect(
      decodeClientSettings({ "exowatt.fluxbotsSidebar": false })["exowatt.fluxbotsSidebar"],
    ).toBe(false);
    expect(settings["exowatt.fluxbotsPinnedBots"]).toEqual([]);
    expect(() =>
      decodeClientSettingsPatch({ "exowatt.fluxbotsPinnedBots": ["a", "b", "c"] }),
    ).toThrow();
  });

  it("accepts every section order for the grouped default sidebar", () => {
    for (const order of ["activity", "created_at", "name", "manual"] as const) {
      expect(
        decodeClientSettingsPatch({ "exowatt.sidebarProjectSort": order })[
          "exowatt.sidebarProjectSort"
        ],
      ).toBe(order);
    }
    expect(() => decodeClientSettingsPatch({ "exowatt.sidebarProjectSort": "size" })).toThrow();
  });

  it("decodes every customization key through the persisted client schema", () => {
    const patch = decodeClientSettingsPatch({
      "exowatt.accent": "ocean",
      "exowatt.newThreadSunrise": false,
      "exowatt.statusLightBlink": "subtle",
      "exowatt.sidebarDensity": "compact",
      "exowatt.sidebarSort": "status",
      "exowatt.sidebarNestDispatched": true,
      "exowatt.workspaceStateCallouts": false,
    });

    expect(patch).toEqual({
      "exowatt.accent": "ocean",
      "exowatt.newThreadSunrise": false,
      "exowatt.statusLightBlink": "subtle",
      "exowatt.sidebarDensity": "compact",
      "exowatt.sidebarSort": "status",
      "exowatt.sidebarNestDispatched": true,
      "exowatt.workspaceStateCallouts": false,
    });
  });

  it("drops the retired exowatt.theme key so persisted settings keep decoding", () => {
    // Theme lives in the upstream appearance preference (useTheme); the
    // Customize page used to persist a parallel copy that fought it.
    const settings = decodeClientSettings({ "exowatt.theme": "dark" });

    expect(settings).not.toHaveProperty("exowatt.theme");
    expect(decodeClientSettingsPatch({ "exowatt.theme": "dark" })).not.toHaveProperty(
      "exowatt.theme",
    );
  });

  it("drops the removed Orchestrator tab keys so persisted settings keep decoding", () => {
    const retired = {
      "exowatt.orchestratorTab": true,
      "exowatt.orchestratorThread": { environmentId: "env", threadId: "thread" },
    };
    expect(decodeClientSettings(retired)).not.toHaveProperty("exowatt.orchestratorTab");
    expect(decodeClientSettingsPatch(retired)).not.toHaveProperty("exowatt.orchestratorThread");
  });

  it("rejects unsupported Exowatt customization values", () => {
    expect(() => decodeClientSettingsPatch({ "exowatt.statusLightBlink": "maximum" })).toThrow();
    expect(() => decodeClientSettingsPatch({ "exowatt.sidebarSort": "alphabetical" })).toThrow();
  });

  // P3's own dictation is gone (upstream's environment voice input replaces it).
  it("still decodes settings saved with the retired P3 dictation keys", () => {
    const settings = decodeClientSettings({
      "exowatt.voiceTranscriptionEngine": "local",
      "exowatt.localVoiceModel": "phonon-2",
      "exowatt.voiceLivePreview": false,
    });
    expect(settings).not.toHaveProperty("exowatt.voiceTranscriptionEngine");
    expect(settings).not.toHaveProperty("exowatt.localVoiceModel");
    expect(settings).not.toHaveProperty("exowatt.voiceLivePreview");
  });

  it("carries the retired sidebar header sort key over to exowatt.sidebarSort once", () => {
    const migrated = decodeClientSettings({ exowattSidebarThreadSortMode: "name" });
    expect(migrated["exowatt.sidebarSort"]).toBe("name");
    expect(migrated).not.toHaveProperty("exowattSidebarThreadSortMode");

    const bothPresent = decodeClientSettings({
      exowattSidebarThreadSortMode: "name",
      "exowatt.sidebarSort": "status",
    });
    expect(bothPresent["exowatt.sidebarSort"]).toBe("status");
  });

  it("carries the retired header group-by key over to exowatt.sidebarGroupByProject", () => {
    expect(decodeClientSettings({})["exowatt.sidebarGroupByProject"]).toBe(false);
    const migrated = decodeClientSettings({ exowattSidebarThreadGroupByProject: true });
    expect(migrated["exowatt.sidebarGroupByProject"]).toBe(true);
    expect(migrated).not.toHaveProperty("exowattSidebarThreadGroupByProject");
    expect(
      decodeClientSettings({
        exowattSidebarThreadGroupByProject: true,
        "exowatt.sidebarGroupByProject": false,
      })["exowatt.sidebarGroupByProject"],
    ).toBe(false);
  });

  it("retires the legacy sidebar opt-in and keeps that layout project-grouped", () => {
    const migrated = decodeClientSettings({ legacySidebarEnabled: true });
    expect(migrated).not.toHaveProperty("legacySidebarEnabled");
    expect(migrated["exowatt.sidebarGroupByProject"]).toBe(true);

    // An explicit grouping choice for the default sidebar wins over the
    // legacy-derived default, so re-reading an unflushed file stays idempotent.
    const alreadyChosen = decodeClientSettings({
      legacySidebarEnabled: true,
      "exowatt.sidebarGroupByProject": false,
    });
    expect(alreadyChosen["exowatt.sidebarGroupByProject"]).toBe(false);

    // Users who never opted into legacy keep upstream's flat stream.
    expect(
      decodeClientSettings({ legacySidebarEnabled: false })["exowatt.sidebarGroupByProject"],
    ).toBe(false);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const grok = ProviderDriverKind.make("grok");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: grok, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: {} })).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: grok, config: { enabled: true } })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings worktree defaults", () => {
  it("defaults the thread env mode to inherit and keeps stored values", () => {
    expect(decodeServerSettings({}).defaultThreadEnvMode).toBeNull();
    expect(decodeServerSettings({ defaultThreadEnvMode: "worktree" }).defaultThreadEnvMode).toBe(
      "worktree",
    );
    expect(
      decodeServerSettings({ defaultThreadEnvMode: "remote" }).defaultThreadEnvMode,
    ).toBeNull();
    expect(
      decodeServerSettingsPatch({ defaultThreadEnvMode: null }).defaultThreadEnvMode,
    ).toBeNull();
  });

  it("keeps an inherited thread env mode off the wire for older clients", () => {
    const encode = Schema.encodeSync(ServerSettings);
    expect("defaultThreadEnvMode" in encode(decodeServerSettings({}))).toBe(false);
    expect(
      encode(decodeServerSettings({ defaultThreadEnvMode: "worktree" })).defaultThreadEnvMode,
    ).toBe("worktree");
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    { legacy: " \t\n ", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

describe("ServerSettings environment icon", () => {
  it("decodes a kind from a newer server as null instead of failing the snapshot", () => {
    expect(decodeServerSettings({ environmentIcon: "toaster" }).environmentIcon).toBeNull();
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

// `deviceHosts` as it was decoded before EAS hosts existed: an SSH host needs a target.
const decodeOlderDeviceHostSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    deviceHosts: Schema.Array(Schema.Struct({ id: Schema.String, target: Schema.String })),
  }),
);

it("keeps EAS hosts out of the SSH host list servers and clients before EAS hosts decode", () => {
  const settings = decodeDeviceHostSettings({
    deviceHosts: [{ id: "mini", label: "Mac mini", target: "user@mini" }],
    easDeviceHosts: [{ kind: "eas", id: "eas", label: "EAS Simulator" }],
  });
  const wire = encodeServerSettings(settings);
  expect(decodeOlderDeviceHostSettings(wire).deviceHosts).toEqual([
    { id: "mini", target: "user@mini" },
  ]);
  expect(settings.easDeviceHosts.map((host) => host.id)).toEqual(["eas"]);
});

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before EAS hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("remote health-check timeout", () => {
  it("defaults new settings to five seconds", () => {
    expect(decodeClientSettings({}).remoteHealthCheckTimeoutSeconds).toBe(5);
  });

  it.each([1, 2, 5, 10, 30])("round-trips %s seconds", (value) => {
    const settings = decodeClientSettings({ remoteHealthCheckTimeoutSeconds: value });
    expect(
      decodeClientSettings(encodeClientSettings(settings)).remoteHealthCheckTimeoutSeconds,
    ).toBe(value);
    expect(
      decodeClientSettingsPatch({ remoteHealthCheckTimeoutSeconds: value })
        .remoteHealthCheckTimeoutSeconds,
    ).toBe(value);
  });

  it.each([0, -1, 1.5, 3, 60, "5", null])("rejects unsupported timeout %s", (value) => {
    expect(() => decodeClientSettings({ remoteHealthCheckTimeoutSeconds: value })).toThrow();
    expect(() => decodeClientSettingsPatch({ remoteHealthCheckTimeoutSeconds: value })).toThrow();
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("voice settings", () => {
  it("does not import voice consent from ordinary device preferences", () => {
    const imported = {
      voiceTranscriptionEnvironmentId: "env-1",
      voiceTranscriptionDestination: { kind: "environment", environmentId: "env-1" },
      speechPostProcessingEnabled: true,
    };
    expect(decodeClientSettings({}).speechSilenceFiltering).toBe(true);
    expect(decodeClientSettingsPatch({ speechSilenceFiltering: false })).toEqual({
      speechSilenceFiltering: false,
    });
    for (const key of Object.keys(imported)) {
      expect(decodeClientSettings(imported)).not.toHaveProperty(key);
      expect(decodeClientSettingsPatch(imported)).not.toHaveProperty(key);
    }
  });

  it("keeps the correction cue personal and project vocabulary on the environment", () => {
    expect(decodeClientSettings({}).speechCorrectionWord).toBe("");
    expect(() => decodeClientSettingsPatch({ speechCorrectionWord: "x".repeat(51) })).toThrow();
    expect(DEFAULT_SERVER_SETTINGS.speechProjectCustomWords).toEqual([]);
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("speechProjectCustomWords");
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });

  // exowatt: personal-default.
  it("keeps model favorites and saved combos, and reads an old default as unattributed", () => {
    const favorites = [
      { provider: "phi", model: "exowatt/opus" },
      { provider: "phi", model: "exowatt/opus", options: [{ id: "thinkingLevel", value: "high" }] },
      { provider: "phi", model: "exowatt/opus", options: [{ id: "thinkingLevel", value: "low" }] },
    ];
    const decoded = decodeServerSettings({
      favorites,
      defaultModelSelection: { instanceId: "phi", model: "exowatt/opus" },
    });
    expect(decoded.favorites).toEqual(favorites);
    expect(decoded.defaultModelSelectionSource).toBeNull();
    expect(encodeServerSettings(decoded)).toMatchObject({ favorites });
    expect(
      decodeServerSettings({ defaultModelSelectionSource: "person" }).defaultModelSelectionSource,
    ).toBe("person");
    expect(
      decodeServerSettingsPatch({
        setModelFavorites: [{ ...favorites[1], favorite: true }],
        defaultModelSelectionSource: null,
      }),
    ).toEqual({
      setModelFavorites: [{ ...favorites[1], favorite: true }],
      defaultModelSelectionSource: null,
    });
    const [model, high, low] = decoded.favorites!;
    expect(isSameModelFavorite(high!, { ...high!, options: [...high!.options!] })).toBe(true);
    expect(isSameModelFavorite(high!, low!)).toBe(false);
    expect(isSameModelFavorite(model!, { ...model!, options: [] })).toBe(true);
  });
});
