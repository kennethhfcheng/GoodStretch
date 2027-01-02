import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  // Each entry runs a full set of browser scenarios, including offline playback.
  timeout: 300_000
});
