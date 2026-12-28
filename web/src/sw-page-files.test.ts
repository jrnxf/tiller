import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

// The part of the service worker that keeps the page files, against a fake
// `self`. The browser test (e2e/page-files.spec.ts) proves the rest of it.
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8")

const origin = "https://app.example.com"
const tag = `<meta name="tiller-build" content="b2" />`

type Machine = (path: string) => Promise<Response>

/** A worker of the build `b2`, whose machine answers with `machine`. */
function worker(machine: Machine) {
  const listeners = new Map<string, (event: unknown) => void>()
  const caches = new Map<string, Map<string, Response>>()
  const self = {
    location: { origin },
    tillerBuild: { id: "b2", tag, files: { "/assets/app-2.js": "sha256-x" } },
    fetch: (request: string | Request) =>
      machine(typeof request === "string" ? request : request.url),
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    caches: {
      open: async (name: string) => {
        const files = caches.get(name) ?? new Map<string, Response>()
        caches.set(name, files)
        return {
          put: async (path: string, answer: Response) => {
            files.set(path, answer)
          },
          match: async (path: string) => files.get(path)?.clone(),
        }
      },
      delete: async (name: string) => caches.delete(name),
    },
  }
  new Function("self", source)(self)
  return {
    caches,
    install: async () => {
      let done: Promise<unknown> = Promise.resolve()
      listeners.get("install")?.({
        waitUntil: (promise: Promise<unknown>) => (done = promise),
      })
      await done
    },
    /** The answer of the worker, or null when it leaves the request alone. */
    ask: async (
      path: string,
      init: { method?: string; mode?: string } = {},
    ) => {
      let answer: Promise<Response> | null = null
      listeners.get("fetch")?.({
        request: {
          method: "GET",
          mode: "navigate",
          url: `${origin}${path}`,
          ...init,
        },
        respondWith: (promise: Promise<Response>) => (answer = promise),
      })
      return answer === null ? null : await (answer as Promise<Response>)
    },
  }
}

const serves =
  (html: string): Machine =>
  (path) =>
    Promise.resolve(new Response(path === "/" ? html : "app()"))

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
  expect([...phone.caches.values()].flatMap((one) => [...one.keys()])).toEqual([
    "/",
    "/assets/app-2.js",
  ])
})
