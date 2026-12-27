import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import { generateKeyPairSync, randomBytes } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { Agent } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as webpush from "web-push"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { addPushSubscription, listPushSubscriptions } from "../db/push"
import { createRunWatchers } from "./watchers"
import { buildPayload, createWebPushChannel, maxPayloadBytes } from "./web-push"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { RunWatchers } from "./channel"

// A local HTTPS push service. web-push sends only to https endpoints, so the
// mock needs a certificate. The test makes a throwaway one in a temp dir and
// deletes it at the end.
let postgres: TestPostgres
let db: Db
let tls: { cert: string; key: string }
let push: Bun.Server<undefined>
let base: string
let tempDir: string

type Seen = { path: string; headers: Headers; body: Uint8Array }
let seen: Seen[] = []

// The mock answers with the number at the end of the path.
function statusOf(path: string): number {
  const last = Number(path.split("/").pop())
  return Number.isInteger(last) && last >= 200 ? last : 201
}

const vapid = {
  ...webpush.generateVAPIDKeys(),
  subject: "mailto:owner@example.com",
}

// A real subscription key pair, so web-push can encrypt to it.
function keys() {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-65)
  return {
    p256dh: raw.toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  }
}

async function subscribe(status: number, name = "a") {
  const subscription = {
    endpoint: `${base}/push/${name}/${status}`,
    keys: keys(),
  }
  await addPushSubscription(db, subscription, null)
  return subscription
}

function channel(
  log: (line: string) => void = () => undefined,
  watchers?: RunWatchers,
) {
  return createWebPushChannel({
    db,
    vapid,
    origin: "https://app.example.com",
    // The mock has a self-signed certificate.
    agent: new Agent({ ca: tls.cert }),
    log,
    ...(watchers === undefined ? {} : { watchers }),
  })
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "push-test-"))
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      join(tempDir, "k.pem"),
      "-out",
      join(tempDir, "c.pem"),
    ],
    { stdio: "ignore" },
  )
  tls = {
    cert: readFileSync(join(tempDir, "c.pem"), "utf8"),
    key: readFileSync(join(tempDir, "k.pem"), "utf8"),
  }
  push = Bun.serve({
    port: 0,
    hostname: "localhost",
    tls,
    async fetch(request) {
      const path = new URL(request.url).pathname
      seen.push({
        path,
        headers: request.headers,
        body: new Uint8Array(await request.arrayBuffer()),
      })
      return new Response(null, { status: statusOf(path) })
    },
  })
  base = `https://localhost:${push.port}`
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await push?.stop(true)
  await db?.close()
  await postgres?.stop()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(async () => {
  seen = []
  await db.query("DELETE FROM push_subscriptions")
})

