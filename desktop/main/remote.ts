// A machine over SSH (desktop shell spec 5.26, issue 19): the calls of the
// Machines screen. The app probes the host, lets ssh store its host key
// after the owner compares it, installs the runner of its own version,
// starts it with `start --json` and keeps the machine with the last result.
// It keeps one connection to the runner of each machine (remote/tunnel.ts),
// from the start of the app or an add to a removal or the quit.

import { STOP_WAIT_MS } from "@jrnxf/tiller/runner/launchd"
import { app, dialog, powerMonitor, type MessageBoxOptions } from "electron"
import { randomUUID } from "node:crypto"
import { join } from "node:path"

import {
  channelOf,
  type RemoteAddResult,
  type RemoteFault,
  type RemoteMachine,
  type RemoteProbe,
  type RemoteHostKey,
  type RemoteRemoveResult,
  type RemoteStep,
  type RemoteStepName,
  type RemoteTrustResult,
} from "../contract"
import { remoteBridge, runnerSocket } from "./bridge"
import { type Feature, type ShellContext } from "./feature"
import { fault, lastLine, scriptFault, sshFault } from "./remote/faults"
import { runnerIdHere, shareHome, tidyPage } from "./remote/home"
import {
  assetOf,
  installScript,
  missingTool,
  parseProbe,
  parseScript,
  PROBE_SCRIPT,
  removeScript,
  SCRIPT_COMMAND,
  startScript,
  stopScript,
  versionOf,
  type Probe,
} from "./remote/install"
import {
  duplicateFault,
  MACHINES_FILE,
  readMachines,
  savedMachines,
  withMachine,
  writeMachines,
} from "./remote/machines"
import { endSsh, refuseHost, runSsh, SSH, type SshResult } from "./remote/ssh"
import { fingerprintShaped, readHostKey, trustHostKey } from "./remote/trust"
import { machineLinks, type MachineLinks } from "./remote/tunnel"
import { shellRunnerWatch } from "./runner"

// The build (desktop/build.ts) sets it from the package.json of the repository.
declare const TILLER_VERSION: string

/** The ssh `ConnectTimeout` of 10s, plus 5s for the script on the host. */
const CONNECT_MARGIN_MS = 15_000

/**
 * How long "Remove from this Mac" waits for a stop before it forgets. It
 * covers the whole wait of `stop` on the host, so a host that answers is
 * never forgotten while its runner still stops.
 */
const FORGET_STOP_MS = STOP_WAIT_MS + CONNECT_MARGIN_MS

/**
 * How long the install may take. The Mac binary is 225MB (measured, runner
 * issue 36): at 2.5 Mbit/s its download takes about 12m, far past the 120s
 * of a plain ssh call.
 */
const INSTALL_TIMEOUT_MS = 15 * 60_000

/** The ssh program. Only a hidden check may point it at a fake one. */
function sshOf(context: ShellContext): string {
  const fake = process.env.TILLER_DESKTOP_SSH
  return context.hidden && fake !== undefined ? fake : SSH
}

export type RemoteDeps = {
  folder: string
  ssh: string
  version: string
  /** The socket of the runner of this Mac. */
  socket: string
  emit: (step: RemoteStep) => void
  now?: () => number
}

const BROKEN_FILE = `The app cannot read its list of machines, so it changes nothing. Repair or delete ${MACHINES_FILE} in the data folder of the app.`

const GONE = fault("other", "connect", "This Mac does not know the machine.")

/** One write of the list at a time, so two calls never lose a change. */
let writing: Promise<unknown> = Promise.resolve()

function update(
  folder: string,
  change: (machines: RemoteMachine[]) => RemoteMachine[],
) {
  const next = writing.then(async () => {
    const machines = savedMachines(folder)
    if (machines === null) throw new Error(BROKEN_FILE)
    await writeMachines(folder, change(machines))
  })
  writing = next.catch(() => undefined)
  return next
}

type ProbeResult =
  | { ok: true; probe: RemoteProbe; raw: Probe }
  | { ok: false; fault: RemoteFault; key: RemoteHostKey | null }

