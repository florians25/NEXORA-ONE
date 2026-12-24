import { defineConfig, devices } from "@playwright/test";

/** Erwartet eine laufende API mit gebauter Oberfläche und frischen Demodaten (siehe README). */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 7_000 },
  workers: 4,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: { ...devices["Desktop Chrome"], baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000", locale: "de-DE", contextOptions: { reducedMotion: "reduce" }, trace: "retain-on-failure" },
});
