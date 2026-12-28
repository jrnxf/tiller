// The service of a machine that the app added over SSH (no server spec 5.8),
// with a fake systemd in a temporary home folder. The real one ran in a
// container (`docs/specs/no-server/issues/16-*.md`).
import { afterAll, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { makeAddedUnit } from "../systemd/added"
import { makeUnit, UNIT_NAME } from "../systemd/unit"
import { handOverTo, startAddedService, type AtReboot } from "./added"

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A machine. `polkit`: a user may turn on linger for itself. */
function machine({ polkit }: { polkit: boolean }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "added-")))
  roots.push(root)
  const folder = join(root, "data")
  mkdirSync(folder)
  const binary = join(root, "versions", "1.0.0", "tiller-runner")
  const path = join(root, ".config", "systemd", "user", UNIT_NAME)
  const system = {
    polkit,
    linger: false,
    enabled: false,
    starts: true,
    calls: [] as string[],
  }
  const unit = makeAddedUnit({
    folder,
    logs: join(root, "logs"),
    binary,
    home: root,
    env: {},
    uid: 1000,
    sleep: async () => {},
    run: async ([name, ...args]) => {
      const call = args.filter((arg) => !arg.startsWith("--")).join(" ")
      system.calls.push(call)
      if (name === "loginctl") {
        if (call.startsWith("enable-linger")) system.linger = system.polkit
        return { status: 0, out: system.linger ? "yes\n" : "no\n" }
      }
      if (call.startsWith("show "))
        return { status: 0, out: existsSync(path) ? `${path}\n` : "" }
      if (call.startsWith("start "))
        return { status: existsSync(path) && system.starts ? 0 : 1, out: "" }
      if (call.startsWith("enable ")) system.enabled = existsSync(path)
      if (call.startsWith("disable ")) system.enabled = false
      if (call.startsWith("is-enabled "))
        return { status: system.enabled ? 0 : 1, out: "" }
      return { status: 0, out: "" }
    },
  })
  return { unit, path, folder, binary, system }
}

/** A plain runner on the machine, with no automation yet. */
function runner(unit: ReturnType<typeof machine>["unit"] | null) {
  const listeners = new Set<() => void>()
  const at = {
    active: false,
    busy: false,
    told: [] as AtReboot[],
    handedOver: 0,
  }
  const service = startAddedService({
    unit,
    inService: false,
    active: async () => at.active,
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    lost: async () => [],
    busy: () => at.busy,
    tell: (state) => at.told.push(state),
    handOver: () => (at.handedOver += 1),
    log: () => {},
    idleMs: 1,
  })
  const change = () => {
    for (const listener of listeners) listener()
  }
  return { at, service, change }
}

async function until(holds: () => boolean) {
  const end = performance.now() + 4_000
  while (!holds()) {
    if (performance.now() > end) throw new Error("It did not come true.")
    await Bun.sleep(2)
  }
}

test("my server restarted and my nightly automation never ran again: the first active automation makes the runner a service, and the restart waits for the work", async () => {
  const { unit, path, folder, binary, system } = machine({ polkit: true })
  const { at, service, change } = runner(unit)
  await service.ready
  // No automation: no trace of a service on the host of the owner. It only
  // asks whether systemd knows a unit of the name.
  expect(system.calls).toEqual([`show ${UNIT_NAME}`])

  at.busy = true
  at.active = true
  change()
  await until(() => at.told.length > 0)
  expect(at.told).toEqual(["starts"])
  // Enabled before the handover, so a reboot in a long turn counts too.
  expect(system).toMatchObject({ linger: true, enabled: true })
  const text = readFileSync(path, "utf8")
  expect(text).toContain(`Environment="TILLER_RUNNER_DATA=${folder}"\n`)
  // The binary in its versions folder: `stop` and an update find it there.
  mkdirSync(dirname(binary), { recursive: true })
  expect(text).toContain(`ExecStart="${binary}"\n`)

  await Bun.sleep(20)
  expect(at.handedOver).toBe(0)
  at.busy = false
  await until(() => at.handedOver > 0)
  expect(at.handedOver).toBe(1)
})

test("a machine that starts no service at boot keeps the plain process, and the app hears that the automations stop", async () => {
  // Bug: a service without linger dies at the last logout, where the plain
  // process lived on. And the app promised a reboot that it does not hold.
  const { unit, path, system } = machine({ polkit: false })
  const linux = runner(unit)
  // A Mac starts a launch agent only when somebody logs in at its screen.
  const mac = runner(null)
  for (const { at, service, change } of [linux, mac]) {
    await service.ready
    at.active = true
    change()
    await until(() => at.told.length > 0)
    await Bun.sleep(20)
    expect(at.told).toEqual(["stops"])
    expect(at.handedOver).toBe(0)
  }
  expect(existsSync(path)).toBe(false)
  expect(system.enabled).toBe(false)
})

test("a remove deletes the service of the runner, and never one that the owner installed", async () => {
  const { unit, path, folder, system } = machine({ polkit: true })
  expect(await unit.install()).toBe(true)
  await unit.remove()
  expect(existsSync(path)).toBe(false)
  expect(system.enabled).toBe(false)

  // `tiller-runner service install` of the owner, in the same data folder.
  const own = makeUnit("/opt/tiller-runner", folder, join(folder, "logs"))
  writeFileSync(path, own)
  system.calls = []
  expect(await unit.install()).toBe(false)
  expect(await unit.start()).toBe(false)
  await unit.remove()
  expect(readFileSync(path, "utf8")).toBe(own)
  expect(system.calls).toEqual([])
})

test("linger went off after the install: a start leaves no service that dies at the logout, so the caller starts a plain runner", async () => {
  // Bug: the app connected and said that all is well. The user manager ended
  // at the logout of that SSH session, and the runner and its turn with it.
  const { unit, path, system } = machine({ polkit: true })
  expect(await unit.install()).toBe(true)
  system.linger = false
  // The rules let the runner turn it on again.
  expect(await unit.start()).toBe(true)
  expect(system.linger).toBe(true)

  Object.assign(system, { linger: false, polkit: false })
  expect(await unit.start()).toBe(false)
  expect(existsSync(path)).toBe(false)
  expect(system.enabled).toBe(false)
})

test("a remove during the handover leaves no runner", async () => {
  // Bug: the handover found no service, started a plain runner from the
  // removed binary, and that runner installed the service again.
  const { unit, system } = machine({ polkit: true })
  let plain = 0
  const handOver = (cancelled = false) =>
    handOverTo(
      unit,
      () => cancelled,
      () => (plain += 1),
    )
  await unit.install()
  system.starts = false
  await handOver()
  expect(plain).toBe(1)

  // The stop of the app: a signal while the process stops for the handover.
  system.calls = []
  await handOver(true)
  expect(system.calls).toEqual([])
  await unit.remove()
  await handOver()
  expect(plain).toBe(1)
})
