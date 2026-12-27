// The hidden Electron check of the hub of the Mac app (sign-in spec 5.7,
// issue 10), on a fake hub over HTTPS and the fake runner. Value score: 90.
// The hub credential reads every thread and every host run. The main reason
// of the pick of spec 6.1.3 is that the renderer never holds it, where a
// script that a message injects could read it: the first test is the one
// proof. The bridge to the hub keeps every check of the bridge to the
// runner, and a removal of the hub removes the pairing of the runner too.
// The window cannot pair or remove the device itself through the bridge.
//
// The hidden mode seals the credential with a key of the process, so no
// check calls `safeStorage` and none can raise a Keychain prompt (hub.ts).

import { expect, test, type Frame, type Page } from "@playwright/test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  AGENT_FRAME_SANDBOX,
  SHELL_GLOBAL,
  type HubPairResult,
  type HubState,
  type ShellApi,
} from "../contract"
import { RUNNER_CODE, startFakeHub, type FakeHub } from "../test/fake-hub"
import { startFakeRunner, type FakeRunner } from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

const HUB = "app://app/hub"

let folder: string
let hub: FakeHub
let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "tiller-fake-hub-"))
  hub = await startFakeHub(folder)
  runner = await startFakeRunner()
  hidden = await startHiddenApp({
    env: {
      TILLER_DESKTOP_RUNNER_SOCKET: runner.path,
      TILLER_DESKTOP_HUB_CA: hub.ca,
    },
  })
  page = hidden.page
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
  await hub?.stop()
  rmSync(folder, { recursive: true, force: true })
})

/** Calls the preload of the window. */
function shell<Call extends "getHub" | "readHub" | "pairHub" | "leaveHub">(
  call: Call,
  ...args: Parameters<ShellApi[Call]>
): Promise<Awaited<ReturnType<ShellApi[Call]>>> {
  return page.evaluate(
    ([global, call, args]) => {
      const api = (window as unknown as Record<string, ShellApi>)[global]
      const fn = api?.[call] as (...a: unknown[]) => Promise<unknown>
      return fn(...args)
    },
    [SHELL_GLOBAL, call, args] as const,
  ) as Promise<Awaited<ReturnType<ShellApi[Call]>>>
}

/** Pairs the app with the fake hub, and gives the device credential. */
async function pair(code: string): Promise<{
  result: HubPairResult
  credential: string
}> {
  hub.codes.add(code)
  const result = await shell("pairHub", hub.url, code)
  const credential = hub.issued.at(-1)
  if (credential === undefined) throw new Error("The hub gave no credential.")
  return { result, credential }
}

/** A fetch in some context: the status and the body, or the failure name. */
function fetchIn(
  context: Page | Frame,
  url: string,
): Promise<{ status: number; body: string } | string> {
  return context.evaluate(
    (url) =>
      fetch(url).then(
        async (answer) => ({
          status: answer.status,
          body: await answer.text(),
        }),
        (error: Error) => error.name,
      ),
    url,
  )
}

/** A request of the page with a method: the status, or the failure name. */
function requestIn(method: string, url: string): Promise<number | string> {
  return page.evaluate(
    ([method, url]) =>
      fetch(url, {
        method,
        ...(method === "POST"
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ code: "W2XA4TBK7M9P", kind: "device" }),
            }
          : {}),
      }).then(
        (answer) => answer.status,
        (error: Error) => error.name,
      ),
    [method, url] as const,
  )
}

/**
 * The path of the sealed pairing in the data folder of the app. The hidden
 * mode seals in memory, so it writes the file of a dev build.
 */
async function hubFile(): Promise<string> {
  const data = await hidden.app.evaluate(({ app }) => app.getPath("userData"))
  return join(data, "hub-access.dev.json")
}

/** Waits for a line of the main process log. */
async function logged(text: string): Promise<void> {
  await expect
    .poll(() => hidden.logs.some((line) => line.includes(text)))
    .toBe(true)
}

