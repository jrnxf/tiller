// The bugs: the hub stores a secret it can give back, a pairing code works two
// times or after it ends, a credential works after 30 days with no use or
// stops before, each request writes the last use, a runner holds two
// credentials, a typed code with a dash or an O fails, a guess goes on past
// the limit, or the hub id changes at a restart so each runner refuses it.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"

import { ensureHubId } from "../db/access"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { checkCredential } from "./credential"
import { createPairing, redeemPairing, type RedeemInput } from "./pairing"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import {
  CREDENTIAL_IDLE_LIMIT_MS,
  makeCredential,
  secretDigest,
} from "@/shared/access/credential"
import {
  createRedeemLimiter,
  formatPairingCode,
  PAIRING_LIFETIME_MS,
  readPairingCode,
} from "@/shared/access/pairing"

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

const start = new Date("2026-12-01T00:00:00Z")
const at = (ms: number) => new Date(start.getTime() + ms)
const minute = 60 * 1000
const day = 24 * 60 * minute

const browser = {
  kind: "device",
  client: "browser",
  name: "Safari on iPhone",
} as const

/** Makes a pairing and redeems it, and returns the secret of the credential. */
async function pair(
  input: Omit<RedeemInput, "code" | "now">,
  now = start,
): Promise<string> {
  const { code } = await createPairing(db, {
    kind: input.kind,
    createdBy: null,
    now,
  })
  const result = await redeemPairing(db, createRedeemLimiter(), {
    ...input,
    code,
    now,
  } as RedeemInput)
  if (!result.ok) throw new Error(`The redeem failed: ${result.error}`)
  return result.credential.secret
}

test("a credential is the prefix of its kind and 32 random bytes in base64url", () => {
  for (const [kind, prefix] of [
    ["device", "agd_"],
    ["runner", "agr_"],
  ] as const) {
    const secret = makeCredential(kind)
    expect(secret.startsWith(prefix)).toBe(true)
    expect(Buffer.from(secret.slice(4), "base64url")).toHaveLength(32)
    expect(secret.slice(4)).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(makeCredential(kind)).not.toBe(secret)
  }
})

test("no row of the access tables holds a credential or a pairing code", async () => {
  const limiter = createRedeemLimiter()
  const device = await createPairing(db, { kind: "device", createdBy: null })
  const runner = await createPairing(db, { kind: "runner", createdBy: null })
  const results = [
    await redeemPairing(db, limiter, { ...browser, code: device.code }),
    await redeemPairing(db, limiter, {
      kind: "runner",
      runner: { id: "mac-secret-check", name: "Office Mac" },
      code: runner.code,
    }),
  ]
  const secrets = results.map((result) =>
    result.ok ? result.credential.secret : "",
  )
  const rows = JSON.stringify([
    await db.query("SELECT * FROM access_credentials"),
    await db.query("SELECT * FROM access_pairings"),
  ])
  for (const secret of [...secrets, device.code, runner.code]) {
    expect(secret).not.toBe("")
    expect(rows).not.toContain(secret)
    expect(rows).not.toContain(secret.replace(/^ag[dr]_/, ""))
    expect(rows).toContain(secretDigest(secret))
  }
})

test("a used pairing code makes a second credential", async () => {
  const limiter = createRedeemLimiter()
  const { id, code } = await createPairing(db, {
    kind: "device",
    createdBy: null,
  })
  expect((await redeemPairing(db, limiter, { ...browser, code })).ok).toBe(true)
  expect(await redeemPairing(db, limiter, { ...browser, code })).toEqual({
    ok: false,
    error: "pairing_invalid",
  })
  const made = await db.query(
    `SELECT count(*)::int AS n FROM access_credentials c
     JOIN access_pairings p ON p.used_by = c.id WHERE p.id = $1`,
    [id],
  )
  expect(made).toEqual([{ n: 1 }])
})

