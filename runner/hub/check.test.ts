// The checks of the runner on its line (sign-in issue 13, spec 5.8).
// The bugs: a runner obeys a hub with another id, so a URL that now points
// to another server feeds it commands. A runner tries again after a 401, so
// a removed runner keeps knocking with a dead credential, and a late 401 of
// an old line could undo a new pairing. A hub older than the hub id of
// `welcome` makes the runner try again for ever, with no word. A 401 from
// another server says that the hub removed this Mac.
//
// The hub is a small fake on loopback, as in `pairing.test.ts`. The tests
// read the state through `GET /v1/hub` on the real socket of a runner.
import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner } from "../core/core"
import { startServer } from "../server/server"
import { checkClose, checkUpgrade, checkWelcome } from "./check"
import { HUB_FILE, openHubPairing, type Fetch } from "./pairing"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/**
 * A hub with the id `hub-1` that takes any code. A test can change the id,
 * as if the URL now pointed to another server.
 */
function fakeHub(seen: { id: string; infoAuth: (string | null)[] }): Fetch {
  const hub = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === "/v1/info") {
        seen.infoAuth.push(request.headers.get("authorization"))
        return Response.json({
          kind: "hub",
          id: seen.id,
          name: "tiller-hub",
          versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        })
      }
      if (pathname === "/v1/pair/redeem") {
        return Response.json({
          id: crypto.randomUUID(),
          kind: "runner",
          credential: `agr_${crypto.randomUUID()}`,
        })
      }
      return new Response(null, { status: 204 })
    },
  })
  cleanups.push(() => hub.stop(true))
  return (input, init) => {
    const url = new URL(input)
    return fetch(`http://127.0.0.1:${hub.port}${url.pathname}`, init)
  }
}

/** A runner on its socket, paired with the fake hub. */
async function pairedRunner() {
  const folder = mkdtempSync(join(tmpdir(), "runner-check-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const core = startRunner({
    folder,
    makeDriver: () => {
      throw new Error("These tests start no thread.")
    },
    keepAwake: { setTurns() {}, stop() {} },
  })
  cleanups.push(() => core.stop())
  const logs: string[] = []
  const hub = { id: "hub-1", infoAuth: [] as (string | null)[] }
  const pairing = openHubPairing({
    file: join(folder, HUB_FILE),
    runner: { id: core.id, name: "test mac" },
    fetch: fakeHub(hub),
    log: (message) => logs.push(message),
    error: (message) => logs.push(message),
  })
  const server = startServer({ folder, core, name: "test mac", hub: pairing })
  cleanups.push(() => server.stop())
  const call = async (method: string, body?: unknown) => {
    const response = await fetch("http://runner/v1/hub", {
      method,
      headers: {
        "Protocol-Version": String(PROTOCOL_VERSION),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      unix: server.path,
    } as RequestInit)
    return response.text()
  }
  const pair = () =>
    call("PUT", { url: "https://hub.example.com", code: "K7M29QXAP4TB" })
  await pair()
  const paired = await pairing.line()
  if (paired === null) throw new Error("The runner did not pair.")
  return {
    file: join(folder, HUB_FILE),
    hub,
    logs,
    pairing,
    paired,
    call,
    pair,
  }
}

const welcome = (hub: string) => ({
  type: "welcome" as const,
  version: PROTOCOL_VERSION,
  hub,
})

test("a runner obeys a hub with another id", async () => {
  const runner = await pairedRunner()
  expect(
    await checkWelcome(runner.pairing, runner.paired, welcome("hub-1")),
  ).toBe("go")
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "paired",
  })

  // The same name in another case, and with a space, is another hub.
  for (const other of ["Hub-1", "hub-1 ", "hub-2"]) {
    expect(
      await checkWelcome(runner.pairing, runner.paired, welcome(other)),
    ).toBe("stop")
  }
  const answer = await runner.call("GET")
  expect(JSON.parse(answer)).toEqual({
    state: "refused",
    url: "https://hub.example.com",
    code: "hub_mismatch",
  })
  // The runner opens no more lines, and the credential is gone from the
  // file, so it cannot go to that URL again.
  expect(await runner.pairing.line()).toBeNull()
  expect(readFileSync(runner.file, "utf8")).not.toContain("agr_")
  expect(answer).not.toContain("agr_")
})

