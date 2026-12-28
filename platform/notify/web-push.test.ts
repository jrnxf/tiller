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

import { maxPayloadBytes } from "../../shared/notify/web-push"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { addPushSubscription, listPushSubscriptions } from "../db/push"
import { createWebPushChannel } from "./web-push"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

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

function channel(log: (line: string) => void = () => undefined) {
  return createWebPushChannel({
    db,
    vapid,
    origin: "https://app.example.com",
    // The mock has a self-signed certificate.
    agent: new Agent({ ca: tls.cert }),
    log,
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