async function probe(deps: RemoteDeps, host: string): Promise<ProbeResult> {
  const refused = refuseHost(host)
  if (refused !== null) {
    return {
      ok: false,
      fault: fault("unreachable", "connect", refused),
      key: null,
    }
  }
  const step = (name: RemoteStepName, state: RemoteStep["state"]) =>
    deps.emit({ host, step: name, state })
  step("connect", "running")
  const result = await runSsh({
    ssh: deps.ssh,
    host,
    command: SCRIPT_COMMAND,
    input: PROBE_SCRIPT,
    timeoutMs: 30_000,
  })
  if (result.fault !== null) {
    step("connect", "failed")
    let key = null
    if (result.fault.kind === "unknown-key") {
      const read = await readHostKey({
        ssh: deps.ssh,
        host,
        folder: join(deps.folder, "remote"),
      })
      if (read.ok) key = read.key
    }
    return { ok: false, fault: sshFault(result.fault, "connect"), key }
  }
  step("connect", "done")
  step("check", "running")
  const found = parseProbe(result.stdout)
  if (found === null) {
    step("check", "failed")
    return {
      ok: false,
      fault: fault(
        "unsupported",
        "check",
        "The host did not say its system.",
        lastLine(result.stderr),
      ),
      key: null,
    }
  }
  const asset = assetOf(found)
  const missing = missingTool(found)
  if ("refused" in asset || missing !== null) {
    step("check", "failed")
    const message = "refused" in asset ? asset.refused : (missing ?? "")
    return {
      ok: false,
      fault: fault("unsupported", "check", message),
      key: null,
    }
  }
  const shown: RemoteProbe = {
    os: found.os,
    cpu: found.cpu,
    asset: asset.asset,
    agents: found.agents,
    stopsAtLogout: found.stopsAtLogout,
  }
  deps.emit({ host, step: "check", state: "done", probe: shown })
  return { ok: true, probe: shown, raw: found }
}

/**
 * The machine after a start. `version` is the one that the call ran. A
 * runner of another binary keeps serving (runner spec 5.19): the card shows
 * its version when it runs from the versions folder, else it counts as a
 * runner that the app did not start. Such a runner keeps the version that the
 * app installed, which Reconnect starts, and the card does not show it.
 */
function machineOf(
  deps: RemoteDeps,
  version: string,
  base: {
    id: string
    host: string
    os: string
    cpu: string
    agents: string[]
    stopsAtLogout: boolean
    logoutScope: RemoteMachine["logoutScope"]
    atReboot: RemoteMachine["atReboot"]
    lostEnv: string[]
    pushKey: RemoteMachine["pushKey"]
    homeVersion: RemoteMachine["homeVersion"]
    runnerId: RemoteMachine["runnerId"]
    name: RemoteMachine["name"]
  },
  result: SshResult,
  failed: RemoteFault | null,
): RemoteMachine {
  const output = parseScript(result.stdout)
  const start = output.start
  const up = failed === null && start?.status === "up"
  if (output.scope === "none") {
    // Linger is on, but the runner started in the session scope.
    console.warn(
      `${base.host}: the user manager did not answer, so the runner is not in a user scope: ${output.scopeError ?? "it printed no error"}`,
    )
  }
  const down = start?.status === "down" ? start : null
  const stale = up && start.stale
  const staleVersion =
    stale && start.binary !== null ? versionOf(start.binary) : null
  let managed: RemoteMachine["managed"] = up ? start.managed : null
  if (stale && staleVersion === null) managed = "other"
  return {
    ...base,
    version: staleVersion ?? version,
    // A machine that is off keeps its threads in the list.
    runnerId: up ? start.id : base.runnerId,
    // Only a start that started the runner says where it runs. A runner that
    // ran already stays where an earlier start put it.
    logoutScope:
      start?.status !== "up" || !start.started
        ? base.logoutScope
        : output.scope === "kept" || output.scope === "no-linger"
          ? output.scope
          : null,
    state: up ? "up" : "down",
    managed,
    atReboot: up ? start.atReboot : base.atReboot,
    lostEnv: up ? start.lostEnv : base.lostEnv,
    fault:
      failed ??
      (down === null ? null : fault("start", "start", down.error, down.reason)),
    checkedAt: (deps.now ?? Date.now)(),
  }
}

