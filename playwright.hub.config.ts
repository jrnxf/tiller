import { defineConfig } from "@playwright/test"

import base, { hubTests } from "./playwright.config"

// The browser tests of the flows that only the hub has. They start the fake
// service, which starts a throwaway Postgres cluster. They leave with the hub
// (docs/specs/no-server/issues/20-the-hub-goes.md), and this file with them.
export default defineConfig({
  ...base,
  globalSetup: "./e2e/support/service.ts",
  testMatch: hubTests,
  testIgnore: [],
  outputDir: "test-results/hub",
})
