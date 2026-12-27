// The bugs: `tiller pair` puts the code where a server sees it (the path or
// the query of the link, where the log of the reverse proxy keeps it) or
// stores the code, `tiller devices list` prints a digest, and `tiller devices
// remove` leaves the push subscriptions of the device, so it still gets
// pushes. A runner pairing prints a QR code that a phone scans and spends,
// and a device name with an escape sequence rewrites the list.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { eq } from "drizzle-orm"

import { migrate } from "../db/migrate"
import { createDb, run, type Db } from "../db/pool"
import { addPushSubscription } from "../db/push"
import {
  accessCredentials,
  accessPairings,
  pushSubscriptions,
} from "../db/schema"
import { runDevicesCommand, runPairCommand } from "./cli"
import { redeemPairing } from "./pairing"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { secretDigest } from "@/shared/access/credential"
import { createRedeemLimiter } from "@/shared/access/pairing"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const origin = "https://hub.example.com"

/** Runs `tiller pair` and returns its link. */
async function pairLink(args: readonly string[] = []): Promise<URL> {
  const result = await runPairCommand(args, { db, origin })
  expect(result.code).toBe(0)
  const href = result.output.match(/https:\/\/\S+/)?.[0]
  if (href === undefined) throw new Error(`No link in: ${result.output}`)
  return new URL(href)
}

/** Pairs a browser through `tiller pair` and returns its credential. */
async function pairBrowser(name: string) {
  const link = await pairLink()
  const redeemed = await redeemPairing(db, createRedeemLimiter(), {
    code: link.hash.slice(1),
    kind: "device",
    client: "browser",
    name,
  })
  if (!redeemed.ok) throw new Error(redeemed.error)
  return redeemed.credential
}

test("tiller pair puts the code in the path of the link", async () => {
  const link = await pairLink()
  const code = link.hash.slice(1)
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/)
  expect(link.origin).toBe(origin)
  expect(link.pathname).toBe("/pair")
  expect(link.search).toBe("")
  // The row holds the digest of the code, and no column holds the code.
  const rows = await run(
    db.orm
      .select()
      .from(accessPairings)
      .where(eq(accessPairings.digest, secretDigest(code))),
  )
  expect(rows).toHaveLength(1)
  expect(JSON.stringify(rows)).not.toContain(code)
})

test("tiller pair --runner prints a link that a phone can scan", async () => {
  const result = await runPairCommand(["--runner"], { db, origin })
  expect(result.code).toBe(0)
  expect(result.output).toContain(`Hub: ${origin}`)
  expect(result.output).toMatch(/Code: [0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/)
  expect(result.output).not.toContain("/pair")
})

test("tiller devices list prints the digest of a credential", async () => {
  // A name that moves the cursor up and clears the line could hide a row.
  const credential = await pairBrowser("Firefox on Linux\u001b[1A\u001b[2K")
  const result = await runDevicesCommand(["list"], { db })
  expect(result.code).toBe(0)
  expect(result.output).toContain(credential.id)
  expect(result.output).toContain("Firefox on Linux")
  expect(result.output).not.toContain("\u001b")
  expect(result.output).not.toContain(credential.secret)
  expect(result.output).not.toContain(secretDigest(credential.secret))
})

test("tiller devices remove leaves the push subscriptions of the device", async () => {
  const removed = await pairBrowser("Safari on iPhone")
  const kept = await pairBrowser("Chrome on Mac")
  const keys = { p256dh: "p256dh", auth: "auth" }
  await addPushSubscription(
    db,
    { endpoint: "https://push.example.com/removed", keys },
    removed.id,
  )
  await addPushSubscription(
    db,
    { endpoint: "https://push.example.com/kept", keys },
    kept.id,
  )

  const result = await runDevicesCommand(["remove", removed.id], { db })
  expect(result.code).toBe(0)

  const endpoints = await run(
    db.orm
      .select({ endpoint: pushSubscriptions.endpoint })
      .from(pushSubscriptions),
  )
  expect(endpoints.map((row) => row.endpoint)).toEqual([
    "https://push.example.com/kept",
  ])
  const ids = await run(
    db.orm.select({ id: accessCredentials.id }).from(accessCredentials),
  )
  expect(ids.map((row) => row.id)).not.toContain(removed.id)
  expect(ids.map((row) => row.id)).toContain(kept.id)
})
