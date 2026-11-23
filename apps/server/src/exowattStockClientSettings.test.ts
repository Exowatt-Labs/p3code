import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  P3_ONLY_DEFAULT_ENABLED_INSTANCES,
  patchFromStockClient,
  readsP3SettingsValues,
  settingsForStockClient,
} from "./exowattStockClientSettings.ts";
import { upstreamDecodeIssue } from "./exowattUpstreamClientContract.testkit.ts";
import { redactServerSettingsForClient } from "./serverSettings.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const projectId = ProjectId.make("project-a");
const phi = ProviderInstanceId.make("phi");

// Upstream's `isUnconfiguredDefaultInstanceEnabled`: only these two are on while unconfigured.
const UPSTREAM_DEFAULT_ENABLED = new Set(["codex", "claudeAgent"]);
const upstreamInstanceEnabled = (settings: ServerSettings, instanceId: ProviderInstanceId) => {
  const instance = settings.providerInstances[instanceId];
  return instance === undefined
    ? UPSTREAM_DEFAULT_ENABLED.has(instanceId)
    : resolveProjectProviderInstanceEnabled(settings, null, instanceId);
};

const settingsUpdated = (settings: ServerSettings) => ({
  version: 1 as const,
  type: "settingsUpdated" as const,
  payload: { settings },
});

// A fresh P3 profile: token streaming, Phi enabled without an entry, plus a token project.
const p3Defaults = decodeSettings({
  projectSettingsOverrides: { [projectId]: { responseStreamingMode: "token" } },
});

describe("settings for stock T3 clients", () => {
  it("reads the capability from clientCapabilities", () => {
    assert.isTrue(readsP3SettingsValues(["settingsSecretReferences", "p3SettingsValues"]));
    assert.isFalse(readsP3SettingsValues(["settingsSecretReferences"]));
    assert.isFalse(readsP3SettingsValues([]));
  });

  it("P3 clients keep P3's values", () => {
    const forP3 = redactServerSettingsForClient(p3Defaults, {
      secretReferences: true,
      p3SettingsValues: true,
    });
    assert.equal(p3Defaults.responseStreamingMode, "token");
    assert.equal(forP3.responseStreamingMode, "token");
    assert.isUndefined(forP3.providerInstances[phi]);
    assert.equal(forP3.projectSettingsOverrides[projectId]?.responseStreamingMode, "token");
  });

  it("stock clients get paragraph streaming and an explicit enabled Phi", () => {
    const forStock = redactServerSettingsForClient(p3Defaults, { secretReferences: false });
    assert.equal(forStock.responseStreamingMode, "paragraph");
    assert.equal(forStock.projectSettingsOverrides[projectId]?.responseStreamingMode, "paragraph");
    assert.deepEqual(forStock.providerInstances[phi], {
      driver: ProviderDriverKind.make("phi"),
      enabled: true,
    });
    // Phi reads as enabled under upstream's rule, as it is on the P3 server.
    assert.isTrue(upstreamInstanceEnabled(forStock, phi));
    assert.isFalse(upstreamInstanceEnabled(p3Defaults, phi));
  });

  it("leaves upstream values and configured instances alone", () => {
    const configured = decodeSettings({
      responseStreamingMode: "turn",
      providerInstances: { phi: { driver: "phi", enabled: false, config: { binaryPath: "x" } } },
    });
    const forStock = settingsForStockClient(configured);
    assert.equal(forStock.responseStreamingMode, "turn");
    assert.deepEqual(forStock.providerInstances, configured.providerInstances);
  });

  it("an echoed stock view keeps stored P3 values; real changes go through", () => {
    const shown = settingsForStockClient(p3Defaults);
    const echoed = patchFromStockClient(p3Defaults, {
      projectSettingsOverrides: {
        [projectId]: { ...shown.projectSettingsOverrides[projectId], defaultAutoPull: true },
      },
      providerInstances: shown.providerInstances,
    });
    assert.equal(echoed.projectSettingsOverrides?.[projectId]?.responseStreamingMode, "token");
    assert.isTrue(echoed.projectSettingsOverrides?.[projectId]?.defaultAutoPull);
    assert.deepEqual(echoed.providerInstances, {});

    // Explicit picks of the streaming control, globally and for the project, are honoured.
    assert.equal(
      patchFromStockClient(p3Defaults, { responseStreamingMode: "paragraph" })
        .responseStreamingMode,
      "paragraph",
    );
    assert.equal(
      patchFromStockClient(p3Defaults, {
        projectSettingsOverrides: { [projectId]: { responseStreamingMode: "paragraph" } },
      }).projectSettingsOverrides?.[projectId]?.responseStreamingMode,
      "paragraph",
    );
    const changed = patchFromStockClient(p3Defaults, {
      responseStreamingMode: "turn",
      providerInstances: { [phi]: { driver: ProviderDriverKind.make("phi"), enabled: false } },
    });
    assert.equal(changed.responseStreamingMode, "turn");
    assert.isFalse(changed.providerInstances?.[phi]?.enabled);
  });

  it("every P3-only default instance is one P3 enables while unconfigured", () => {
    for (const { instanceId } of P3_ONLY_DEFAULT_ENABLED_INSTANCES) {
      assert.isFalse(UPSTREAM_DEFAULT_ENABLED.has(instanceId));
      assert.isTrue(resolveProjectProviderInstanceEnabled(p3Defaults, null, instanceId));
    }
  });
});

// Guard: what a stock client is sent must decode with upstream's contract. When this fails, P3
// added a value upstream rejects; shape it in `settingsForStockClient` (or gate the new event),
// never by loosening the fixture.
describe("upstream contract guard", () => {
  it("the fixture is strict enough to catch P3-only values", () => {
    const issue = upstreamDecodeIssue(
      settingsUpdated(
        redactServerSettingsForClient(p3Defaults, {
          secretReferences: true,
          p3SettingsValues: true,
        }),
      ),
    );
    assert.isNotNull(issue);
    assert.include(issue ?? "", "responseStreamingMode");
  });

  it("settings sent to a stock client decode with upstream's contract", () => {
    assert.isNull(
      upstreamDecodeIssue(
        settingsUpdated(redactServerSettingsForClient(p3Defaults, { secretReferences: false })),
      ),
    );
  });
});