test("an ended code, a device code redeemed as a runner and a wrong code fail the same way", async () => {
  const limiter = createRedeemLimiter()
  const invalid = { ok: false, error: "pairing_invalid" } as const
  const ended = await createPairing(db, {
    kind: "device",
    createdBy: null,
    now: start,
  })
  expect(
    await redeemPairing(db, limiter, {
      ...browser,
      code: ended.code,
      now: at(PAIRING_LIFETIME_MS),
    }),
  ).toEqual(invalid)
  const device = await createPairing(db, { kind: "device", createdBy: null })
  expect(
    await redeemPairing(db, limiter, {
      kind: "runner",
      runner: { id: "mac-wrong-kind", name: "Office Mac" },
      code: device.code,
    }),
  ).toEqual(invalid)
  expect(
    await redeemPairing(db, limiter, { ...browser, code: "0000-0000-0000" }),
  ).toEqual(invalid)
  // The device code still works as a device: the failures used nothing.
  expect(
    (await redeemPairing(db, limiter, { ...browser, code: device.code })).ok,
  ).toBe(true)
})

test("a credential with no use for 30 days still works", async () => {
  const unused = await pair(browser, start)
  expect(
    await checkCredential(db, unused, { now: at(CREDENTIAL_IDLE_LIMIT_MS) }),
  ).toBeNull()

  // A use moves the 30 days on.
  const used = await pair(browser, start)
  expect(await checkCredential(db, used, { now: at(29 * day) })).not.toBeNull()
  expect(await checkCredential(db, used, { now: at(58 * day) })).not.toBeNull()
  expect(
    await checkCredential(db, used, {
      now: at(58 * day + CREDENTIAL_IDLE_LIMIT_MS),
    }),
  ).toBeNull()
})

test("the check reads one row by the digest index, and writes the last use at most one time a minute", async () => {
  const secret = await pair(browser, start)
  const lastUse = async () =>
    db.query<{ last_used_at: Date; last_address: string }>(
      "SELECT last_used_at, last_address FROM access_credentials WHERE digest = $1",
      [secretDigest(secret)],
    )

  await checkCredential(db, secret, { now: at(0), address: "192.0.2.1" })
  expect(await lastUse()).toEqual([
    { last_used_at: at(0), last_address: "192.0.2.1" },
  ])

  const query = spyOn(db.pool, "query")
  const checked = await checkCredential(db, secret, {
    now: at(30 * 1000),
    address: "192.0.2.2",
  })
  // Drizzle sends a query config object with the SQL in `text`.
  const statements = query.mock.calls.map((call: unknown[]) => {
    const [sent] = call
    return typeof sent === "string"
      ? sent
      : String((sent as { text?: unknown }).text)
  })
  query.mockRestore()
  expect(checked).not.toBeNull()
  expect(await lastUse()).toEqual([
    { last_used_at: at(0), last_address: "192.0.2.1" },
  ])
  expect(statements).toHaveLength(1)
  // The plan of that one read uses the unique index of the digest. With seq
  // scans off, a query that no index serves still plans a seq scan.
  const [read = ""] = statements
  const client = await db.pool.connect()
  let plan: string[]
  try {
    await client.query("SET enable_seqscan = off")
    const result = await client.query<{ "QUERY PLAN": string }>(
      `EXPLAIN ${read}`,
      [secretDigest(secret)],
    )
    plan = result.rows.map((row) => row["QUERY PLAN"])
  } finally {
    // The setting must not stay on a pooled client.
    client.release(true)
  }
  expect(plan.join("\n")).toContain("access_credentials_digest_key")

  await checkCredential(db, secret, {
    now: at(minute + 1),
    address: "192.0.2.2",
  })
  expect(await lastUse()).toEqual([
    { last_used_at: at(minute + 1), last_address: "192.0.2.2" },
  ])
})

