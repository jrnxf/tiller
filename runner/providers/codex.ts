import {
  codexModeNames,
  codexModeRanks,
  defaultModeOf,
} from "@jrnxf/tiller/chat/protocol"
import { accessSync, constants } from "node:fs"

import { CODEX_EXITED, CodexEnded, startCodex } from "../drivers/codex/rpc"
import {
  MIN_CODEX_VERSION,
  accountRead,
  initialize,
  modelList,
  rateLimitSnapshot,
} from "../drivers/codex/schema"
import {
  accountKey,
  codexWindows,
  planLimits,
  type AgentLimits,
} from "../limits"
import { findOwnerTool, refusedReason, terminalCommand } from "../system/tools"
import { runnerVersion } from "../version"
import { isDue, statusOf, type AgentFacts, type Ended } from "./recheck"

import type { AgentStatus, ProviderInfo } from "@jrnxf/tiller/chat/protocol"
import type { z } from "zod"

import type { DriverModes } from "../queue/types"

/**
 * The modes, with what each one does: the sandbox and the approval policy of
 * its preset (runner/drivers/codex/driver.ts). The line of `auto` also holds
 * in a folder where the preset is read only.
 */
const modes = [
  {
    value: "read-only",
    line: "Reads files, asks before it edits one or goes online",
  },
  { value: "auto", line: "Works in a sandbox, asks before a step leaves it" },
  { value: "full-access", line: "Runs all, with no sandbox and no questions" },
] as const

export const codexModes: DriverModes = {
  modes: modes.map((mode) => ({ ...mode, label: codexModeNames[mode.value] })),
  default: defaultModeOf("codex"),
  ranks: codexModeRanks,
}

type Limits = z.infer<typeof rateLimitSnapshot>["rateLimits"]
type Probe = {
  provider: ProviderInfo
  limits?: Limits
  version?: string
  /** Unset when Codex needs no sign-in, as with a model of the owner. */
  signedIn?: boolean
  /** What went wrong with a Codex that did not answer. */
  fault?: string
  /** True: Codex ended by itself before it answered. */
  exited?: boolean
}

const base = {
  id: "codex",
  kind: "codex",
  label: "Codex",
  modes: [...codexModes.modes],
  defaultMode: codexModes.default,
  // The driver refuses a message with files (runner/drivers/codex).
  attachments: false as const,
} satisfies Partial<ProviderInfo>

type NotReady = NonNullable<ProviderInfo["notReady"]>

/** Why Codex is not ready, and the line that names what to do. */
export type CodexRefusal = { notReady: NotReady; reason: string }

function unavailable({ notReady, reason }: CodexRefusal): Probe {
  return {
    provider: {
      ...base,
      ready: false,
      reason,
      notReady,
      models: [],
      defaultModel: "",
    },
  }
}

/**
 * Keeps the windows of a Codex snapshot (more drivers spec, section 5.8).
 * The read gives the bucket `codex`, the plan of the account. A bucket of
 * another id has its own windows, so it stays out of the plan limits. A
 * full read (`account/rateLimits/read`) replaces the windows. An update
 * (`account/rateLimits/updated`) changes only the windows it names.
 * `limits` is the one that `checkCodex` gave for the process. Before that check
 * ends, nobody knows the account of a snapshot, so it is not kept.
 */
export function recordCodexLimits(
  snapshot: Limits,
  read: "full" | "update",
  limits: AgentLimits | undefined,
) {
  const id = snapshot.limitId ?? "codex"
  if (id !== "codex") return []
  const windows = codexWindows(snapshot)
  if (read === "full") limits?.replace(windows)
  else limits?.update(windows)
  return windows
}

export const updateCodex = `Update Codex CLI to ${MIN_CODEX_VERSION} or later.`
export const loginCodex = "Run `codex login` in a terminal."

/**
 * The checks of a new app-server process (more drivers spec, section 5.2):
 * the version of the CLI, then the sign-in. `refused` is why Codex is not
 * ready, with the line that names what to do, or null when Codex is ready.
 * `limits` takes the plan limits that the process reports. Those of another
 * account go here: a new process answers for the sign-in of now.
 */
