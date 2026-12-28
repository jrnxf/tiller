import { defineConfig } from "@playwright/test"

// The hidden Electron check (bun run test:desktop). It drives the built
// shell through Playwright's `_electron`, so it needs `bun run build` and
// desktop/build.ts first: the command runs both. The window never shows.
export default defineConfig({
  testDir: "./e2e",
  // Three apps at a time. Each test starts its own Electron with its own
  // data folder and fake runner, so the tests share no state. Most
  // of a test's time is a wait on the app, not CPU: measured on 2026-12-25,
  // the 68 tests took 5.4m on one worker on a 4 vCPU CI runner, and 2.3m on
  // three workers on a busy 12-core Linux machine.
  workers: 3,
  retries: 0,
  forbidOnly: true,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  outputDir: "../test-results/desktop",
})
