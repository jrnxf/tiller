// A machine over SSH (desktop shell spec 5.26, issue 19): the calls of the
// Machines screen. The app probes the host, lets ssh store its host key
// after the owner compares it, installs the runner of its own version,
// starts it with `start --json` and keeps the machine with the last result.
// The tunnel to its socket and the pairing with the hub come later, so the
// card shows the result of the last connect.

import { STOP_WAIT_MS } from "@jrnxf/tiller/runner/launchd"
import { dialog, type MessageBoxOptions } from "electron"
import { randomUUID } from "node:crypto"
import { join } from "node:path"

import {
  channelOf,
  type RemoteAddResult,
  type RemoteFault,
  type RemoteFaultKind,
  type RemoteMachine,
  type RemoteProbe,
  type RemoteHostKey,
  type RemoteRemoveResult,
  type RemoteStep,
  type RemoteStepName,
  type RemoteTrustResult,
} from "../contract"
import { runnerSocket } from "./bridge"
import { type Feature, type ShellContext } from "./feature"
import { forgetHome, shareHome } from "./remote/home"
import {
  assetOf,
  installScript,
  missingTool,
  parseProbe,
  parseScript,
  PROBE_SCRIPT,
  REMOVE_SCRIPT,
  SCRIPT_COMMAND,
  startScript,
  STOP_SCRIPT,
  versionOf,
  type Probe,
} from "./remote/install"
import { readMachines, withMachine, writeMachines } from "./remote/machines"
import {
  refuseHost,
  runSsh,
  SSH,
  type SshFault,
  type SshResult,
} from "./remote/ssh"
import { fingerprintShaped, readHostKey, trustHostKey } from "./remote/trust"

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

const SSH_MESSAGES: Record<SshFault["kind"], string> = {
  "unknown-key": "This Mac does not know the host key.",
  "changed-key": "The host key differs from the one this Mac knows.",
  "no-sign-in": "No key of yours opens this host.",
  unreachable: "The host does not answer.",
}

function sshFault(fault: SshFault, step: RemoteStepName): RemoteFault {
  return {
    kind: fault.kind,
    step,
    message: SSH_MESSAGES[fault.kind],
    line: fault.line,
  }
}

function fault(
  kind: RemoteFaultKind,
  step: RemoteStepName,
  message: string,
  line: string | null = null,
): RemoteFault {
  return { kind, step, message, line }
}

function lastLine(text: string): string | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return lines.at(-1) ?? null
}

