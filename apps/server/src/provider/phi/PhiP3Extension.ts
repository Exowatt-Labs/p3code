import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { PHI_P3_EXTENSION_SOURCE } from "./PhiP3ExtensionSource.ts";
import { PHI_RELAY_MCP_CONFIG } from "./PhiRelayProfile.ts";

export const materializePhiP3Extension = Effect.fn("materializePhiP3Extension")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { providerStatusCacheDir } = yield* ServerConfig;
  const directory = path.join(providerStatusCacheDir, "phi-runtime");
  const extensionPath = path.join(directory, "p3-phi-runtime.ts");

  yield* fileSystem.makeDirectory(directory, { recursive: true });
  yield* fileSystem.writeFileString(extensionPath, PHI_P3_EXTENSION_SOURCE);
  return extensionPath;
});

/**
 * Exowatt: Phi MCP client config for Command Center relay sessions. Holds only
 * `${ENV}` references (no secrets), so one file serves every relay session.
 */
export const materializePhiRelayMcpConfig = Effect.fn("materializePhiRelayMcpConfig")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { providerStatusCacheDir } = yield* ServerConfig;
  const directory = path.join(providerStatusCacheDir, "phi-runtime");
  const configPath = path.join(directory, "p3-relay-mcp.json");

  yield* fileSystem.makeDirectory(directory, { recursive: true });
  yield* fileSystem.writeFileString(configPath, PHI_RELAY_MCP_CONFIG);
  return configPath;
});
