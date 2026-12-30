import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/integrationTestHarness.ts"],
    testTimeout: 30_000,
  },
});
