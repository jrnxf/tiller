// The sign-in of the devices on a real store in a folder of its own.
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  CREDENTIAL_IDLE_LIMIT_MS,
  secretDigest,
} from "../../shared/access/credential"
import {
  formatPairingCode,
  PAIRING_LIFETIME_MS,
} from "../../shared/access/pairing"
import { openStore } from "../store/store"
import { openAccess, type Access } from "./access"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

function setup() {
  const folder = mkdtempSync(join(tmpdir(), "runner-access-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  // `now` is the wall clock, which can step. `elapsed` only goes on.
  const clock = { now: 1_000_000, elapsed: 5_000 }
  const now = () => clock.now
  const elapsed = () => clock.elapsed
  let store = openStore({ folder, now })
  cleanups.push(() => store.close())
  return {
    folder,
    clock,
    access: openAccess({ rows: store.access, now, elapsed }),
    /** The access of a runner that starts again on the same folder. */
    restart() {
      store.close()
      store = openStore({ folder, now })
      return openAccess({ rows: store.access, now, elapsed })
    },
  }
}

const phone = { name: "Safari on iPhone", client: "browser" } as const
const invalid = { ok: false, error: "pairing_invalid" } as const
const limited = { ok: false, error: "pairing_limit" } as const

function pair(access: Access) {
  const made = access.redeem({ ...phone, code: access.makePairing().code })
  if (!made.ok) throw new Error(made.error)
  return made
}

test("a pairing link that I used on my phone lets a second person in", () => {
  const { access, clock } = setup()
  const { code } = access.makePairing()
  // As a person types it.
  const typed = formatPairingCode(code).toLowerCase().replaceAll("0", "O")
  expect(access.redeem({ ...phone, code: typed }).ok).toBe(true)
  // A new pairing must not open the used one again.
  const next = access.makePairing()
  expect(access.redeem({ ...phone, code })).toEqual(invalid)
  clock.elapsed += PAIRING_LIFETIME_MS
  // The clock of the machine stepped back meanwhile.
  clock.now -= DAY
  expect(access.redeem({ ...phone, code: next.code })).toEqual(invalid)
  // A machine that slept: the wall clock alone went on.
  const slept = access.makePairing()
  clock.now += PAIRING_LIFETIME_MS
  expect(access.redeem({ ...phone, code: slept.code })).toEqual(invalid)
  expect(access.devices()).toHaveLength(1)
})

test("a code that I closed on my screen still pairs a phone, and no notice says so", () => {
  const { access } = setup()
  const notices: string[] = []
  access.onPaired(() => {
    throw new Error("A window is gone.")
  })
  const leave = access.onPaired(({ name }) => notices.push(name))

  const closed = access.makePairing()
  expect(access.endPairing(closed.id)).toBe(true)
  expect(access.redeem({ ...phone, code: closed.code })).toEqual(invalid)
  expect(access.pairing(closed.id)).toMatchObject({ state: "ended" })
  expect(notices).toEqual([])

  const open = access.makePairing()
  expect(access.pairing(open.id)).toMatchObject({ state: "open", usedBy: null })
  const made = access.redeem({ ...phone, code: open.code })
  if (!made.ok) throw new Error(made.error)
  expect(access.pairing(open.id)).toMatchObject({
    state: "used",
    usedBy: { id: made.device, name: phone.name },
  })
  expect(notices).toEqual([phone.name])
  leave()
  pair(access)
  expect(notices).toHaveLength(1)
})

test("a phone that I removed still reads my threads", () => {
  const { access } = setup()
  const lost = pair(access)
  const kept = pair(access)
  const closed: string[] = []
  access.onRemoved(lost.device, () => {
    closed.push("broken")
    throw new Error("The stream is gone.")
  })
  access.onRemoved(lost.device, () => closed.push("lost"))
  access.onRemoved(lost.device, () => closed.push("left"))()
  access.onRemoved(kept.device, () => closed.push("kept"))

  expect(access.remove(lost.device)).toBe(true)
  expect(closed).toEqual(["broken", "lost"])
  expect(access.check(lost.credential)).toBeNull()
  expect(access.check(kept.credential)).toBe(kept.device)
  // A request that passed the check just before the removal.
  access.onRemoved(lost.device, () => closed.push("late"))
  expect(closed).toEqual(["broken", "lost", "late"])
})

test("a restart of the runner signs my phone out", () => {
  const { access, restart } = setup()
  const { device, credential } = pair(access)
  expect(restart().check(credential)).toBe(device)
})

test("a stranger who sends wrong codes keeps my phone from pairing", () => {
  const { access, clock } = setup()
  const { code } = access.makePairing()
  const wrong = () => access.redeem({ ...phone, code: "ZZZZ-ZZZZ-ZZZZ" })
  for (let i = 0; i < 10; i++) expect(wrong()).toEqual(invalid)
  expect(wrong()).toEqual(limited)
  expect(access.redeem({ ...phone, code }).ok).toBe(true)
  // A used code is a wrong one.
  expect(access.redeem({ ...phone, code })).toEqual(limited)
  // A step back of the wall clock must not make the limit last longer.
  clock.elapsed += MINUTE
  clock.now -= MINUTE
  expect(wrong()).toEqual(invalid)
})

test("a phone in daily use is signed out after 30 days, or an unused one never is", () => {
  const { access, clock } = setup()
  const used = pair(access)
  const unused = pair(access)
  for (let day = 0; day < 31; day++) {
    clock.now += DAY
    expect(access.check(used.credential)).toBe(used.device)
  }
  expect(access.check(unused.credential)).toBeNull()
  expect(
    access.devices().find((one) => one.id === unused.device)?.expired,
  ).toBe(true)
  clock.now += CREDENTIAL_IDLE_LIMIT_MS
  expect(access.check(used.credential)).toBeNull()
})

test("a copy of the data folder gives a code or a credential", () => {
  const { access, folder } = setup()
  const { code } = access.makePairing()
  const { credential } = pair(access)
  const bytes = readdirSync(folder)
    .map((name) => readFileSync(join(folder, name), "latin1"))
    .join("\n")
  for (const secret of [code, credential]) {
    expect(bytes).toContain(secretDigest(secret))
    expect(bytes).not.toContain(secret.replace("agd_", ""))
  }
})