test("a runner tries again for ever after a welcome with no hub id", async () => {
  const runner = await pairedRunner()
  const logs: string[] = []
  const push = (message: string) => logs.push(message)
  // A hub from before the field, and one with an empty id.
  for (const old of [
    { type: "welcome", version: PROTOCOL_VERSION },
    { type: "welcome", version: PROTOCOL_VERSION, hub: "" },
  ]) {
    expect(await checkWelcome(runner.pairing, runner.paired, old, push)).toBe(
      "stop",
    )
  }
  expect(logs).toHaveLength(2)
  for (const line of logs) expect(line).toEndWith("Update the hub.")
  // The hub may be the right one, only old: the pairing stays.
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "paired",
  })
  expect(await runner.pairing.line()).not.toBeNull()
  // A frame that is not a welcome is for the line client.
  expect(
    await checkWelcome(runner.pairing, runner.paired, { type: "want" }, push),
  ).toBe("other")
  expect(logs).toHaveLength(2)
  // A hub id of another type is another id, not an old hub, whatever the
  // version: the server got the credential with the upgrade, so it goes.
  for (const version of [0, PROTOCOL_VERSION]) {
    expect(
      await checkWelcome(
        runner.pairing,
        runner.paired,
        { type: "welcome", version, hub: 123 },
        push,
      ),
    ).toBe("stop")
  }
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "refused",
    code: "hub_mismatch",
  })
  expect(await runner.pairing.line()).toBeNull()
})

test("a welcome with a version that the runner does not speak lets the line go on", async () => {
  // Thread protocol spec 5.10: the runner stops, says "Update the hub" and
  // keeps its pairing, as `line.ts` does for the same frame.
  const runner = await pairedRunner()
  for (const version of [0, 1.5, "1"]) {
    expect(
      await checkWelcome(runner.pairing, runner.paired, {
        type: "welcome",
        version,
        hub: "hub-1",
      }),
    ).toBe("stop")
  }
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "paired",
  })
  expect(await runner.pairing.line()).not.toBeNull()
})

test("a 401 from another server says that the hub removed this Mac", async () => {
  const runner = await pairedRunner()
  // The URL now points to a server with another id. It does not know the
  // credential, so it answers 401.
  runner.hub.id = "hub-2"
  runner.hub.infoAuth.length = 0
  expect(await checkUpgrade(runner.pairing, runner.paired, 401)).toBe(
    "mismatch",
  )
  const answer = await runner.call("GET")
  expect(JSON.parse(answer)).toEqual({
    state: "refused",
    url: "https://hub.example.com",
    code: "hub_mismatch",
  })
  expect(answer).not.toContain("agr_")
  expect(await runner.pairing.line()).toBeNull()
  // The read of its id carries no credential.
  expect(runner.hub.infoAuth).toEqual([null])
})

test("a runner tries again after a 403, and stops after a 401", async () => {
  const runner = await pairedRunner()

  // A 403 is the peer rule of the hub: the runner stays paired and tries
  // again, with no word of a removal.
  expect(await checkUpgrade(runner.pairing, runner.paired, 403, () => {})).toBe(
    "retry",
  )
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "paired",
  })
  expect(await runner.pairing.line()).not.toBeNull()

  // A 401 on the upgrade stops the tries for good.
  expect(await checkUpgrade(runner.pairing, runner.paired, 401)).toBe("stop")
  const answer = await runner.call("GET")
  expect(JSON.parse(answer)).toEqual({
    state: "refused",
    url: "https://hub.example.com",
    code: "signin_required",
  })
  expect(answer).not.toContain("agr_")
  expect(await runner.pairing.line()).toBeNull()
  expect(readFileSync(runner.file, "utf8")).not.toContain("agr_")

  // A new pairing clears the refusal. A late 401 or 4401 of the old line
  // leaves the new pairing as it is.
  await runner.pair()
  expect(await checkUpgrade(runner.pairing, runner.paired, 401)).toBe("stop")
  expect(await checkClose(runner.pairing, runner.paired, 4401)).toBe("stop")
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "paired",
  })

  // A close with 4401 on the new line stops it too.
  const fresh = await runner.pairing.line()
  if (fresh === null) throw new Error("The runner did not pair again.")
  expect(await checkClose(runner.pairing, fresh, 4400)).toBe("other")
  expect(await checkClose(runner.pairing, fresh, 4401)).toBe("stop")
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "refused",
    code: "signin_required",
  })
})