/** The fault of a script that ran over SSH, or null when it went well. */
function scriptFault(
  result: SshResult,
  step: RemoteStepName,
): RemoteFault | null {
  if (result.fault !== null) return sshFault(result.fault, step)
  const output = parseScript(result.stdout)
  if (output.fail !== null) {
    const kinds: RemoteFaultKind[] = [
      "no-release",
      "download",
      "checksum",
      "missing",
      "stop",
    ]
    const kind = kinds.find((item) => item === output.fail?.kind) ?? "other"
    return fault(kind, step, output.fail.text, null)
  }
  if (output.startError !== null)
    return fault("start", "start", output.startError)
  if (result.status !== 0) {
    return fault(
      "other",
      step,
      `The script on the host exited with status ${result.status ?? "none"}.`,
      lastLine(result.stderr),
    )
  }
  return null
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

/** One write of the list at a time, so two calls never lose a change. */
let writing: Promise<unknown> = Promise.resolve()

function update(
  folder: string,
  change: (machines: RemoteMachine[]) => RemoteMachine[],
) {
  const next = writing.then(async () => {
    await writeMachines(folder, change(readMachines(folder)))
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
    runnerId: up ? start.id : null,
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

/**
 * The machine after it learned of this Mac, when its runner is up. A try that
 * fails keeps what an earlier one reached.
 */
async function withHome(
  deps: RemoteDeps,
  installed: string,
  machine: RemoteMachine,
  result: SshResult,
): Promise<RemoteMachine> {
  const start = parseScript(result.stdout).start
  if (machine.state !== "up" || start?.status !== "up" || !start.takesHome) {
    return machine
  }
  const { ssh, socket } = deps
  const shared = await shareHome({ socket, ssh, machine, version: installed })
  return { ...machine, pushKey: shared ?? machine.pushKey }
}

export async function addMachine(
  deps: RemoteDeps,
  host: string,
): Promise<RemoteAddResult> {
  const known =
    readMachines(deps.folder).find((item) => item.host === host) ?? null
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
    },
    result,
    failed,
  )
  const machine = await withHome(deps, deps.version, started, result)
  step(current, failed === null ? "done" : "failed")
  await update(deps.folder, (machines) => withMachine(machines, machine))
  return failed === null
    ? { ok: true, machine }
    : { ok: false, fault: failed, machine, key: null }
}

export async function reconnectMachine(
  deps: RemoteDeps,
  id: string,
): Promise<RemoteAddResult> {
  const known = readMachines(deps.folder).find((item) => item.id === id)
  if (known === undefined) {
    return {
      ok: false,
      fault: fault("other", "connect", "This Mac does not know the machine."),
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
  const machine = await withHome(deps, known.version, started, result)
  deps.emit({
    host: known.host,
    step: "start",
    state: machine.state === "up" ? "done" : "failed",
  })
  await update(deps.folder, (machines) => withMachine(machines, machine))
  return machine.fault === null
    ? { ok: true, machine }
    : { ok: false, fault: machine.fault, machine, key: null }
}

export async function removeMachine(
  deps: RemoteDeps,
  id: string,
  what: "mac" | "runner",
): Promise<RemoteRemoveResult> {
  const known = readMachines(deps.folder).find((item) => item.id === id)
  if (known === undefined) return { ok: true }
  if (what === "mac") {
    // As it can: an unreachable host is still forgotten. A host that answers
    // and does not stop its runner keeps the machine, so the owner learns
    // that a runner still runs there.
    const stopped = await runSsh({
      ssh: deps.ssh,
      host: known.host,
      command: SCRIPT_COMMAND,
      input: STOP_SCRIPT,
      timeoutMs: FORGET_STOP_MS,
    })
    const output = stopped.fault === null ? parseScript(stopped.stdout) : null
    if (output?.fail?.kind === "stop") {
      return { ok: false, fault: fault("stop", "start", output.fail.text) }
    }
    await update(deps.folder, (machines) =>
      machines.filter((item) => item.id !== id),
    )
    await forgetHome(deps.socket, id)
    return { ok: true }
  }
  const result = await runSsh({
    ssh: deps.ssh,
    host: known.host,
    command: SCRIPT_COMMAND,
    input: REMOVE_SCRIPT,
  })
  const failed = scriptFault(result, "start")
  if (failed === null && !/^removed$/m.test(result.stdout)) {
    return {
      ok: false,
      fault: fault(
        "stop",
        "start",
        "The host did not remove the runner.",
        lastLine(result.stderr),
      ),
    }
  }
  if (failed !== null) return { ok: false, fault: failed }
  const machine: RemoteMachine = {
    ...known,
    state: "removed",
    runnerId: null,
    managed: null,
    atReboot: null,
    lostEnv: [],
    pushKey: null,
    fault: null,
    checkedAt: (deps.now ?? Date.now)(),
  }
  await update(deps.folder, (machines) => withMachine(machines, machine))
  await forgetHome(deps.socket, id)
  return { ok: true }
}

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

export const remoteFeature: Feature = {
  name: "remote",
  handlers: {
    remoteMachines: (context) => readMachines(context.dataDir),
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
      return addMachine(depsOf(context), value)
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
      return reconnectMachine(depsOf(context), value)
    },
    removeRemoteMachine: (context, id, what) => {
      const value = text(id)
      if (value === null || (what !== "mac" && what !== "runner")) {
        return Promise.resolve({ ok: false, fault: badArgument("start") })
      }
      return removeMachine(depsOf(context), value, what)
    },
  },
}
