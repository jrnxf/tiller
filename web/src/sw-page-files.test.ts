import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

// The part of the service worker that keeps the page files, against a fake
// `self`. The browser test (e2e/page-files.spec.ts) proves the rest of it.
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8")

const origin = "https://app.example.com"
const tag = `<meta name="tiller-build" content="b2" />`

type Machine = (path: string) => Promise<Response>

/** What the storage of the browser does wrong. */
type Fault = "none" | "full" | "unreadable" | "broken body"

/**
 * A worker of the build `b2`, whose machine answers with `machine`. `active`
 * says whether an older worker runs.
 */
function worker(machine: Machine, active = true) {
  const listeners = new Map<string, ((event: unknown) => void)[]>()
  const caches = new Map<string, Map<string, Response>>()
  const storage: { fault: Fault } = { fault: "none" }
  const unreadable = () => {
    if (storage.fault === "unreadable") throw new Error("UnknownError")
  }
  const self = {
    registration: { active: active ? {} : null },
    skipWaiting: async () => undefined,
    location: { origin },
    tillerBuild: { id: "b2", tag, files: { "/assets/app-2.js": "sha256-x" } },
    fetch: (request: string | Request) =>
      machine(typeof request === "string" ? request : request.url),
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    caches: {
      open: async (name: string) => {
        const files = caches.get(name) ?? new Map<string, Response>()
        caches.set(name, files)
        return {
          put: async (path: string, answer: Response) => {
            if (storage.fault === "full") throw new Error("QuotaExceededError")
            files.set(path, answer)
          },
        }
      },
      match: async (path: string, { cacheName }: { cacheName: string }) => {
        unreadable()
        const saved = caches.get(cacheName)?.get(path)
        if (saved === undefined || storage.fault !== "broken body") {
          return saved?.clone()
        }
        const body = new ReadableStream({
          pull: (stream) => stream.error(new TypeError("Failed to fetch")),
        })
        return new Response(body)
      },
      keys: async () => {
        unreadable()
        return [...caches.keys()]
      },
      delete: async (name: string) => caches.delete(name),
    },
  }
  new Function("self", source)(self)
  return {
    caches,
    storage,
    install: async () => {
      const work: Promise<unknown>[] = []
      for (const listener of listeners.get("install") ?? []) {
        listener({
          waitUntil: (promise: Promise<unknown>) => void work.push(promise),
        })
      }
      await Promise.all(work)
    },
    /** The answer of the worker, or null when it leaves the request alone. */
    ask: async (
      path: string,
      init: { method?: string; mode?: string } = {},
    ) => {
      let answer: Promise<Response> | null = null
      const work: Promise<unknown>[] = []
      const request = {
        method: "GET",
        mode: "navigate",
        url: `${origin}${path}`,
        ...init,
      }
      for (const listener of listeners.get("fetch") ?? []) {
        listener({
          request,
          respondWith: (promise: Promise<Response>) => (answer = promise),
          waitUntil: (promise: Promise<unknown>) => void work.push(promise),
        })
      }
      if (answer === null) return null
      const response = await (answer as Promise<Response>)
      await Promise.all(work)
      return response
    },
  }
}

const serves =
  (html: string): Machine =>
  (path) =>
    Promise.resolve(new Response(path.includes("/assets/") ? "app()" : html))

// "After an update my phone shows a blank page": the machine got one more
// build in the middle of the download, so the page asks for scripts that the
// phone did not save.
test("an install that meets the page of another build saves nothing", async () => {
  const phone = worker(serves(tag.replace("b2", "b3")))
  await expect(phone.install()).rejects.toThrow("another build")
  expect(phone.caches.size).toBe(0)
})

// "Another person who opens my browser reads my threads from its cache."
test("the worker takes no part in a read of data or in a pairing", async () => {
  const phone = worker(serves(tag))
  await phone.install()
  expect(await phone.ask("/v1/threads", { mode: "cors" })).toBeNull()
  expect(await phone.ask("/v1/threads/a/files/b.png")).toBeNull()
  expect(await phone.ask("/v1/pair/redeem", { method: "POST" })).toBeNull()
  expect(
    [...phone.caches.values()].flatMap((one) => [...one.keys()]).toSorted(),
  ).toEqual(["/", "/assets/app-2.js"])
})

// "The app stays blank, and a reload does not help": the browser cannot read
// what it saved, and the worker never asked the machine that is up.
test.each(["unreadable", "broken body"] as const)(
  "the machine serves the page and its scripts when the saved files are %s",
  async (fault) => {
    const phone = worker(serves(tag))
    await phone.install()
    phone.storage.fault = fault
    const script = await phone.ask("/assets/app-2.js", { mode: "cors" })
    expect(await script?.text()).toBe("app()")
    const page = await phone.ask("/")
    expect(await page?.text()).toBe(tag)
  },
)

// "My phone was full when I installed the app, and it never got a push."
test("a full disk at the first visit leaves a worker, which tries one more time to save", async () => {
  let pages = 0
  const machine = serves(tag)
  const phone = worker((path) => {
    if (path === "/") pages += 1
    return machine(path)
  }, false)
  phone.storage.fault = "full"
  await phone.install()
  expect(pages).toBe(1)
  await phone.ask("/")
  await phone.ask("/threads/a")
  expect(pages).toBe(2)
  expect(phone.caches.size).toBe(0)
})