test("the renderer holds the hub credential", async () => {
  // The window asks "Pair with <name>?" before it uses up the code.
  expect(await shell("readHub", `${hub.url}/pair`)).toEqual({
    ok: true,
    hub: { id: "hub-fake", name: "fake-hub" },
  })
  const { result, credential } = await pair("K7M29QXAP4TB")
  const paired: HubState = {
    state: "paired",
    url: hub.url,
    hub: { id: "hub-fake", name: "fake-hub" },
    device: "paired",
    runner: { state: "paired", url: hub.url, line: false },
  }
  expect(result).toEqual({ ok: true, hub: paired })

  // The runner got the code of its own pairing and the hub URL, nothing
  // more: it redeems the code itself (spec 5.7, step 4).
  const put = runner.requests.find(
    ({ method, path }) => method === "PUT" && path === "/v1/hub",
  )
  expect(JSON.parse(put?.body ?? "null")).toEqual({
    url: hub.url,
    code: RUNNER_CODE,
  })

  // The window reads the hub through the bridge, which adds the bearer.
  const read = await fetchIn(page, `${HUB}/v1/threads`)
  expect(read).toEqual({
    status: 200,
    body: JSON.stringify({ path: "/v1/threads" }),
  })
  expect(hub.calls.at(-1)).toEqual({
    method: "GET",
    path: "/v1/threads",
    authorization: `Bearer ${credential}`,
  })

  // Each store of the window, the globals of the preload and each answer
  // of the preload: none holds the credential.
  const window = await page.evaluate(
    async ([global]) => {
      const out: string[] = [
        JSON.stringify({ ...localStorage }),
        JSON.stringify({ ...sessionStorage }),
        document.cookie,
      ]
      for (const info of await indexedDB.databases()) {
        if (info.name === undefined) continue
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const open = indexedDB.open(info.name as string)
          open.addEventListener("success", () => resolve(open.result))
          open.addEventListener("error", () => reject(open.error))
        })
        for (const store of db.objectStoreNames) {
          const rows = await new Promise<unknown[]>((resolve, reject) => {
            const all = db.transaction(store).objectStore(store).getAll()
            all.addEventListener("success", () => resolve(all.result))
            all.addEventListener("error", () => reject(all.error))
          })
          out.push(JSON.stringify(rows))
        }
        db.close()
      }
      const api = (window as unknown as Record<string, ShellApi>)[global]
      for (const [name, value] of Object.entries(api ?? {})) {
        out.push(`${name}: ${String(value)}`)
      }
      out.push(JSON.stringify(await api?.getHub()))
      for (const name of Object.getOwnPropertyNames(window)) {
        try {
          const value: unknown = (window as unknown as Record<string, unknown>)[
            name
          ]
          if (typeof value === "string") out.push(value)
          else if (value !== null && typeof value === "object") {
            out.push(JSON.stringify(value) ?? "")
          }
        } catch {
          // A global that does not read or does not turn into JSON.
        }
      }
      return out.join("\n")
    },
    [SHELL_GLOBAL] as const,
  )
  const cookies = await hidden.app.evaluate(({ session }) =>
    session.defaultSession.cookies.get({}),
  )
  const file = readFileSync(await hubFile(), "utf8")
  for (const text of [
    window,
    JSON.stringify(cookies),
    JSON.stringify(result),
    JSON.stringify(read),
    file,
    hidden.logs.join("\n"),
  ]) {
    expect(text).not.toContain(credential)
    expect(text).not.toContain("agd_")
  }
})

