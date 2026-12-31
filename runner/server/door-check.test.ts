// The check of the public origin (no server spec 5.3), with a real door and
// a real HTTPS front on this machine. The certificates are made for one run.
import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { openAccess } from "../access/access"
import { openStore } from "../store/store"
import { openDoor } from "./door"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-check-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** A certificate for `localhost` that signs itself. */
function certificate() {
  const folder = tempFolder()
  const key = join(folder, "front.key")
  const cert = join(folder, "front.crt")
  const words =
    "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost"
  execFileSync("openssl", [...words.split(" "), "-keyout", key, "-out", cert], {
    stdio: "ignore",
  })
  return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") }
}

type Answer = (request: Request, url: URL) => Response | Promise<Response>

function setup() {
  const mine = certificate()
  const folder = tempFolder()
  const store = openStore({ folder, now: Date.now })
  cleanups.push(() => store.close())
  const door = openDoor({
    folder,
    access: openAccess({ rows: store.access }),
    handle: () => Promise.resolve(new Response()),
    folders: {
      on: () => false,
      add: () => Promise.resolve({ refused: "stopped" }),
    },
    push: () => new Response(),
    ca: [mine.cert],
  })
  cleanups.push(() => door.stop())
  const free = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = Number(free.port)
  void free.stop(true)

  return {
    port,
    /** Turns the door on at an origin, and checks it. */
    async check(origin: string) {
      await door.change({ on: true, port, origin })
      return (await door.check()).result
    },
    /** An HTTPS server at an origin of its own. */
    front(answer: Answer, tls = mine): string {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        tls,
        fetch: (request) => answer(request, new URL(request.url)),
      })
      cleanups.push(() => server.stop(true))
      return `https://localhost:${server.port}`
    },
    /** Sends a request on to the door, as the front of the owner does. */
    pass:
      (host?: string): Answer =>
      (_, url) =>
        fetch(`http://127.0.0.1:${port}${url.pathname}`, {
          headers: { host: host ?? url.host },
        }),
  }
}

test("Settings said that my address works, but another server answers there", async () => {
  const h = setup()
  expect(await h.check(h.front(h.pass()))).toBe("ok")

  // It gives back all that it gets, and still cannot give the proof.
  const echo: Answer = (_, url) =>
    Response.json({ proof: url.pathname.split("/").at(-1) })
  expect(await h.check(h.front(echo))).toBe("other_server")
  // A redirect to the right place is no answer of the right place: a phone
  // that pairs there would keep its cookie for another name.
  const right = h.front(h.pass())
  const moved: Answer = (_, url) =>
    Response.redirect(`${right}${url.pathname}`, 307)
  expect(await h.check(h.front(moved))).toBe("other_server")
  const down: Answer = () => new Response(null, { status: 502 })
  expect(await h.check(h.front(down))).toBe("other_server")

  // The front reaches the door, and the door refuses each phone.
  expect(await h.check(h.front(h.pass(`127.0.0.1:${h.port}`)))).toBe(
    "host_changed",
  )
  // The phone would show a warning in place of the app.
  expect(await h.check(h.front(h.pass(), certificate()))).toBe("certificate")
  expect(await h.check("https://localhost:1")).toBe("no_answer")
})