describe("the Web Push channel", () => {
  test("sends an encrypted payload with the VAPID header to a subscription", async () => {
    await subscribe(201)
    await channel().send({
      title: "Approval needed",
      body: "digest asks: send the mail?",
      url: "/runs/1/approval",
    })
    expect(seen).toHaveLength(1)
    const request = seen[0]
    expect(request?.headers.get("content-encoding")).toBe("aes128gcm")
    expect(request?.headers.get("authorization")).toMatch(/^vapid t=/)
    expect(request?.headers.get("authorization")).toContain(
      `k=${vapid.publicKey}`,
    )
    expect(request?.body.length).toBeGreaterThan(0)
    expect(request?.body.length).toBeLessThanOrEqual(4096)
    expect(Buffer.from(request?.body ?? []).toString("utf8")).not.toContain(
      "Approval needed",
    )
  })

  test("sends to every subscription, and keeps each payload at 4 KB or less for a long text", async () => {
    await subscribe(201, "a")
    await subscribe(201, "b")
    await channel().send({
      title: "t".repeat(10_000),
      body: "é".repeat(10_000),
      url: "/runs/1",
    })
    expect(seen.map((request) => request.path).toSorted()).toEqual([
      "/push/a/201",
      "/push/b/201",
    ])
    for (const request of seen) {
      expect(request.body.length).toBeLessThanOrEqual(4096)
    }
    expect(maxPayloadBytes).toBeLessThanOrEqual(4096)
  })

  // The phone recording (2026-12-07): an "Approval needed" banner covered
  // the run header while the run page was open on the phone.
  test("skips the device that shows the run, and only for a push about that run", async () => {
    const phone = await subscribe(201, "phone")
    await subscribe(201, "mac")
    const watchers = createRunWatchers()
    watchers.report({ endpoint: phone.endpoint, runId: "r", seq: 1, page: "p" })
    const pushes = channel(undefined, watchers)
    const paths = () => seen.map((request) => request.path).toSorted()

    await pushes.send({ title: "t", body: "b", url: "/approve/r", runId: "r" })
    expect(paths()).toEqual(["/push/mac/201"])

    seen = []
    await pushes.send({ title: "t", body: "b", url: "/approve/s", runId: "s" })
    await pushes.send({ title: "t", body: "b", url: "/runs/r" })
    expect(paths()).toEqual([
      "/push/mac/201",
      "/push/mac/201",
      "/push/phone/201",
      "/push/phone/201",
    ])

    seen = []
    watchers.report({
      endpoint: phone.endpoint,
      runId: null,
      seq: 2,
      page: "p",
    })
    await pushes.send({ title: "t", body: "b", url: "/approve/r", runId: "r" })
    expect(paths()).toEqual(["/push/mac/201", "/push/phone/201"])
  })

  // The host test (2026-12-04): a removed subscription and a send to no
  // subscription left no line, so every alert was lost with no trace.
  test.each([404, 410])(
    "deletes a subscription on %i, with one log line and no endpoint path or key",
    async (status) => {
      const gone = await subscribe(status, "gone")
      const keep = await subscribe(201, "keep")
      const lines: string[] = []
      await channel((line) => lines.push(line)).send({
        title: "t",
        body: "b",
        url: "/",
      })
      expect(await listPushSubscriptions(db)).toEqual([keep])
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(String(status))
      expect(lines[0]).not.toContain("/push/gone")
      expect(lines[0]).not.toContain(gone.keys.auth)
    },
  )

  test("a send with no subscription logs the lost notification", async () => {
    const lines: string[] = []
    await channel((line) => lines.push(line)).send({
      title: "Run failed: CI",
      body: "b",
      url: "/",
    })
    expect(seen).toHaveLength(0)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("Run failed: CI")
  })

  test("keeps a subscription on another failure and logs no key", async () => {
    const failing = await subscribe(500, "down")
    const lines: string[] = []
    await channel((line) => lines.push(line)).send({
      title: "t",
      body: "b",
      url: "/",
    })
    expect(await listPushSubscriptions(db)).toEqual([failing])
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain(failing.keys.auth)
    expect(lines[0]).not.toContain(failing.keys.p256dh)
    expect(lines[0]).not.toContain(failing.endpoint)
  })
})

describe("buildPayload", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length
  const origin = "https://app.example.com"
  type Parsed = {
    web_push: number
    notification: { title: string; body: string; navigate: string }
  }
  const parse = (payload: string) => JSON.parse(payload) as Parsed

  // The iPhone (2026-12-09): a tap on a push while the Home Screen app
  // waited in the background brought back the page it showed before, as
  // WebKit runs no notificationclick then. A declarative message opens
  // `navigate` with no service worker, and WebKit refuses a relative one.
  test("is a declarative push message with an absolute navigate URL", () => {
    expect(
      parse(
        buildPayload({ title: "t", body: 'b\n"q"', url: "/runs/1" }, origin),
      ),
    ).toEqual({
      web_push: 8030,
      notification: {
        title: "t",
        body: 'b\n"q"',
        navigate: "https://app.example.com/runs/1",
      },
    })
  })

  test.each([
    ["newlines", "\n"],
    ["emoji", "😀"],
    ["two-byte letters", "é"],
  ])("a long body of %s fits, and the URL stays whole", (_name, unit) => {
    const payload = buildPayload(
      {
        title: "Approval needed: digest",
        body: unit.repeat(20_000),
        url: "/approve/run-1",
      },
      origin,
    )
    expect(bytes(payload)).toBeLessThanOrEqual(maxPayloadBytes)
    const { notification } = parse(payload)
    expect(notification.navigate).toBe(`${origin}/approve/run-1`)
    expect(notification.title).toBe("Approval needed: digest")
  })

  test("the title gives way after the body, and the URL stays whole", () => {
    const payload = buildPayload(
      { title: "\n".repeat(20_000), body: "b".repeat(20_000), url: "/runs/1" },
      origin,
    )
    expect(bytes(payload)).toBeLessThanOrEqual(maxPayloadBytes)
    const { notification } = parse(payload)
    expect(notification.body).toBe("")
    expect(notification.navigate).toBe(`${origin}/runs/1`)
  })

  test("a URL that cannot fit throws", () => {
    expect(() =>
      buildPayload(
        { title: "t", body: "b", url: `/${"u".repeat(5000)}` },
        origin,
      ),
    ).toThrow("URL")
  })
})