/** The card after a save, and why it could not have its runner. */
type Saved = { machine: RemoteMachine | null; fault: RemoteFault | null }

/**
 * A card whose host reported a runner that it cannot have. It keeps the runner
 * that it had, when that is another one.
 */
const refusedCard = (
  card: RemoteMachine,
  runnerId: string | null,
  why: RemoteFault,
  now = Date.now,
): RemoteMachine => ({
  ...card,
  runnerId: card.runnerId === runnerId ? null : card.runnerId,
  state: card.state === "removed" ? "removed" : "down",
  managed: null,
  fault: why,
  checkedAt: now(),
})

/**
 * Gives the runner that answered on a connection to its card, or says why the
 * card cannot have it. The check and the save are one step of the list, so
 * two connections never take one runner.
 */
export async function claimRunner(
  deps: Pick<RemoteDeps, "folder" | "socket">,
  id: string,
  runner: { runnerId: string; name: string },
): Promise<RemoteFault | null> {
  const verdict: { fault: RemoteFault | null } = { fault: null }
  try {
    const here = await runnerIdHere(deps.socket)
    await update(deps.folder, (machines) => {
      const card = machines.find((item) => item.id === id)
      if (card === undefined || card.state === "removed") {
        verdict.fault = GONE
        return machines
      }
      const next = { ...card, ...runner }
      verdict.fault = duplicateFault(machines, next, here)
      const saved: RemoteMachine =
        verdict.fault === null
          ? { ...next, state: "up", fault: null, checkedAt: Date.now() }
          : refusedCard(card, runner.runnerId, verdict.fault)
      return machines.map((item) => (item === card ? saved : item))
    })
    return verdict.fault
  } catch (error) {
    return fault(
      "other",
      "connect",
      "The app could not save the machine.",
      error instanceof Error ? error.message : String(error),
    )
  }
}

/**
 * Saves the machine, and tells it of this Mac when its runner is up. A try
 * that fails keeps what an earlier one reached.
 *
 * The card comes first. The app can quit in the middle, and a host with no
 * card would keep the push key of this Mac with nobody who knows.
 */
async function saveMachine(
  deps: RemoteDeps,
  installed: string,
  started: RemoteMachine,
  result: SshResult,
): Promise<Saved> {
  const { folder, socket, ssh } = deps
  const start = parseScript(result.stdout).start
  const tells =
    started.state === "up" && start?.status === "up" && start.takesHome
  const machine = tells ? { ...started, homeVersion: installed } : started
  const here = machine.state === "up" ? await runnerIdHere(socket) : null
  const saved: Saved = { machine, fault: null }
  await update(folder, (machines) => {
    if (machine.state === "up")
      saved.fault = duplicateFault(machines, machine, here)
    if (saved.fault === null) return withMachine(machines, machine)
    const card = machines.find((item) => item.id === machine.id)
    saved.machine =
      card === undefined
        ? null
        : refusedCard(card, machine.runnerId, saved.fault, deps.now)
    return machines.map((item) =>
      item === card && saved.machine !== null ? saved.machine : item,
    )
  })
  // Another card has this runner, so this one tells it nothing.
  if (saved.fault !== null) return saved
  const pushKey = tells
    ? await shareHome({ socket, ssh, machine, version: installed })
    : null
  if (pushKey !== null) await patchMachine(folder, machine.id, { pushKey })
  await tidyPage(socket, folder)
  return {
    machine: pushKey === null ? machine : { ...machine, pushKey },
    fault: null,
  }
}

/** Changes a card. One that the owner removed in the meantime stays so. */
const patchMachine = (
  folder: string,
  id: string,
  patch: Partial<RemoteMachine>,
) =>
  update(folder, (machines) =>
    machines.map((item) =>
      item.id === id && item.state !== "removed" ? { ...item, ...patch } : item,
    ),
  )

