// The global setup of the browser tests. It serves web/dist from a runner at
// its door, for each test that needs only a page of the app and its headers.
// A test that starts a thread has a runner of its own (./door.ts). Playwright
// calls the returned function at the end of the run, also after a failed test.
import { ensureBuild } from "./build"
import { startDoorRunner } from "./door"

export default async function globalSetup(): Promise<() => Promise<void>> {
  await ensureBuild()
  const runner = await startDoorRunner({ start: [], resume: [] })
  process.env.E2E_BASE_URL = runner.url
  return () => runner.stop()
}