export async function checkCodex(
  rpc: ReturnType<typeof startCodex>,
  /** The capabilities of the client, for a call that needs one. */
  capabilities: { experimentalApi: boolean } | null = null,
): Promise<{
  refused: CodexRefusal | null
  limits?: AgentLimits
  version?: string
}> {
  const limits = planLimits.agent("codex")
  const { userAgent } = await rpc.read(
    "initialize",
    {
      // Codex asks for the version of the app here.
      clientInfo: {
        name: "tiller",
        title: "tiller",
        version: runnerVersion ?? "source",
      },
      capabilities,
    },
    initialize,
  )
  const version = userAgent.match(/\/(\d+\.\d+\.\d+[^\s]*)/)?.[1]
  if (!version || Bun.semver.order(version, MIN_CODEX_VERSION) < 0) {
    return {
      refused: { notReady: "outdated", reason: updateCodex },
      ...(version && { version }),
    }
  }
  rpc.notify("initialized")
  const auth = await rpc.read(
    "account/read",
    { refreshToken: false },
    accountRead,
  )
  if (auth.account === null) {
    limits.signedOut()
    return {
      refused: auth.requiresOpenaiAuth
        ? { notReady: "signed_out", reason: loginCodex }
        : null,
      version,
    }
  }
  const { type, email, planType, workspaceName } = auth.account
  // One email can have a personal plan and the plan of a workspace. An API
  // key has none of these, so its key differs from that of each plan.
  limits.signedIn(accountKey([type, email, planType, workspaceName]))
  return { refused: null, limits, version }
}

async function inspect(rpc: ReturnType<typeof startCodex>): Promise<Probe> {
  const { refused, limits: reported, version } = await checkCodex(rpc)
  const known = version === undefined ? {} : { version }
  if (refused !== null) return { ...unavailable(refused), ...known }

  const models: ProviderInfo["models"] = []
  let defaultModel = ""
  let cursor: string | null | undefined
  do {
    const page = await rpc.read("model/list", { cursor }, modelList)
    for (const model of page.data) {
      if (model.hidden) continue
      models.push({
        value: model.model,
        label: model.displayName,
        efforts: model.supportedReasoningEfforts.map(
          (one) => one.reasoningEffort,
        ),
        defaultEffort: model.defaultReasoningEffort,
      })
      if (model.isDefault) defaultModel = model.model
    }
    cursor = page.nextCursor
  } while (cursor)

  // API key accounts can use models without subscription windows.
  const limits = await rpc
    .read("account/rateLimits/read", undefined, rateLimitSnapshot)
    .catch(() => null)
  // After the deadline, inspect() updates only this, never the cache or the models.
  if (limits) recordCodexLimits(limits.rateLimits, "full", reported)
  return {
    ...known,
    ...(reported !== undefined && { signedIn: true }),
    provider: {
      ...base,
      ready: true,
      models,
      defaultModel: defaultModel || models[0]?.value || "",
    },
    ...(limits && {
      limits: {
        primary: limits.rateLimits.primary,
        secondary: limits.rateLimits.secondary,
      },
    }),
  }
}

/**
 * The most that Codex prints in a probe. A whole probe of Codex 0.172.0 is
 * 14 KB, most of it the models. With no limit, a Codex that prints with no end
 * keeps the event loop busy, and the timer below never runs.
 */
const PROBE_MAX_OUTPUT = 1024 * 1024

/** The longest time that a probe of the provider list takes. */
export const PROBE_TIMEOUT_MS = 5_000