export async function addMachine(
  deps: RemoteDeps,
  host: string,
): Promise<RemoteAddResult> {
  const saved = savedMachines(deps.folder)
  if (saved === null) {
    const broken = fault("other", "connect", BROKEN_FILE)
    return { ok: false, fault: broken, machine: null, key: null }
  }
  const known = saved.find((item) => item.host === host) ?? null
  const probed = await probe(deps, host)
  if (!probed.ok)
    return { ok: false, fault: probed.fault, machine: known, key: probed.key }
  const found = probed.raw
  const step = (name: RemoteStepName, state: RemoteStep["state"]) =>
    deps.emit({ host, step: name, state })
  let current: RemoteStepName = "download"
  step("download", "running")
  const result = await runSsh({
    ssh: deps.ssh,
    host,
    command: SCRIPT_COMMAND,
    input: installScript({
      version: deps.version,
      asset: probed.probe.asset,
      download: found.download ?? "curl",
      sum: found.sum ?? "sha256sum",
    }),
    timeoutMs: INSTALL_TIMEOUT_MS,
    onLine: (line) => {
      if (line === "step start") {
        step("download", "done")
        current = "start"
        step("start", "running")
      }
    },
  })
  let failed = scriptFault(result, current)
  const start = parseScript(result.stdout).start
  if (failed === null && start === null) {
    failed = fault(
      "start",
      "start",
      "The runner printed no start line.",
      lastLine(result.stderr),
    )
  }
  if (failed === null && start?.status === "down") {
    failed = fault("start", "start", start.error, start.reason)
  }
  // A failed first add keeps no card. A failed reinstall keeps the card with the fault.
  if (failed !== null && known === null) {
    step(current, "failed")
    return { ok: false, fault: failed, machine: null, key: null }
  }
  const started = machineOf(
    deps,
    deps.version,
    {
      id: known?.id ?? randomUUID(),
      host,
      os: probed.probe.os,
      cpu: probed.probe.cpu,
      agents: probed.probe.agents,
      stopsAtLogout: probed.probe.stopsAtLogout,
      logoutScope: known?.logoutScope ?? null,
      atReboot: known?.atReboot ?? null,
      lostEnv: known?.lostEnv ?? [],
      pushKey: known?.pushKey ?? null,
      homeVersion: known?.homeVersion ?? null,
      runnerId: known?.runnerId ?? null,
      name: known?.name ?? null,
    },
    result,
    failed,
  )
  const kept = await saveMachine(deps, deps.version, started, result)
  const { machine } = kept
  const why = failed ?? kept.fault
  step(current, why === null ? "done" : "failed")
  return why === null && machine !== null
    ? { ok: true, machine }
    : { ok: false, fault: why ?? GONE, machine, key: null }
}

export async function reconnectMachine(
  deps: RemoteDeps,
  id: string,
): Promise<RemoteAddResult> {
  const known = readMachines(deps.folder).find((item) => item.id === id)
  if (known === undefined) {
    return {
      ok: false,
      fault: GONE,
      machine: null,
      key: null,
    }
  }
  deps.emit({ host: known.host, step: "start", state: "running" })
  const result = await runSsh({
    ssh: deps.ssh,
    host: known.host,
    command: SCRIPT_COMMAND,
    input: startScript(known.version),
    timeoutMs: 60_000,
  })
  const failed =
    result.fault !== null
      ? sshFault(result.fault, "connect")
      : scriptFault(result, "start")
  const started = machineOf(deps, known.version, known, result, failed)
  const kept = await saveMachine(deps, known.version, started, result)
  const { machine } = kept
  deps.emit({
    host: known.host,
    step: "start",
    state: machine?.state === "up" ? "done" : "failed",
  })
  return machine !== null && machine.fault === null
    ? { ok: true, machine }
    : {
        ok: false,
        fault: kept.fault ?? machine?.fault ?? GONE,
        machine,
        key: null,
      }
}

