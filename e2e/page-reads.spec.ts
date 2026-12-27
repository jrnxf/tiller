import { expect, test, type Page } from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

// The old links of the routes that desktop shell spec 5.15 moved, and the
// route where each one lands. The screens that moved into the settings
// dialog land on the new thread page, under the dialog.
const moved: Record<string, string> = {
  "/machine": "/",
  "/repositories/acme/web/settings": "/",
}

/** The routes of the agents in code. No page reads one. */
const ENGINE =
  /^\/api\/(agents|approvals|credentials|handoffs|runs|schedule|threads)\b/

// The bug: a loader or a screen gets a new API read, and the list of
// platform/http/page-reads.ts does not. The page then waits for that read
// after the script on a slow network, and shows its skeleton again. A URL
// that differs in one character also lands here: the browser fetches it a
// second time.
test("a cold load of each page reads only what its Link header names", async ({
  browser,
}) => {
  test.setTimeout(60_000)
  const paths = [
    "/",
    "/threads/new",
    // An old link to the form of the agents in code.
    "/?agent=echo",
    // No thread has this id. The page makes the same reads for a thread.
    "/threads/00000000-0000-4000-8000-000000000000",
    // The page of the removed screens (web/src/lib/removed-path.ts).
    "/agents",
    "/runs/00000000-0000-4000-8000-000000000000",
    "/approve/00000000-0000-4000-8000-000000000000",
    "/automations",
    "/automations/new",
    // No automation has this id, and the page makes the same reads for it.
    "/automations/00000000-0000-4000-8000-000000000000",
    "/usage",
    "/machines",
    "/repositories",
    "/settings",
    "/?settings=general",
    "/?settings=devices",
    "/?settings=machines",
    "/?settings=machines/host",
    "/?settings=repositories",
    "/?settings=repositories/acme/web",
    "/?settings=usage",
    "/?settings=automations",
    "/automations?settings=notifications",
    ...Object.keys(moved),
  ]
  const unnamed: Record<string, string[]> = {}
  const engine: string[] = []
  const landed: Record<string, string> = {}
  for (const path of paths) {
    // A new context has an empty cache, as a first load has.
    const context = await browser.newContext({ storageState: sharedState() })
    const page = await context.newPage()
    const { reads, named } = await coldLoad(page, path)
    const extra = [...new Set(reads)].filter((url) => !named.includes(url))
    if (extra.length > 0) unnamed[path] = extra
    engine.push(...[...reads, ...named].filter((url) => ENGINE.test(url)))
    if (path in moved) landed[path] = new URL(page.url()).pathname
    await context.close()
  }
  // Each page with a read that its header does not name.
  expect(unnamed).toEqual({})
  // Bug: a page still asks for the agents in code, and an error line shows
  // once the service stops them.
  expect(engine).toEqual([])
  // Bug: an old link to a moved route breaks (desktop shell spec 5.15).
  expect(landed).toEqual(moved)
})

// An API read: the host API, or a path of the hub such as the devices.
// The event streams stay open and are no data of the first paint. The list
// of the hub and one thread of it are no reads here: they need
// `Protocol-Version`, which a preload cannot send. What a new thread on a Mac
// can take is none too: the page picks the Mac (platform/http/page-reads.ts).
function isRead(url: URL, method: string): boolean {
  return (
    method === "GET" &&
    (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")) &&
    !url.pathname.endsWith("/events") &&
    !/^\/v1\/threads(\/[^/]+)?$/.test(url.pathname) &&
    !url.pathname.endsWith("/new-thread")
  )
}

// The API reads of one load, until the page shows no skeleton and no read is
// open.
async function coldLoad(
  page: Page,
  path: string,
): Promise<{ reads: string[]; named: string[] }> {
  const reads: string[] = []
  let open = 0
  page.on("request", (sent) => {
    const url = new URL(sent.url())
    if (!isRead(url, sent.method())) return
    reads.push(`${url.pathname}${url.search}`)
    open += 1
  })
  const close = (sent: { url(): string; method(): string }) => {
    if (isRead(new URL(sent.url()), sent.method())) open -= 1
  }
  page.on("requestfinished", close)
  page.on("requestfailed", close)

  const response = await page.goto(path)
  const link = response?.headers()["link"] ?? ""
  const named = [...link.matchAll(/<([^>]+)>/g)].map((match) => match[1] ?? "")
  await expect
    .poll(
      async () =>
        open === 0 &&
        (await page.locator("#root > *").count()) > 0 &&
        (await page.locator("[aria-busy]").count()) === 0,
    )
    .toBe(true)
  return { reads, named }
}