test("a check throws when hub.json cannot be written", async () => {
  const runner = await pairedRunner()
  const logs: string[] = []
  const push = (message: string) => logs.push(message)
  // A real write failure. A read-only folder does not give one: the
  // pairing sets 0700 on its folder again, and root writes past the mode.
  // So the rename of the temp file onto `hub.json` fails, as on a full
  // disk, and the rest of `node:fs/promises` stays real.
  const rename = spyOn(fs, "rename").mockImplementation(() =>
    Promise.reject(
      Object.assign(new Error("ENOSPC: no space left on device"), {
        code: "ENOSPC",
      }),
    ),
  )
  try {
    // Each check decides first. A failed write is logged, and the line
    // stops.
    expect(
      await checkWelcome(runner.pairing, runner.paired, welcome("hub-2"), push),
    ).toBe("stop")
    expect(await checkUpgrade(runner.pairing, runner.paired, 401, push)).toBe(
      "stop",
    )
    expect(await checkClose(runner.pairing, runner.paired, 4401, push)).toBe(
      "stop",
    )
  } finally {
    rename.mockRestore()
  }
  expect(logs[0]).toBe(
    "The runner stopped the line (hub_mismatch), but could not record it in hub.json: ENOSPC: no space left on device",
  )
  expect(logs[1]).toStartWith("Pair this runner with the hub tiller-hub again")

  // The runner deleted the file, and acts as refused: no caller gets the
  // pairing to open a line with.
  expect(existsSync(runner.file)).toBe(false)
  expect(await runner.pairing.line()).toBeNull()
  const answer = await runner.call("GET")
  expect(JSON.parse(answer)).toEqual({
    state: "refused",
    url: "https://hub.example.com",
    code: "hub_mismatch",
  })
  expect(answer).not.toContain("agr_")
  // A restart reads the folder again and finds no credential to send.
  const restarted = openHubPairing({
    file: runner.file,
    runner: { id: "runner-1", name: "test mac" },
    log: () => {},
  })
  expect(await restarted.line()).toBeNull()

  // A new pairing clears the refusal.
  await runner.pair()
  expect(await runner.pairing.line()).not.toBeNull()
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "paired",
  })

  // The delete fails too, as on a read-only volume: the credential stays
  // on disk. The refusal holds in memory, and an error line says so.
  const again = await runner.pairing.line()
  if (again === null) throw new Error("The runner did not pair again.")
  const failing = (message: string) => () =>
    Promise.reject(Object.assign(new Error(message), { code: "EROFS" }))
  const renames = spyOn(fs, "rename").mockImplementation(
    failing("EROFS: read-only file system, rename"),
  )
  const unlinks = spyOn(fs, "unlink").mockImplementation(
    failing("EROFS: read-only file system, unlink"),
  )
  try {
    expect(await checkUpgrade(runner.pairing, again, 401, push)).toBe("stop")
  } finally {
    unlinks.mockRestore()
    renames.mockRestore()
  }
  expect(readFileSync(runner.file, "utf8")).toContain(again.credential)
  expect(await runner.pairing.line()).toBeNull()
  expect(JSON.parse(await runner.call("GET"))).toMatchObject({
    state: "refused",
    code: "signin_required",
  })
  expect(runner.logs.filter((line) => line.startsWith("ERROR:"))).toEqual([
    `ERROR: The runner could not delete ${runner.file} either: EROFS: read-only file system, unlink. The runner credential is still on disk. After a restart the runner sends it only to a server at https://hub.example.com that names the hub tiller-hub. Pair this runner with the hub tiller-hub again, which replaces the credential, or remove this runner on the hub.`,
  ])
})
