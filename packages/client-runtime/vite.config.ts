import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    environment: "node",
    // exowatt: the DPoP tests generate real keys, which outlasts the 5 s default on the loaded
    // Roadrunner PR VM (same ceiling as apps/desktop and apps/web).
    testTimeout: 15_000,
    include: ["src/**/*.test.ts"],
    setupFiles: [
      "../shared/src/testing/longTempDir.ts",
      "../shared/src/testing/providerEnv.ts",
      "../shared/src/testing/gitEnv.ts",
    ],
  },
});
