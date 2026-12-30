import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["apps/api/test/**/*.test.ts", "apps/terminal/test/**/*.test.ts", "packages/*/test/**/*.test.ts"], testTimeout: 20_000, hookTimeout: 180_000 },
});