export async function removeMachine(
  deps: RemoteDeps,
  id: string,
  what: "mac" | "runner",
): Promise<RemoteRemoveResult> {
  const known = readMachines(deps.folder).find((item) => item.id === id)
  if (known === undefined) return { ok: true, left: [] }
  const { homeVersion, host } = known
  const mac = what === "mac"
  const result = await runSsh({
    ssh: deps.ssh,
    host,
    command: SCRIPT_COMMAND,
    input: mac ? stopScript(homeVersion) : removeScript(homeVersion),
    ...(mac ? { timeoutMs: FORGET_STOP_MS } : {}),
  })
  // Also of a call that failed after it.
  const { fail, leftHome } = parseScript(result.stdout)
  const failed = mac
    ? // As it can: an unreachable host is still forgotten. A host that answers
      // and does not stop its runner keeps the machine, so the owner learns
      // that a runner still runs there.
      result.fault === null && fail?.kind === "stop"
      ? fault("stop", "start", fail.text)
      : null
    : (scriptFault(result, "start") ??
      (/^removed$/m.test(result.stdout)
        ? null
        : fault(
            "stop",
            "start",
            "The host did not remove the runner.",
            lastLine(result.stderr),
          )))
  const forgot = leftHome ? { pushKey: null, homeVersion: null } : {}
  if (failed !== null) {
    // The runner there stays, and Reconnect tells it of this Mac again.
    if (leftHome) await patchMachine(deps.folder, id, forgot)
    return { ok: false, fault: failed }
  }
  await update(deps.folder, (machines) =>
    mac
      ? machines.filter((item) => item.id !== id)
      : withMachine(machines, {
          ...known,
          state: "removed",
          runnerId: null,
          managed: null,
          atReboot: null,
          lostEnv: [],
          pushKey: null,
          ...forgot,
          fault: null,
          checkedAt: (deps.now ?? Date.now)(),
        }),
  )
  const left: string[] = []
  if (homeVersion !== null && !leftHome) left.push(keyStays(host))
  if (!(await tidyPage(deps.socket, deps.folder))) left.push(pageStays(host))
  return { ok: true, left }
}

const keyStays = (host: string) =>
  `The runner on ${host} did not confirm that it forgot the push key of this Mac, so ${host} may still send notifications to your phone. If you do not trust that host, delete push-keys.json in the data folder of the runner on this Mac and restart the runner. Then open tiller on each phone, and reconnect each other machine.`

const pageStays = (host: string) =>
  `The page of this Mac may still read ${host}, because the runner on this Mac did not answer. The app tries again when that runner answers.`

