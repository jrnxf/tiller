import { expect, test, type Page } from "@playwright/test"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "vite"

import { openDoorPage } from "../runner/server/door-page"
import { makeCertificate } from "./support/door"

const root = join(import.meta.dirname, "..")
const oldBuild = join(root, "web/dist")

let folder = ""
let newBuild = ""

// The next build of the app: one more line in its first script. So each script
// that imports it gets a new name too, as after a real change.
test.beforeAll(async () => {
  // A full build of the app takes more than 30s on a loaded machine.
  test.setTimeout(120_000)
  folder = await mkdtemp(join(tmpdir(), "page-files-"))
  newBuild = join(folder, "dist")
  await build({
    configFile: join(root, "web/vite.config.ts"),
    plugins: [
      {
        name: "next-build",
        transform: (code, id) =>
          id.endsWith("/web/src/main.tsx")
            ? `${code}\ndocument.documentElement.dataset.next = "yes"`
            : null,
      },
    ],
    build: { outDir: newBuild },
    logLevel: "error",
  })
})

// As in door.spec.ts: the worker needs the second option.
test.use({
  ignoreHTTPSErrors: true,
  launchOptions: { args: ["--ignore-certificate-errors"] },
})

test.afterAll(async () => {
  if (folder !== "") await rm(folder, { recursive: true, force: true })
})

/**
 * The page of a runner at one address. `serve` gives it a build, as an update
 * does. With `closed`, the front answers 502 for a door that is not there. With
 * `asleep`, no answer comes, as from a machine that sleeps. It speaks HTTP/2, as
 * a real front must: over HTTP/1.1 the requests that wait take each of the six
 * connections of the browser.
 */
async function startDoor() {
  let page: ReturnType<typeof openDoorPage> | null = null
  let away: "closed" | "asleep" = "closed"
  /** Ends each request that a sleeping machine still holds. */
  const held: (() => void)[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: await makeCertificate(folder),
    http2: true,
    idleTimeout: 0,
    async fetch(request) {
      if (page === null) {
        return away === "closed"
          ? new Response("", { status: 502 })
          : new Promise<Response>((resolve) => {
              held.push(() => resolve(new Response("", { status: 502 })))
            })
      }
      const answer = await page(request, new URL(request.url))
      // The browser can drop a file from its own cache at any time. Here it
      // keeps none, so only the service worker can have a file of an old build.
      answer?.headers.set("cache-control", "no-store")
      return (
        answer ??
        Response.json(
          { code: "signin_required", message: "Pair this device." },
          { status: 401 },
        )
      )
    },
  })
  return {
    url: `https://localhost:${server.port}`,
    serve(build: string) {
      page = openDoorPage(() => [], build)
    },
    leave(how: typeof away) {
      page = null
      away = how
    },
    endHeld() {
      for (const end of held.splice(0)) end()
    },
    stop: () => server.stop(true),
  }
}

const idOf = (html: string) =>
  /name="tiller-build" content="(\w+)"/.exec(html)?.[1]

const buildId = async (dist: string) =>
  idOf(await readFile(join(dist, "index.html"), "utf8"))

/** Waits until the service worker of a build serves the page, with its files. */
async function saved(page: Page, dist: string) {
  const id = await buildId(dist)
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { active, installing, waiting } =
          await navigator.serviceWorker.ready
        const names = await caches.keys()
        // The files are here before the new worker takes over. Until then the
        // active worker is the old one.
        const next = installing ?? waiting
        return [next?.state, active?.state, names.at(-1)]
      }),
    )
    .toEqual([undefined, "activated", `tiller-page-${id}`])
}

/** Loads the page again. Gives its build and the scripts and styles it ran. */
async function reload(page: Page) {
  const response = await page.reload()
  await expect(page.locator('[data-slot="boot-frame"]')).toHaveCount(0)
  return {
    build: idOf((await response?.text()) ?? ""),
    files: await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((entry) => new URL(entry.name).pathname)
        .filter((path) => path.startsWith("/assets/")),
    ),
  }
}

// Value 80: the installed app has no other way to open, and only a browser
// runs the life of a service worker.
//
// The bugs: "the app does not open on the train". "After an update my phone
// shows a blank page", because the page of one build asks for the scripts of
// another. A tab that stayed open over the update cannot open a screen. "My Mac
// is awake again, and a reload still shows the old page."
test("the installed page opens while the machine is away, and an update shows whole after one reload", async ({
  context,
  page,
}) => {
  const door = await startDoor()
  try {
    door.serve(oldBuild)
    await page.goto(door.url)
    await saved(page, oldBuild)

    door.leave("closed")
    const away = await reload(page)
    expect(away.build).toBe(await buildId(oldBuild))
    expect(away.files.length).toBeGreaterThan(0)
    door.leave("asleep")
    expect((await reload(page)).build).toBe(await buildId(oldBuild))

    // A second tab stays on the old build.
    const tab = await context.newPage()
    await tab.goto(`${door.url}/threads/new`)

    door.serve(newBuild)
    const updated = await reload(page)
    expect(updated.build).toBe(await buildId(newBuild))
    const names = await readdir(join(newBuild, "assets"))
    expect(names.map((name) => `/assets/${name}`)).toEqual(
      expect.arrayContaining(updated.files),
    )

    // The browser asks for the new worker after its older question ends.
    door.endHeld()
    await saved(page, newBuild)
    const lazy = (await readdir(join(oldBuild, "assets"))).find(
      (name) => /^automations-.*\.js$/.test(name) && !names.includes(name),
    )
    expect(lazy).toBeDefined()
    expect(
      await tab.evaluate(
        async (path) => Object.keys(await import(path)),
        `/assets/${lazy}`,
      ),
    ).toContain("AutomationsScreen")

    door.leave("closed")
    expect((await reload(page)).build).toBe(await buildId(newBuild))
  } finally {
    await door.stop()
  }
})