test("a request to app://app/hub/ from another initiator reaches the hub", async () => {
  if (hub.issued.length === 0) await pair("P4TB9QXAK7M2")
  hub.calls.length = 0

  // Agent HTML, in its sandboxed frame, has the origin `null`.
  const before = page.frames().length
  await page.evaluate(
    ([sandbox]) => {
      const frame = document.createElement("iframe")
      frame.setAttribute("sandbox", sandbox)
      frame.srcdoc = "<p>agent html</p>"
      document.body.append(frame)
    },
    [AGENT_FRAME_SANDBOX] as const,
  )
  await expect.poll(() => page.frames().length).toBe(before + 1)
  const frame = page.frames()[before]
  if (frame === undefined) throw new Error("The frame did not load.")
  await frame.waitForLoadState("load")
  // A CORS fetch fails in the frame, so it cannot read the hub.
  expect(await fetchIn(frame, `${HUB}/v1/threads`)).toBe("TypeError")
  // A `no-cors` fetch gets an opaque answer: only the log of the bridge and
  // the calls of the hub show whether it went through.
  await frame.evaluate(
    (url) =>
      fetch(url, { mode: "no-cors" }).then(
        () => undefined,
        () => undefined,
      ),
    `${HUB}/v1/threads`,
  )
  await logged("[hub] refused GET: the initiator is null")

  // A request that the browser starts itself has no initiator. The load
  // lock cancels it before the bridge, as it does on a runner path.
  const result = await hidden.app.evaluate(({ net }, url) => {
    return net.fetch(url).then(
      (answer) => String(answer.status),
      (error: Error) => error.message,
    )
  }, `${HUB}/v1/threads`)
  expect(result).toContain("ERR_BLOCKED_BY_CLIENT")

  // A path that names another host stays on the hub, and a redirect of
  // the hub does not reach the window.
  const away = await fetchIn(page, `${HUB}//192.0.2.1/v1/threads`)
  expect(away).toMatchObject({ status: 400 })
  const redirect = await page.evaluate(
    (url) =>
      fetch(url).then((answer) => ({
        status: answer.status,
        csp: answer.headers.get("content-security-policy"),
        nosniff: answer.headers.get("x-content-type-options"),
      })),
    `${HUB}/v1/redirect`,
  )
  expect(redirect).toEqual({ status: 502, csp: "sandbox", nosniff: "nosniff" })

  // The window cannot redeem a code with the credential of the app, or
  // remove the device past leaveHub, which removes the file first. A path
  // that the hub, or a proxy that decodes the path, may read as the same
  // route is refused too.
  const own = hub.ids.at(-1) ?? ""
  for (const [method, path, status] of [
    ["POST", "/v1/pair/redeem", 403],
    ["POST", "/v1/pair/redeem/", 403],
    ["POST", "/v1/pair/%72edeem", 403],
    ["POST", "/v1/pair%2Fredeem", 400],
    ["DELETE", "/v1/devices/current", 403],
    ["DELETE", "/v1/devices//current/", 403],
    ["DELETE", "/v1/devices%2Fcurrent", 400],
    ["DELETE", `/v1/devices/${own.toUpperCase()}`, 403],
    ["POST", "/v1/pair/redeem;x", 400],
  ] as const) {
    expect(await requestIn(method, `${HUB}${path}`), `${method} ${path}`).toBe(
      status,
    )
  }

  // Of all these, only the redirect reached the hub.
  expect(hub.calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "GET /v1/redirect",
  ])
})

// Chromium sends the body of an `app:` request in chunks, with no
// Content-Length, and the upload of the hub answers 411 to a body with none.
test("a file that the window uploads reaches the hub with its length", async () => {
  if (hub.issued.length === 0) await pair("P4TB9QXAK7M2")
  const result = await page.evaluate(async (url) => {
    const file = new File([`The notes. ${"x".repeat(100_000)}`], "notes.txt")
    const answer = await fetch(url, { method: "POST", body: file })
    return { status: answer.status, body: await answer.json(), size: file.size }
  }, `${HUB}/api/attachments?name=notes.txt`)
  expect(result).toEqual({
    status: 201,
    body: { bytes: result.size },
    size: 100_011,
  })
})

test("leave keeps the runner paired", async () => {
  const { credential } = await pair("Q9XA4TBK7M2P")
  runner.requests.length = 0
  hub.calls.length = 0

  const left = await shell("leaveHub")
  expect(left).toEqual({
    state: "none",
    runner: { state: "none" },
    hubRemoved: true,
  })
  // The hub removed the device credential, and the runner left the hub.
  expect(hub.calls).toContainEqual({
    method: "DELETE",
    path: "/v1/devices/current",
    authorization: `Bearer ${credential}`,
  })
  expect(
    runner.requests.map(({ method, path }) => `${method} ${path}`),
  ).toContain("DELETE /v1/hub")
  expect(existsSync(await hubFile())).toBe(false)

  // The bridge has no hub now, and sends nothing.
  hub.calls.length = 0
  expect(await fetchIn(page, `${HUB}/v1/threads`)).toMatchObject({
    status: 404,
  })
  expect(hub.calls).toEqual([])
})
