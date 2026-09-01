// @effect-diagnostics nodeBuiltinImport:off - server-owned filesystem boundary for harness configs.
// @effect-diagnostics globalDate:off - Date.now only makes atomic-write temp names unique.
import {
  type ExowattHarnessId,
  type ExowattHarnessMcpAddInput,
  type ExowattHarnessMcpInventory,
  type ExowattHarnessMcpInventoryResult,
  type ExowattHarnessMcpToggleInput,
  ExowattHarnessConfigError,
  type ExowattMcpServer,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { applyEdits, modify, parse as parseJsonc, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

export type HarnessFormat = "json-mcpServers" | "toml-mcp-servers" | "opencode-json";

interface HarnessLocation {
  readonly harness: ExowattHarnessId;
  readonly label: string;
  readonly rootPath: string;
  readonly configPath: string;
  readonly alternateConfigPath?: string;
  readonly format: HarnessFormat;
  readonly supportsToggle: boolean;
}

const HARNESSES: ReadonlyArray<ExowattHarnessId> = [
  "phi",
  "codex",
  "claude",
  "cursor",
  "grok",
  "opencode",
];

const LABELS: Readonly<Record<ExowattHarnessId, string>> = {
  phi: "Phi",
  codex: "Codex",
  claude: "Claude Code",
  cursor: "Cursor Agent",
  grok: "Grok",
  opencode: "OpenCode",
};

const CONFIG_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isHarnessConfigError = Schema.is(ExowattHarnessConfigError);

function error(operation: string, reason: string, path?: string): ExowattHarnessConfigError {
  return new ExowattHarnessConfigError({
    operation,
    reason,
    ...(path ? { path } : {}),
  });
}

export function resolveHarnessLocations(
  home = NodeOs.homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<ExowattHarnessId, HarnessLocation>> {
  const phiRoot = env.PI_CODING_AGENT_DIR || NodePath.join(home, ".pi", "agent");
  const codexRoot = env.CODEX_HOME || NodePath.join(home, ".codex");
  const claudeRoot = env.CLAUDE_CONFIG_DIR || NodePath.join(home, ".claude");
  const claudeConfigPath = env.CLAUDE_CONFIG_DIR
    ? NodePath.join(claudeRoot, ".claude.json")
    : NodePath.join(home, ".claude.json");
  const cursorRoot = NodePath.join(home, ".cursor");
  const grokRoot = env.GROK_HOME || NodePath.join(home, ".grok");
  const openCodeRoot = NodePath.join(
    env.XDG_CONFIG_HOME || NodePath.join(home, ".config"),
    "opencode",
  );
  const openCodeConfigPath = env.OPENCODE_CONFIG || NodePath.join(openCodeRoot, "opencode.json");

  return {
    phi: {
      harness: "phi",
      label: LABELS.phi,
      rootPath: phiRoot,
      configPath: NodePath.join(phiRoot, "mcp.json"),
      format: "json-mcpServers",
      supportsToggle: false,
    },
    codex: {
      harness: "codex",
      label: LABELS.codex,
      rootPath: codexRoot,
      configPath: NodePath.join(codexRoot, "config.toml"),
      format: "toml-mcp-servers",
      supportsToggle: true,
    },
    claude: {
      harness: "claude",
      label: LABELS.claude,
      rootPath: claudeRoot,
      configPath: claudeConfigPath,
      format: "json-mcpServers",
      supportsToggle: false,
    },
    cursor: {
      harness: "cursor",
      label: LABELS.cursor,
      rootPath: cursorRoot,
      configPath: NodePath.join(cursorRoot, "mcp.json"),
      format: "json-mcpServers",
      supportsToggle: false,
    },
    grok: {
      harness: "grok",
      label: LABELS.grok,
      rootPath: grokRoot,
      configPath: NodePath.join(grokRoot, "config.toml"),
      format: "toml-mcp-servers",
      supportsToggle: true,
    },
    opencode: {
      harness: "opencode",
      label: LABELS.opencode,
      rootPath: openCodeRoot,
      configPath: openCodeConfigPath,
      ...(env.OPENCODE_CONFIG
        ? {}
        : { alternateConfigPath: NodePath.join(openCodeRoot, "opencode.jsonc") }),
      format: "opencode-json",
      supportsToggle: true,
    },
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringArray(value: unknown): ReadonlyArray<string> {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function envNames(value: unknown): ReadonlyArray<string> {
  const valueRecord = record(value);
  return valueRecord ? Object.keys(valueRecord).sort() : [];
}

function serverFromRecord(input: {
  readonly name: string;
  readonly sourcePath: string;
  readonly value: Record<string, unknown>;
  readonly openCode?: boolean;
}): ExowattMcpServer {
  const commandValue = input.value.command;
  const commandParts = input.openCode ? stringArray(commandValue) : [];
  const command =
    typeof commandValue === "string" ? commandValue : input.openCode ? commandParts[0] : undefined;
  const args = input.openCode ? commandParts.slice(1) : stringArray(input.value.args);
  const url = typeof input.value.url === "string" ? input.value.url : undefined;
  const status =
    input.value.enabled === false || input.value.disabled === true ? "disabled" : "enabled";
  const environment = input.openCode ? input.value.environment : input.value.env;

  return {
    id: `${input.sourcePath}:${input.name}`,
    name: input.name,
    status,
    sourcePath: input.sourcePath,
    transport: url ? "http" : "stdio",
    ...(command ? { command } : {}),
    ...(url ? { url } : {}),
    args: [...args],
    envNames: [...envNames(environment)],
  };
}

export function parseJsonMcpConfig(
  raw: string,
  sourcePath: string,
): { readonly servers: ReadonlyArray<ExowattMcpServer>; readonly warnings: ReadonlyArray<string> } {
  if (raw.trim() === "") return { servers: [], warnings: [] };
  const errors: ParseError[] = [];
  const parsed = parseJsonc(raw, errors, { allowTrailingComma: true, disallowComments: false });
  const root = record(parsed);
  if (!root || errors.length > 0) {
    return { servers: [], warnings: ["The MCP config is not valid JSON."] };
  }
  const mcpServers = record(root.mcpServers);
  if (!mcpServers) return { servers: [], warnings: [] };
  return {
    servers: Object.entries(mcpServers)
      .flatMap(([name, value]) => {
        const valueRecord = record(value);
        return valueRecord ? [serverFromRecord({ name, sourcePath, value: valueRecord })] : [];
      })
      .sort((left, right) => left.name.localeCompare(right.name)),
    warnings: [],
  };
}

export function parseTomlMcpConfig(
  raw: string,
  sourcePath: string,
): { readonly servers: ReadonlyArray<ExowattMcpServer>; readonly warnings: ReadonlyArray<string> } {
  if (raw.trim() === "") return { servers: [], warnings: [] };
  try {
    const root = record(parseToml(raw));
    const mcpServers = record(root?.mcp_servers);
    if (!mcpServers) return { servers: [], warnings: [] };
    return {
      servers: Object.entries(mcpServers)
        .flatMap(([name, value]) => {
          const valueRecord = record(value);
          return valueRecord ? [serverFromRecord({ name, sourcePath, value: valueRecord })] : [];
        })
        .sort((left, right) => left.name.localeCompare(right.name)),
      warnings: [],
    };
  } catch {
    return { servers: [], warnings: ["The MCP config is not valid TOML."] };
  }
}

export function parseOpenCodeMcpConfig(
  raw: string,
  sourcePath: string,
): { readonly servers: ReadonlyArray<ExowattMcpServer>; readonly warnings: ReadonlyArray<string> } {
  if (raw.trim() === "") return { servers: [], warnings: [] };
  const errors: ParseError[] = [];
  const parsed = parseJsonc(raw, errors, { allowTrailingComma: true, disallowComments: false });
  const root = record(parsed);
  if (!root || errors.length > 0) {
    return { servers: [], warnings: ["The OpenCode config is not valid JSON or JSONC."] };
  }
  const mcpServers = record(root.mcp);
  if (!mcpServers) return { servers: [], warnings: [] };
  return {
    servers: Object.entries(mcpServers)
      .flatMap(([name, value]) => {
        const valueRecord = record(value);
        return valueRecord
          ? [serverFromRecord({ name, sourcePath, value: valueRecord, openCode: true })]
          : [];
      })
      .sort((left, right) => left.name.localeCompare(right.name)),
    warnings: [],
  };
}

function validateAddInput(input: ExowattHarnessMcpAddInput): void {
  if (!CONFIG_NAME_PATTERN.test(input.name)) {
    throw error(
      "add",
      "Server names must begin with a letter and use only letters, numbers, dashes, or underscores.",
    );
  }
  if (input.transport === "stdio" && !input.command?.trim()) {
    throw error("add", "A command is required for a stdio MCP server.");
  }
  if (input.transport === "http" && !input.url?.trim()) {
    throw error("add", "A URL is required for an HTTP MCP server.");
  }
  for (const variable of input.env) {
    if (!ENV_NAME_PATTERN.test(variable.name)) {
      throw error("add", `Invalid environment variable name '${variable.name}'.`);
    }
  }
}

function jsonFormatting(raw: string) {
  return {
    insertSpaces: !raw.includes("\t"),
    tabSize: 2,
    eol: raw.includes("\r\n") ? "\r\n" : "\n",
  };
}

function jsonServer(input: ExowattHarnessMcpAddInput): Record<string, unknown> {
  return input.transport === "http"
    ? { url: input.url }
    : {
        command: input.command,
        args: [...input.args],
        ...(input.env.length > 0
          ? {
              env: Object.fromEntries(input.env.map((variable) => [variable.name, variable.value])),
            }
          : {}),
      };
}

function openCodeServer(input: ExowattHarnessMcpAddInput): Record<string, unknown> {
  return input.transport === "http"
    ? { type: "remote", url: input.url, enabled: true }
    : {
        type: "local",
        command: [input.command, ...input.args],
        enabled: true,
        ...(input.env.length > 0
          ? {
              environment: Object.fromEntries(
                input.env.map((variable) => [variable.name, variable.value]),
              ),
            }
          : {}),
      };
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlServerBlock(input: ExowattHarnessMcpAddInput): string {
  const lines = [`[mcp_servers.${input.name}]`, "enabled = true"];
  if (input.transport === "http") {
    lines.push(`url = ${tomlString(input.url ?? "")}`);
  } else {
    lines.push(`command = ${tomlString(input.command ?? "")}`);
    if (input.args.length > 0) {
      lines.push(`args = [${input.args.map(tomlString).join(", ")}]`);
    }
    if (input.env.length > 0) {
      lines.push(
        `env = { ${input.env
          .map((variable) => `${variable.name} = ${tomlString(variable.value)}`)
          .join(", ")} }`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

export function addMcpServerToContents(
  format: HarnessFormat,
  raw: string,
  input: ExowattHarnessMcpAddInput,
): string {
  validateAddInput(input);
  const base = raw.trim() === "" ? "{}\n" : raw;
  if (format === "toml-mcp-servers") {
    const parsed = parseTomlMcpConfig(raw, "config.toml");
    if (parsed.warnings.length > 0) throw error("add", parsed.warnings[0] ?? "Invalid TOML.");
    if (parsed.servers.some((server) => server.name === input.name)) {
      throw error("add", `An MCP server named '${input.name}' already exists.`);
    }
    return `${raw.trimEnd()}${raw.trim() ? "\n\n" : ""}${tomlServerBlock(input)}`;
  }

  const parsed =
    format === "opencode-json"
      ? parseOpenCodeMcpConfig(base, "opencode.json")
      : parseJsonMcpConfig(base, "mcp.json");
  if (parsed.warnings.length > 0) throw error("add", parsed.warnings[0] ?? "Invalid JSON.");
  if (parsed.servers.some((server) => server.name === input.name)) {
    throw error("add", `An MCP server named '${input.name}' already exists.`);
  }
  const property = format === "opencode-json" ? "mcp" : "mcpServers";
  const value = format === "opencode-json" ? openCodeServer(input) : jsonServer(input);
  return applyEdits(
    base,
    modify(base, [property, input.name], value, {
      formattingOptions: jsonFormatting(base),
    }),
  );
}

export function toggleMcpServerInContents(
  format: HarnessFormat,
  raw: string,
  name: string,
  enabled: boolean,
): string {
  if (!CONFIG_NAME_PATTERN.test(name)) throw error("toggle", "Invalid server name.");
  if (format === "opencode-json") {
    const parsed = parseOpenCodeMcpConfig(raw, "opencode.json");
    if (!parsed.servers.some((server) => server.name === name)) {
      throw error("toggle", `No MCP server named '${name}' exists.`);
    }
    return applyEdits(
      raw,
      modify(raw, ["mcp", name, "enabled"], enabled, {
        formattingOptions: jsonFormatting(raw),
      }),
    );
  }
  if (format !== "toml-mcp-servers") {
    throw error("toggle", "This harness does not expose a stable MCP enable/disable setting.");
  }
  const parsed = parseTomlMcpConfig(raw, "config.toml");
  if (!parsed.servers.some((server) => server.name === name)) {
    throw error("toggle", `No MCP server named '${name}' exists.`);
  }
  const sectionPattern = new RegExp(
    `(^\\[mcp_servers\\.${name}\\][^\\r\\n]*(?:\\r?\\n(?!\\[)[^\\r\\n]*)*)`,
    "m",
  );
  return raw.replace(sectionPattern, (section: string) => {
    const enabledPattern = /^enabled\s*=.*$/m;
    return enabledPattern.test(section)
      ? section.replace(enabledPattern, `enabled = ${String(enabled)}`)
      : section.replace(/\r?\n/, `\nenabled = ${String(enabled)}\n`);
  });
}

async function existingConfigPath(location: HarnessLocation): Promise<string> {
  if (!location.alternateConfigPath) return location.configPath;
  try {
    await NodeFs.access(location.configPath);
    return location.configPath;
  } catch {
    try {
      await NodeFs.access(location.alternateConfigPath);
      return location.alternateConfigPath;
    } catch {
      return location.configPath;
    }
  }
}

async function readOptional(path: string): Promise<string> {
  try {
    return await NodeFs.readFile(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw cause;
  }
}

async function atomicWrite(path: string, contents: string): Promise<void> {
  await NodeFs.mkdir(NodePath.dirname(path), { recursive: true });
  const temporaryPath = `${path}.p3-${process.pid}-${Date.now()}.tmp`;
  await NodeFs.writeFile(temporaryPath, contents.endsWith("\n") ? contents : `${contents}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    const existing = await NodeFs.stat(path);
    await NodeFs.chmod(temporaryPath, existing.mode);
  } catch {
    // A new config intentionally keeps the restrictive mode supplied above.
  }
  await NodeFs.rename(temporaryPath, path);
}

async function inventoryFor(location: HarnessLocation): Promise<ExowattHarnessMcpInventory> {
  const configPath = await existingConfigPath(location);
  const raw = await readOptional(configPath);
  const parsed =
    location.format === "toml-mcp-servers"
      ? parseTomlMcpConfig(raw, configPath)
      : location.format === "opencode-json"
        ? parseOpenCodeMcpConfig(raw, configPath)
        : parseJsonMcpConfig(raw, configPath);
  return {
    harness: location.harness,
    label: location.label,
    rootPath: location.rootPath,
    sourcePaths: [configPath],
    supportsToggle: location.supportsToggle,
    supportsAdd: true,
    servers: [...parsed.servers],
    warnings: [...parsed.warnings],
  };
}

async function list(): Promise<ExowattHarnessMcpInventoryResult> {
  const locations = resolveHarnessLocations();
  return {
    harnesses: await Promise.all(HARNESSES.map((harness) => inventoryFor(locations[harness]))),
  };
}

export const listHarnessMcpConfigs = Effect.fn("listHarnessMcpConfigs")(() =>
  Effect.tryPromise({
    try: list,
    catch: (cause) => error("list", cause instanceof Error ? cause.message : String(cause)),
  }),
);

export const addHarnessMcpServer = Effect.fn("addHarnessMcpServer")(
  (input: ExowattHarnessMcpAddInput) =>
    Effect.tryPromise({
      try: async () => {
        const location = resolveHarnessLocations()[input.harness];
        const configPath = await existingConfigPath(location);
        const raw = await readOptional(configPath);
        const next = addMcpServerToContents(location.format, raw, input);
        await atomicWrite(configPath, next);
        return list();
      },
      catch: (cause) =>
        isHarnessConfigError(cause)
          ? cause
          : error("add", cause instanceof Error ? cause.message : String(cause)),
    }),
);

export const toggleHarnessMcpServer = Effect.fn("toggleHarnessMcpServer")(
  (input: ExowattHarnessMcpToggleInput) =>
    Effect.tryPromise({
      try: async () => {
        const location = resolveHarnessLocations()[input.harness];
        const configPath = await existingConfigPath(location);
        const raw = await readOptional(configPath);
        const next = toggleMcpServerInContents(location.format, raw, input.name, input.enabled);
        await atomicWrite(configPath, next);
        return list();
      },
      catch: (cause) =>
        isHarnessConfigError(cause)
          ? cause
          : error("toggle", cause instanceof Error ? cause.message : String(cause)),
    }),
);
