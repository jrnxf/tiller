import { defineConfig, devices } from "@playwright/test"
import { availableParallelism, loadavg } from "node:os"

// One worker for each two free processors, from one to four. Each worker has
// its own browser, and the service and its Postgres run on the same machine.
// A GitHub runner for a private repository has two processors, and four
// workers there took the longest tests over their 30 s limit. A processor
// that other work keeps busy is not free: with 12 processors at a load of
// about 130, four workers failed tests in 9 of 10 suites, and one worker in
// 0 of 10. The load is 0 where the system does not report it (Windows).
const free = availableParallelism() - (loadavg()[0] ?? 0)
const workers = Math.min(4, Math.max(1, Math.floor(free / 2)))

// The service starts in the global setup, on a free port, and the setup
// publishes its address in E2E_BASE_URL (see e2e/support/service.ts).
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/support/service.ts",
  // The tests are independent of each other.
  fullyParallel: true,
  workers,
  retries: 0,
  forbidOnly: true,
  timeout: 30_000,
  // A whole run that takes this long hangs: the slowest passing run in 60 days
  // of agent sessions took 786s. With no limit, a run that lost its service
  // kept its browsers and its slot until something outside stopped it.
  globalTimeout: 20 * 60_000,
  // The final text of a run starts about eight seconds after the start.
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
})
