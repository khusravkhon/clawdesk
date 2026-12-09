import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Workspace packages are consumed from source in tests, like in `tsx --conditions=source`.
export default defineConfig({
  resolve: {
    alias: {
      "@clawdesk/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
      "@clawdesk/templates": fileURLToPath(new URL("../../packages/templates/src/index.ts", import.meta.url)),
    },
  },
  // The default 5 s is too short for the tests that parse real PDF and Office files or open several databases
  // when the machine is busy (a Docker build next to them): they timed out there and passed alone, every time.
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000 },
});
