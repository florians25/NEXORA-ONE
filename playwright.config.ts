import { defineConfig, devices } from "@playwright/test";

/** Erwartet eine laufende API mit gebauter Oberfläche und frischen Demodaten (siehe README). */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  // Die Rechner von GitHub sind langsamer und teilen sich Datenbank, Server und Browser
  expect: { timeout: process.env.CI ? 15_000 : 7_000 },
  workers: process.env.CI ? 3 : 4,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: { ...devices["Desktop Chrome"], baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000", actionTimeout: 20_000, locale: "de-DE", timezoneId: "Europe/Berlin", contextOptions: { reducedMotion: "reduce" }, trace: "retain-on-failure" },
});
