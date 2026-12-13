import {
  type ManagedPhiModelPicker,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { phiFeaturedFavorites, phiSimpleTriggerLabel, phiTierRows } from "./phiSimplePicker";

const picker = {
  efforts: ["low", "medium", "high", "max"],
  models: [
    { slug: "exowatt/opus", label: "Opus", vendor: "anthropic", efforts: { high: "high" } },
    { slug: "exowatt/kimi", label: "Kimi", vendor: null, efforts: null },
  ],
};

const levels = { low: "low", medium: "medium", high: "high", max: "max" };
const model = (slug: string, label: string) => ({
  slug: `exowatt/${slug}`,
  label,
  vendor: "anthropic",
  efforts: levels,
});
const tiered: ManagedPhiModelPicker = {
  efforts: ["high", "max", "low"],
  models: [
    model("opus", "Opus"),
    model("sol", "Sol"),
    model("fable", "Fable"),
    model("haiku", "Haiku"),
  ],
  tiers: [
    { effort: "high", models: ["exowatt/opus", "exowatt/sol"] },
    { effort: "max", models: ["exowatt/fable", "exowatt/opus"] },
    { effort: "low", models: ["exowatt/haiku"] },
  ],
};

describe("simple Phi picker", () => {
  it("names the trigger by label and the level it runs at, and by label alone without one", () => {
    const label = (model: string, level: string | null, from: ManagedPhiModelPicker = picker) =>
      phiSimpleTriggerLabel(from, model, level)?.label ?? null;
    expect(label("exowatt/opus", "high")).toBe("Opus · High");
    expect(label("exowatt/opus", null)).toBe("Opus");
    // A level the effort column picked off the tiers still shows.
    expect(label("exowatt/opus", "xhigh")).toBe("Opus · Extra High");
    expect(label("exowatt/opus", "low")).toBe("Opus · Low");
    expect(label("exowatt/opus", "medium", tiered)).toBe("Opus · Medium");
    expect(label("exowatt/kimi", null)).toBe("Kimi");
    expect(label("exowatt/sonnet", "high")).toBeNull();
  });

  it("lists the organization's tiers in order, each with only its own models", () => {
    const rows = (
      from: ManagedPhiModelPicker,
      query = "",
      offered = from.models.map((entry) => entry.slug),
    ) =>
      phiTierRows({
        picker: from,
        instanceId: ProviderInstanceId.make("phi"),
        offered: new Set(offered),
        query,
      }).map((row) => [row.heading, row.tier, row.model.label]);
    expect(rows(tiered)).toEqual([
      ["High", "high", "Opus"],
      [null, "high", "Sol"],
      ["Max", "max", "Fable"],
      [null, "max", "Opus"],
      ["Low", "low", "Haiku"],
    ]);
    // A search keeps the models that match under their tiers; a tier left without one goes.
    expect(rows(tiered, " OP")).toEqual([
      ["High", "high", "Opus"],
      ["Max", "max", "Opus"],
    ]);
    // Only models Phi offers.
    expect(rows(tiered, "", ["exowatt/sol", "exowatt/haiku"])).toEqual([
      ["High", "high", "Sol"],
      ["Low", "low", "Haiku"],
    ]);
    // A server older than tiers: every model under each effort.
    const { tiers: _tiers, ...untiered } = tiered;
    expect(
      rows({ ...untiered, efforts: ["low", "high"] }, "", ["exowatt/opus", "exowatt/sol"]),
    ).toEqual([
      ["Low", "low", "Opus"],
      [null, "low", "Sol"],
      ["High", "high", "Opus"],
      [null, "high", "Sol"],
    ]);
  });
});

describe("phiFeaturedFavorites", () => {
  it("features the organization's models on every Phi instance, and nothing without them", () => {
    const entries = [
      { instanceId: ProviderInstanceId.make("phi"), driverKind: ProviderDriverKind.make("phi") },
      { instanceId: ProviderInstanceId.make("work"), driverKind: ProviderDriverKind.make("phi") },
      {
        instanceId: ProviderInstanceId.make("codex"),
        driverKind: ProviderDriverKind.make("codex"),
      },
    ];
    const policy = {
      organization: "Exowatt",
      lockedSettings: [],
      limits: { providers: { phiFeaturedModels: ["exowatt/gemini", "exowatt-1m/fable"] as const } },
    };
    expect(phiFeaturedFavorites(policy, entries)).toEqual([
      { provider: "phi", model: "exowatt/gemini" },
      { provider: "phi", model: "exowatt-1m/fable" },
      { provider: "work", model: "exowatt/gemini" },
      { provider: "work", model: "exowatt-1m/fable" },
    ]);
    expect(
      phiFeaturedFavorites(policy, entries, [
        { provider: ProviderInstanceId.make("phi"), model: "exowatt/gemini" },
      ]),
    ).toEqual([
      { provider: "phi", model: "exowatt-1m/fable" },
      { provider: "work", model: "exowatt/gemini" },
      { provider: "work", model: "exowatt-1m/fable" },
    ]);
    expect(phiFeaturedFavorites(undefined, entries)).toEqual([]);
  });
});