export async function probeCodex(path: string): Promise<Probe> {
  let rpc: ReturnType<typeof startCodex>
  try {
    rpc = startCodex(path, { maxOutput: PROBE_MAX_OUTPUT })
  } catch (error) {
    // A refused interpreter says why (`scriptCommand`).
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ...unavailable({ notReady: "unresponsive", reason }),
      fault: reason,
    }
  }
  const unresponsive = unavailable({
    notReady: "unresponsive",
    reason: "Codex CLI did not respond. Run `codex` in a terminal.",
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS)
  })
  try {
    return (
      (await Promise.race([inspect(rpc), deadline])) ?? {
        ...unresponsive,
        fault: `Did not answer in ${PROBE_TIMEOUT_MS / 1000}s.`,
      }
    )
  } catch (error) {
    const ended = error instanceof CodexEnded ? error.message : null
    return {
      ...unresponsive,
      fault:
        ended === null || ended === CODEX_EXITED
          ? "Did not start correctly."
          : ended,
      // The same command then ends in a terminal too, and prints its error.
      exited: ended === CODEX_EXITED,
    }
  } finally {
    clearTimeout(timer)
    // In the background: `exited` waits for the pipes to close, and a
    // process outside the group can keep them open after the kill. The
    // probe, and the cached answer that waits for it, end at the deadline.
    void rpc.close()
  }
}

export const installCodex =
  "Install Codex CLI, then run `codex login` in a terminal."

export function codexPath() {
  // The runner replaces launchd's PATH with the login shell's after startup.
  return findOwnerTool("codex")
}

type Entry = {
  path: string
  until: number
  /** True or false once the probe answered. */
  ready?: boolean
  answer: Promise<Probe>
}
let cached: Entry | undefined
// The answer of the last probe that answered, for the limits read. It stays
// when the cache ends and while a new probe runs.
let lastAnswer: { path: string; ready: boolean } | undefined
// The last ended probe, for the row in Settings, and the one that runs, which
// every reader shares. Settings asks for a new probe sooner than the cache ends.
let ended: (Ended & { path: string; probe: Probe }) | undefined
let running: Entry | undefined
// The models of the last probe that answered ready. The thread host reads
// the models of a new driver at once, to check the effort of the create.
let lastModels: ProviderInfo["models"] = []

/** The models of the last ready probe, or none before one answered. */
export function codexModels(): ProviderInfo["models"] {
  return lastModels
}

/**
 * The newest small model of the account, for a short question, or null. Codex
 * marks no model as small. Its small ones share a name (`gpt-6-luna`), and
 * `model/list` gives the newest model first.
 */
export function smallCodexModel(): string | null {
  return lastModels.find(({ value }) => value.endsWith("-luna"))?.value ?? null
}

/**
 * Waits until `codexModels` holds the models, for the create of a Codex
 * thread. With no ready probe yet, it waits for the probe that runs (at the
 * start of the runner, or for Settings), or starts one in place of a probe that failed. The
 * probe ends within its timeout, and the wait does too: then the create
 * goes on, and the host refuses an effort that it cannot check.
 */
export async function waitForCodexModels(path = codexPath()): Promise<void> {
  if (lastModels.length > 0 || !path) return
  if (cached?.ready === false) cached = undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    codexProvider(path),
    new Promise((resolve) => {
      timer = setTimeout(resolve, PROBE_TIMEOUT_MS)
    }),
  ])
  clearTimeout(timer)
}

/**
 * True when the last probe of this Codex answered not ready: Codex is signed
 * out, too old, or did not respond. Such a Codex gives no new limits, so the
 * limits read neither starts a probe nor waits for one. The provider list
 * probes it again, so a sign-in shows there first.
 */
export function codexAnsweredNotReady(): boolean {
  const path = codexPath()
  return path !== null && lastAnswer?.path === path && !lastAnswer.ready
}

/** The probe of this Codex that runs, or a new one. */
function runProbe(path: string): Entry {
  if (running?.path === path) return running
  const startedAt = Date.now()
  const entry: Entry = { path, until: Infinity, answer: probeCodex(path) }
  running = entry
  void entry.answer.then((probe) => {
    const { provider } = probe
    const endedAt = Date.now()
    if (running === entry) running = undefined
    ended = {
      path,
      probe,
      good: provider.ready,
      endedAt,
      took: endedAt - startedAt,
    }
    entry.ready = provider.ready
    lastAnswer = { path, ready: provider.ready }
    entry.until = endedAt + (provider.ready ? 600_000 : 15_000)
    if (provider.ready) lastModels = provider.models
    // It takes the place of the last answer, which showed while it ran.
    if (cached?.path === path) cached = entry
  })
  return entry
}

