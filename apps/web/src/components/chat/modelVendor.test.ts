import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isModelVendor, modelPickerRowVendor, modelVendor } from "./modelVendor";

describe("modelVendor", () => {
  it.each([
    ["anthropic/claude-sonnet-4-5", "anthropic"],
    ["amazon-bedrock/us.anthropic.claude-opus-4-1-20250805-v1:0", "anthropic"],
    ["openai/gpt-5-codex", "openai"],
    ["openai/gpt4o", "openai"],
    ["openai/gpt4.1-mini", "openai"],
    ["openai/o4-mini", "openai"],
    ["google/gemini-2.5-pro", "google"],
    ["openrouter/deepseek/deepseek-chat-v3.1", "deepseek"],
    ["moonshotai/kimi-k2", "moonshot"],
    ["openrouter/qwen/qwen3-coder", "qwen"],
    ["zai/glm-4.6", "zai"],
  ])("reads %s as %s", (slug, vendor) => {
    expect(modelVendor({ slug })).toBe(vendor);
  });

  it("reads the name when the id names no vendor", () => {
    expect(modelVendor({ slug: "acme/large", name: "GPT-5 Large" })).toBe("openai");
    expect(modelVendor({ slug: "acme/fast", name: "Fast — Claude Haiku 4.5" })).toBe("anthropic");
    expect(modelVendor({ slug: "acme/k2", name: "Kimi K2" })).toBe("moonshot");
  });

  it("takes the family named first", () => {
    expect(modelVendor({ slug: "acme/deepseek-r1-distill-qwen-32b" })).toBe("deepseek");
    expect(modelVendor({ slug: "acme/coder", name: "Qwen3 Coder (DeepSeek data)" })).toBe("qwen");
  });

  it("keeps the provider's logo when nothing names a vendor", () => {
    expect(modelVendor({ slug: "acme/large", name: "Acme Large" })).toBeNull();
    expect(modelVendor({ slug: "default", name: "Default" })).toBeNull();
  });

  it("matches whole family names only", () => {
    expect(modelVendor({ slug: "acme/claudette", name: "Claudette" })).toBeNull();
    expect(modelVendor({ slug: "acme/llama-3-8b-gptq", name: "Llama 3 8B GPTQ" })).toBeNull();
    expect(modelVendor({ slug: "acme/o3x", name: "O3X" })).toBeNull();
    expect(modelVendor({ slug: "acme/gpt4all-j", name: "GPT4All-J" })).toBeNull();
  });
});

describe("modelPickerRowVendor", () => {
  const model = { slug: "acme/pro", name: "Gemini 2.5 Pro" };

  it("draws vendors for providers that serve many", () => {
    expect(modelPickerRowVendor(ProviderDriverKind.make("phi"), model)).toBe("google");
    expect(modelPickerRowVendor(ProviderDriverKind.make("pi"), model)).toBe("google");
  });

  it("keeps the logo of single-vendor providers", () => {
    expect(
      modelPickerRowVendor(ProviderDriverKind.make("claudeAgent"), { slug: "claude-opus-4-5" }),
    ).toBeNull();
    expect(modelPickerRowVendor(ProviderDriverKind.make("codex"), { slug: "gpt-5" })).toBeNull();
  });
});

describe("isModelVendor", () => {
  it("accepts only the vendors P3 draws", () => {
    expect(isModelVendor("google")).toBe(true);
    expect(isModelVendor("amazon")).toBe(false);
    expect(isModelVendor(null)).toBe(false);
  });
});
