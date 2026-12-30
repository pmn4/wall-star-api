import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    // CI runs the full integration suite locally; serial files avoid migration DB and script timeouts under load.
    fileParallelism: process.env.CI !== "true",
  },
});