test("a second pairing of the same runner leaves the first runner credential working", async () => {
  const runner = {
    kind: "runner",
    runner: { id: "mac-studio-1", name: "Studio" },
  } as const
  const first = await pair(runner)
  const second = await pair(runner)
  expect(await checkCredential(db, first, { now: start })).toBeNull()
  expect(await checkCredential(db, second, { now: start })).toMatchObject({
    kind: "runner",
    runnerId: "mac-studio-1",
  })
  expect(
    await db.query(
      "SELECT count(*)::int AS n FROM access_credentials WHERE runner_id = $1",
      ["mac-studio-1"],
    ),
  ).toEqual([{ n: 1 }])
})

test("a code typed in lower case with dashes and an O for a zero does not redeem", async () => {
  expect(readPairingCode(" k7m2-9qxa-p4tb ")).toBe("K7M29QXAP4TB")
  expect(readPairingCode("OoIi Ll23 4567")).toBe("001111234567")
  expect(readPairingCode("K7M2-9QXA-P4TU")).toBeNull()
  expect(readPairingCode("K7M2-9QXA-P4T")).toBeNull()
  expect(readPairingCode("K7M2-9QXA-P4TBB")).toBeNull()

  const { code } = await createPairing(db, { kind: "device", createdBy: null })
  const typed = formatPairingCode(code)
    .toLowerCase()
    .replaceAll("0", "O")
    .replaceAll("1", "l")
  const result = await redeemPairing(db, createRedeemLimiter(), {
    ...browser,
    code: typed,
  })
  expect(result.ok).toBe(true)
})

test("after 10 failed redeems in a minute a good code fails with pairing_limit until the minute passes", async () => {
  const limiter = createRedeemLimiter()
  for (let i = 0; i < 10; i++) {
    expect(
      await redeemPairing(db, limiter, {
        ...browser,
        code: "ZZZZ-ZZZZ-ZZZZ",
        now: at(i * 1000),
      }),
    ).toEqual({ ok: false, error: "pairing_invalid" })
  }
  const { code } = await createPairing(db, {
    kind: "device",
    createdBy: null,
    now: at(10 * 1000),
  })
  expect(
    await redeemPairing(db, limiter, { ...browser, code, now: at(59 * 1000) }),
  ).toEqual({ ok: false, error: "pairing_limit" })
  expect(
    (await redeemPairing(db, limiter, { ...browser, code, now: at(minute) }))
      .ok,
  ).toBe(true)
})

test("20 wrong codes sent at one time pass the limit of 10 failed redeems", async () => {
  const limiter = createRedeemLimiter()
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      redeemPairing(db, limiter, { ...browser, code: "ZZZZ-ZZZZ-ZZZZ" }),
    ),
  )
  const errors = results.map((result) => (result.ok ? "ok" : result.error))
  expect(errors.filter((error) => error === "pairing_invalid")).toHaveLength(10)
  expect(errors.filter((error) => error === "pairing_limit")).toHaveLength(10)
})

test("two redeems at one time for one runner fail with a duplicate key", async () => {
  const runner = {
    kind: "runner",
    runner: { id: "mac-race-1", name: "Race" },
  } as const
  const secrets = await Promise.all([pair(runner), pair(runner)])
  const working = []
  for (const secret of secrets) {
    if (await checkCredential(db, secret, { now: start })) working.push(secret)
  }
  expect(working).toHaveLength(1)
  expect(
    await db.query(
      "SELECT count(*)::int AS n FROM access_credentials WHERE runner_id = $1",
      ["mac-race-1"],
    ),
  ).toEqual([{ n: 1 }])
})

test("the hub id stays the same across a restart of the service", async () => {
  const id = await ensureHubId(db)
  await migrate(postgres.url)
  const restarted = createDb(postgres.url)
  try {
    expect(await ensureHubId(restarted)).toBe(id)
    expect(
      await restarted.query("SELECT count(*)::int AS n FROM hub_identity"),
    ).toEqual([{ n: 1 }])
  } finally {
    await restarted.close()
  }
})