function depsOf(context: ShellContext): RemoteDeps {
  return {
    folder: context.dataDir,
    ssh: sshOf(context),
    version: TILLER_VERSION,
    socket: runnerSocket(),
    emit: (step) => {
      context.window()?.webContents.send(channelOf("onRemoteAddStep"), step)
    },
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

const badArgument = (step: RemoteStepName): RemoteFault =>
  fault("other", step, "The call has a wrong argument.")

/** The connections of the app. None before its start. */
let links: MachineLinks | null = null

/** The bridge to the added machines, for the scheme (shell.ts). */
export const shellRemoteBridge = remoteBridge(
  (runnerId) => links?.at(runnerId) ?? null,
)

function openLinks(context: ShellContext): void {
  const opened = machineLinks({
    ssh: sshOf(context),
    changed: () =>
      context
        .window()
        ?.webContents.send(channelOf("onRemoteLinks"), opened.list()),
    claim: (id, runner) =>
      claimRunner(
        { folder: context.dataDir, socket: runnerSocket() },
        id,
        runner,
      ),
  })
  links = opened
  for (const machine of readMachines(context.dataDir))
    if (machine.state !== "removed") opened.open(machine)
  // A key agent can be locked until the owner unlocks this Mac.
  powerMonitor.on("resume", () => opened.wake())
  powerMonitor.on("unlock-screen", () => opened.wake())
  // The last event of each quit, `app.exit` too.
  app.on("quit", () => {
    opened.end()
    endSsh()
  })
}

/**
 * Runs a call with the connection of its card closed, and opens it after. So
 * no try of the connection starts the runner while the call starts, replaces
 * or stops it. A call that failed keeps the card, and then its connection.
 */
async function withClosed<T>(
  context: ShellContext,
  its: (card: RemoteMachine) => boolean,
  call: () => Promise<T>,
): Promise<T> {
  const card = () => readMachines(context.dataDir).find(its)
  const before = card()
  if (before !== undefined) links?.hold(before.id)
  try {
    return await call()
  } finally {
    const after = card()
    if (after !== undefined && after.state !== "removed") links?.open(after)
    else if (before !== undefined) links?.close(before.id)
  }
}

/**
 * The runner of this Mac answers. While it was off, a machine could take its
 * id, so such a machine connects again and is refused.
 */
export async function recheckHere(
  { folder, socket }: { folder: string; socket: string },
  its: Pick<MachineLinks, "at" | "open">,
): Promise<void> {
  const here = await runnerIdHere(socket)
  if (here === null || its.at(here) === null) return
  for (const card of readMachines(folder))
    if (card.runnerId === here && card.state !== "removed") its.open(card)
}

export const remoteFeature: Feature = {
  name: "remote",
  start(context) {
    openLinks(context)
    shellRunnerWatch.onUp(() => {
      void tidyPage(runnerSocket(), context.dataDir)
      if (links !== null)
        void recheckHere(
          { folder: context.dataDir, socket: runnerSocket() },
          links,
        )
    })
  },
  handlers: {
    remoteMachines: (context) => readMachines(context.dataDir),
    remoteLinks: () => links?.list() ?? [],
    trustRemoteHost: async (
      context,
      host,
      fingerprint,
    ): Promise<RemoteTrustResult> => {
      const value = text(host)
      const key = text(fingerprint)
      if (value === null || key === null)
        return { ok: false, fault: badArgument("connect") }
      const refused = refuseHost(value)
      if (refused !== null)
        return { ok: false, fault: fault("unreachable", "connect", refused) }
      // The page sends the key, so the dialog shows only a key of the shape
      // that ssh shows.
      if (!fingerprintShaped(key)) {
        return {
          ok: false,
          fault: fault(
            "unknown-key",
            "connect",
            "The fingerprint has a wrong shape.",
          ),
        }
      }
      // The owner says yes in a dialog of the system, which a page cannot
      // answer for them.
      const options: MessageBoxOptions = {
        type: "question",
        message: `Trust the host key of ${value}?`,
        detail: `${key}\n\nssh stores the key only if the host still shows this fingerprint.`,
        buttons: ["Cancel", "Trust and connect"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      }
      const window = context.window()
      const answer =
        window === null
          ? await dialog.showMessageBox(options)
          : await dialog.showMessageBox(window, options)
      if (answer.response !== 1) {
        return {
          ok: false,
          fault: fault(
            "unknown-key",
            "connect",
            "You did not trust the host key, so ssh did not store it.",
          ),
        }
      }
      const result = await trustHostKey({
        ssh: sshOf(context),
        host: value,
        folder: join(context.dataDir, "remote"),
        fingerprint: key,
      })
      return result.ok
        ? result
        : { ok: false, fault: sshFault(result.fault, "connect") }
    },
    addRemoteMachine: (context, host) => {
      const value = text(host)
      if (value === null) {
        return Promise.resolve({
          ok: false,
          fault: badArgument("connect"),
          machine: null,
          key: null,
        })
      }
      return withClosed(
        context,
        (card) => card.host === value,
        () => addMachine(depsOf(context), value),
      )
    },
    reconnectRemoteMachine: (context, id) => {
      const value = text(id)
      if (value === null) {
        return Promise.resolve({
          ok: false,
          fault: badArgument("connect"),
          machine: null,
          key: null,
        })
      }
      return withClosed(
        context,
        (card) => card.id === value,
        () => reconnectMachine(depsOf(context), value),
      )
    },
    removeRemoteMachine: (context, id, what) => {
      const value = text(id)
      if (value === null || (what !== "mac" && what !== "runner")) {
        return Promise.resolve({ ok: false, fault: badArgument("start") })
      }
      return withClosed(
        context,
        (card) => card.id === value,
        () => removeMachine(depsOf(context), value, what),
      )
    },
  },
}
