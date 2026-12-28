// The global setup of the browser tests that need the hub
// (playwright.hub.config.ts). It serves web/dist from the fake service on a
// free port. The service uses a throwaway Postgres cluster. Playwright calls
// the returned function at the end of the run, also after a failed test.
import { startFakeService } from "../../scripts/fake-service"
import { ensureBuild } from "./build"

export default async function globalSetup(): Promise<() => Promise<void>> {
  await ensureBuild()
  const service = await startFakeService()
  process.env.E2E_BASE_URL = service.url
  process.env.E2E_SESSION = service.session
  process.env.E2E_DATABASE_URL = service.databaseUrl
  return () => service.stop()
}