export function codexProvider(path = codexPath()) {
  if (!path) {
    cached = undefined
    return unavailable({ notReady: "not_installed", reason: installCodex })
  }
  const stale = cached?.path === path ? cached : undefined
  if (stale && Date.now() < stale.until) return stale.answer
  const entry = runProbe(path)
  if (!stale) {
    cached = entry
    return entry.answer
  }
  // Stale while it reads again: a list read gets the last answer at once,
  // and only the first probe of a runner start waits. One probe at a time.
  stale.until = Infinity
  return stale.answer
}

/**
 * The command that updates the Codex at `file`, its real path. The folder says
 * how the owner installed it. Any other folder gives none, and so does an npm
 * folder that the owner cannot write.
 */
export function codexUpdate(
  file: string,
  canWrite = (folder: string) => {
    try {
      accessSync(folder, constants.W_OK)
      return true
    } catch {
      return false
    }
  },
): string | null {
  if (file.includes("/Caskroom/codex/")) return "brew upgrade --cask codex"
  if (file.includes("/Cellar/codex/")) return "brew upgrade codex"
  const [, modules, prefix] =
    /^((.*)\/lib\/node_modules)\/@openai\/codex\//.exec(file) ?? []
  if (modules === undefined || prefix === undefined) return null
  if (!/^[\w./-]+$/.test(prefix) || !canWrite(modules)) return null
  return `npm install -g --prefix ${prefix} @openai/codex@latest`
}

/** The row of Codex in Settings, from its last probe. */
function factsOf(path: string, probe: Probe): AgentFacts {
  const { provider, version, signedIn, fault, exited } = probe
  const known = {
    ...(version !== undefined && { version }),
    ...(signedIn !== undefined && { signedIn }),
  }
  if (provider.ready) return known
  switch (provider.notReady) {
    case "signed_out":
      return {
        ...known,
        signedIn: false,
        problem: "Not signed in.",
        command: "codex login",
      }
    case "outdated": {
      const command = codexUpdate(path)
      return {
        ...known,
        problem: `Too old. The runner needs ${MIN_CODEX_VERSION} or later.`,
        ...(command !== null && { command }),
      }
    }
    default:
      return {
        ...known,
        problem: fault ?? "Did not start correctly.",
        // For the other faults, a Codex in a terminal can start normally.
        ...(exited === true && {
          command: `${terminalCommand("codex", path)} app-server`,
          toSee: true,
        }),
      }
  }
}

/**
 * Codex for its row in Settings. It never waits: it gives the last probe, and
 * starts a new one when that one is old (`recheck.ts`).
 */
export function codexForSettings(path = codexPath()): ProviderInfo {
  if (!path) {
    cached = undefined
    // One in a folder that an agent can write is installed, but refused.
    const refused = Bun.which("codex", { PATH: process.env.PATH ?? "" })
    const { provider } = unavailable({
      notReady: "not_installed",
      reason: installCodex,
    })
    const problem =
      refused === null ? "Not installed." : refusedReason("`codex`")
    return { ...provider, status: { checked: true, checking: false, problem } }
  }
  const last = ended?.path === path ? ended : undefined
  if (running?.path !== path && isDue(last ?? null, Date.now())) {
    if (cached?.path === path) cached.until = 0
    void codexProvider(path)
  }
  const status: AgentStatus = statusOf(
    last ?? null,
    last ? factsOf(path, last.probe) : {},
    running?.path === path,
    Date.now(),
  )
  const provider: ProviderInfo = last?.probe.provider ?? {
    ...base,
    ready: false,
    models: [],
    defaultModel: "",
  }
  return { ...provider, status }
}
