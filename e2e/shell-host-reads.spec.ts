import { expect, test } from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

// Value 70: the shell sends nothing to a hub until the sign-in spec lands
// (desktop shell spec 5.4). A loader, a query or a preload of each screen
// can each make a read, so no unit test sees them all at once.
//
// The bug: "a host screen in the shell sends a request to the host"
// (desktop shell issue 09, test 3).
test("a settings section in the shell reads no host path", async ({ page }) => {
  test.setTimeout(60_000)
  // The preload of the shell puts `tillerShell` on the window before the
  // app script runs. This stub answers each call with nothing.
  await page.addInitScript(() => {
    const answers: Record<string, unknown> = {
      version: "0.0.0",
      getUpdate: { state: "none" },
      getRunnerUpdate: { state: "none" },
      remoteMachines: [],
    }
    const shell = new Proxy(
      {},
      {
        get: (_, name) => {
          if (typeof name !== "string") return undefined
          if (name.startsWith("on")) return () => () => undefined
          return () => Promise.resolve(answers[name])
        },
      },
    )
    Object.defineProperty(window, "tillerShell", { value: shell })
  })
  // The shell loads the app from inside itself, with no Link header, so the
  // browser preloads no host read either.
  await page.route(
    (url) => !url.pathname.startsWith("/api/"),
    async (route) => {
      if (route.request().resourceType() !== "document") {
        await route.fallback()
        return
      }
      const response = await route.fetch()
      const headers = { ...response.headers() }
      delete headers["link"]
      await route.fulfill({ response, headers })
    },
  )
  const reads: string[] = []
  page.on("request", (sent) => {
    const url = new URL(sent.url())
    if (url.pathname.startsWith("/api/")) {
      reads.push(`${sent.method()} ${url.pathname}`)
    }
  })

  const paths = [
    "/agents",
    "/?settings=machines",
    "/?settings=usage",
    "/?settings=repositories",
    "/?settings=general",
  ]
  const byPath: Record<string, string[]> = {}
  for (const path of paths) {
    reads.length = 0
    await page.goto(path)
    // The screen shows, with no skeleton. Settings open in a dialog over the
    // page (settings dialog spec 5.1).
    const screen = path.includes("settings=")
      ? page.getByRole("dialog")
      : page.getByRole("main")
    await expect(screen.getByRole("heading").first()).toBeVisible()
    await expect(page.locator("[aria-busy]")).toHaveCount(0)
    if (reads.length > 0) byPath[path] = [...new Set(reads)]
  }
  expect(byPath).toEqual({})
})
