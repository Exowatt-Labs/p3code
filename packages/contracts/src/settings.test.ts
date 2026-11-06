import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { type CommandId, ProjectId } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClientSettingsPatch,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  idleCompactionPatch,
  requiredScopesForProjectMutation,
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
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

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
  it("no longer honours a persisted legacy sidebar opt-in (P3 ships the default sidebar only)", () => {
    expect(decodeClientSettings({ legacySidebarEnabled: true }).legacySidebarEnabled).toBe(false);
  });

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
  it("decodes the redesign, math and browser search keys in client settings and patches", () => {
    const defaults = decodeClientSettings({});
    expect(defaults.redesignEnabled).toBe(true);
    expect(defaults.mathRenderingEnabled).toBe(false);
    expect(defaults.browserSearchEngine).toBe("duckduckgo");
    const patch = {
      redesignEnabled: false,
      mathRenderingEnabled: true,
      browserSearchEngine: "custom",
      browserCustomSearchUrl: "https://search.example/?q=%s",
    };
    expect(decodeClientSettingsPatch(patch)).toEqual(patch);
  });
});

describe("ClientSettings context window meter", () => {
  it("is shown by default and ignores the retired upstream switch on disk", () => {
    expect(decodeClientSettings({})["exowatt.contextWindowMeterHidden"]).toBe(false);
    // Upstream persisted its off-default for everyone; that value must not hide the ring.
    const legacyOff = decodeClientSettings({ contextWindowMeterEnabled: false });
    expect(legacyOff["exowatt.contextWindowMeterHidden"]).toBe(false);
    expect(legacyOff.contextWindowMeterEnabled).toBe(true);
    expect(
      decodeClientSettings({ "exowatt.contextWindowMeterHidden": true })[
        "exowatt.contextWindowMeterHidden"
      ],
    ).toBe(true);
    expect(
      decodeClientSettingsPatch({ "exowatt.contextWindowMeterHidden": true })[
        "exowatt.contextWindowMeterHidden"
      ],
    ).toBe(true);
  });
});

describe("ClientSettings Exowatt customization", () => {
  it("defaults to the P3 visual profile", () => {
    const settings = decodeClientSettings({});

    expect(settings["exowatt.accent"]).toBe("sunrise");
    expect(settings["exowatt.newThreadSunrise"]).toBe(true);
    expect(settings["exowatt.statusLightBlink"]).toBe("standard");
    expect(settings["exowatt.sidebarDensity"]).toBe("compact");
    expect(settings["exowatt.sidebarSort"]).toBe("activity");
    expect(settings["exowatt.sidebarSortReversed"]).toBe(false);
    expect(settings["exowatt.sidebarGroupByProject"]).toBe(false);
    expect(settings["exowatt.workspaceStateCallouts"]).toBe(true);
    expect(settings["exowatt.sidebarNestDispatched"]).toBe(false);
    expect(settings["exowatt.sidebarProjectSort"]).toBe("activity");
    expect(settings["exowatt.voiceTranscriptionEngine"]).toBe("cloud");
    // Clients without Phonon-2 resolve this to Moonshine (resolveLocalVoiceModel).
    expect(settings["exowatt.localVoiceModel"]).toBe("phonon-2");
    expect(settings["exowatt.voiceLivePreview"]).toBe(true);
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

  it("decodes the dictation engine and local model choice", () => {
    const patch = decodeClientSettingsPatch({
      "exowatt.voiceTranscriptionEngine": "local",
      "exowatt.localVoiceModel": "whisper-large-v3-turbo",
    });

    expect(patch).toEqual({
      "exowatt.voiceTranscriptionEngine": "local",
      "exowatt.localVoiceModel": "whisper-large-v3-turbo",
    });
    expect(() =>
      decodeClientSettingsPatch({ "exowatt.voiceTranscriptionEngine": "on-device" }),
    ).toThrow();
    expect(() => decodeClientSettingsPatch({ "exowatt.localVoiceModel": "tiny" })).toThrow();
  });

  it("decodes the dictation live-preview toggle, defaulting on", () => {
    expect(decodeClientSettings({})["exowatt.voiceLivePreview"]).toBe(true);
    expect(
      decodeClientSettingsPatch({ "exowatt.voiceLivePreview": false })["exowatt.voiceLivePreview"],
    ).toBe(false);
    expect(() => decodeClientSettingsPatch({ "exowatt.voiceLivePreview": "yes" })).toThrow();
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
    expect(migrated.legacySidebarEnabled).toBe(false);
    expect(migrated["exowatt.sidebarGroupByProject"]).toBe(true);

    // An explicit grouping choice for the default sidebar wins over the
    // legacy-derived default, so re-reading an unflushed file stays idempotent.
    const alreadyChosen = decodeClientSettings({
      legacySidebarEnabled: true,
      "exowatt.sidebarGroupByProject": false,
    });
    expect(alreadyChosen.legacySidebarEnabled).toBe(false);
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
});
