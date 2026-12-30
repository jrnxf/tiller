// The ACP agents of the owner (more drivers issue 11, spec 5.10). The owner
// adds an agent by its command in Settings, with `acp_agent.add`, and takes
// it off with `acp_agent.remove`. The runner keeps the list in its store.
//
// At the start of the runner and at each add, the runner checks each agent:
// it starts the command, sends `initialize`, and ends the process. A failed
// check gives a provider that is not ready, with the error as its reason.
// No request waits for a check: the desktop bridge cuts a request at 10s,
// and a check can take 15s. While a check runs, the provider shows as
// `checking`, and the web reads the list again until the check ends.
// The runner never downloads an agent: it runs only what the owner typed.
//
// The environment of an agent may hold a key. It never goes into a log
// line, an event, an error text or `GET /v1/providers`: only its names do.
import * as acp from "@agentclientprotocol/sdk"
import {
  REFUSAL,
  canonical,
  type ProviderInfo,
  type Receipt,
  type RunnerCommand,
} from "@jrnxf/tiller/chat/protocol"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { Readable, Transform, Writable } from "node:stream"

import { agentCommand, type AcpAgent } from "../drivers/acp/driver"
import { killGroup } from "../drivers/claude/process"
import { scrubSecrets } from "../drivers/scrub"
import { cleanChoices } from "../thread/choices"
import { makeRecheck, statusOf, type Recheck } from "./recheck"

import type {
  AcpAgentRow,
  AcpAgentRows,
  AgentChoice,
  RunnerReceipt,
} from "../store/acp-agents"

/**
 * The longest time that a check waits for `initialize`. OpenCode answered in
 * about 4.6s on a Mac in December 2026, so 15s leaves room for an agent
 * that `npx` starts on its first run.
 */
export const CHECK_TIMEOUT_MS = 15_000

/**
 * The most that an agent prints before it answers `initialize`, on stdout and
 * stderr together. The answer is one line of some KB, with room here for one
 * that holds icons. The parser stops the event loop for about 70ms for 1 MB of
 * short lines, and an agent that prints with no end grows the memory.
 */
const MAX_PRINTED = 1024 * 1024

/** The end of the stderr of the agent that a failed check shows. */
const stderrKeep = 2048

/** How long a failed `initialize` waits for the exit of the agent. */
const exitWaitMs = 1000

/** The result of a check of one agent. `version` is the one that it gave. */
export type AcpCheck = ({ ready: true } | { ready: false; reason: string }) & {
  version?: string
}

/** The version of an agent, when it is a short word and no other text. */
function versionOf(info: { version?: unknown } | null | undefined) {
  const version = info?.version
  return typeof version === "string" && /^[\w.+-]{1,40}$/.test(version)
    ? { version }
    : {}
}

export type CheckAcpAgent = (agent: AcpAgent) => Promise<AcpCheck>

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Starts the command of an agent, sends `initialize` with ACP version 1, and
 * ends the process. The reason of a failure names what to do, and holds no
 * value of the environment of the agent.
 */
export async function checkAcpAgent(
  agent: AcpAgent,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<AcpCheck> {
  const scrub = (text: string) => scrubSecrets(text, process.env, agent.env)
  // Its arguments can hold a key, so the text does not name them. The bare
  // command is another program: many agents start normally without them.
  const terminal = "Run its full command in a terminal."
  const env = { ...process.env, ...agent.env }
  // A bare name runs from a trusted folder of the `PATH` only, as in the
  // driver: an agent can write the home folder.
  let command: string[]
  try {
    command = agentCommand(agent.command, env.PATH)
  } catch (error) {
    return { ready: false, reason: messageOf(error) }
  }
  const [program = "", ...head] = command
  const cwd = homedir()
  const child = spawn(program, [...head, ...(agent.args ?? [])], {
    cwd,
    env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  })
  const loud = Promise.withResolvers<AcpCheck>()
  let printed = 0
  /** False: the agent printed too much, and the check reads no more of it. */
  const reads = (data: Buffer) => {
    printed += data.length
    if (printed <= MAX_PRINTED) return true
    child.stdout?.destroy()
    child.stderr?.destroy()
    loud.resolve({
      ready: false,
      reason: `${agent.name} printed more than 1 MB before it answered. ${terminal}`,
    })
    return false
  }
  let stderr = ""
  child.stderr?.on("data", (data: Buffer) => {
    if (!reads(data)) return
    stderr = (stderr + data.toString("utf8")).slice(-stderrKeep)
  })
  // The tail of the stderr, with no part line at its start. A cut can
  // split a key, and the scrub cannot find a part of one. So when the cut
  // text holds no newline, all of it goes.
  const tail = () => {
    if (stderr.length < stderrKeep) return scrub(stderr.trim())
    const newline = stderr.indexOf("\n")
    return newline === -1 ? "" : scrub(stderr.slice(newline + 1).trim())
  }
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => resolve())
    child.once("error", () => resolve())
  })
  const failed = new Promise<AcpCheck>((resolve) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        resolve({
          ready: false,
          // The error names the program for each cause, so the files tell.
          reason: !existsSync(cwd)
            ? `The home folder ${cwd} of the runner does not exist, so ${agent.name} cannot start in it. Create that folder, or start the runner with a HOME that exists.`
            : !existsSync(program)
              ? `${program} was not found when the runner started ${agent.name}. Install it again.`
              : `The system could not start ${program}: a file that it needs, such as its loader, was not found. ${terminal}`,
        })
      } else if (error.code === "EACCES") {
        resolve({
          ready: false,
          reason: `The runner cannot run \`${agent.command}\`. Make it executable.`,
        })
      } else {
        resolve({
          ready: false,
          reason: scrub(`${agent.name} did not start: ${error.message}`),
        })
      }
    })
    // A wait for the stderr: an exit can come before its last bytes.
    child.once("exit", () => {
      void closed.then(() => {
        const text = tail()
        resolve({
          ready: false,
          reason:
            text === ""
              ? `${agent.name} exited before it answered. ${terminal}`
              : `${agent.name} exited before it answered:\n${text}`,
        })
      })
    })
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let exitTimer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<AcpCheck>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          ready: false,
          reason: `${agent.name} did not answer in ${timeoutMs / 1000}s. ${terminal}`,
        }),
      timeoutMs,
    )
  })
  const { stdin, stdout } = child
  let connection: acp.ClientConnection | null = null
  try {
    if (stdin === null || stdout === null) {
      return { ready: false, reason: `${agent.name} did not start.` }
    }
    // A command that is not there fails the write of `initialize` before
    // its own error comes, so the check waits for the start first.
    const spawned = new Promise<null>((resolve) => {
      child.once("spawn", () => resolve(null))
    })
    const start = await Promise.race([spawned, failed, late, loud.promise])
    if (start !== null) return start
    // A write after the exit fails here, not in the stream.
    stdin.on("error", () => undefined)
    // It counts before the parser reads, as the parser is what takes the time.
    const counted = new Transform({
      transform: (data: Buffer, _, done) =>
        reads(data) ? done(null, data) : done(),
    })
    const opened = acp
      .client()
      .connect(
        acp.ndJsonStream(
          Writable.toWeb(stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(stdout.pipe(counted)) as ReadableStream<Uint8Array>,
        ),
      )
    connection = opened
    const answered = opened.agent
      .request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "tiller", version: "1" },
      })
      .then(
        (init): AcpCheck =>
          init.protocolVersion === 1
            ? { ready: true, ...versionOf(init.agentInfo) }
            : {
                ...versionOf(init.agentInfo),
                ready: false,
                reason: `${agent.name} speaks ACP version ${init.protocolVersion}, and the runner speaks only version 1.`,
              },
        // The connection closes before the exit of a crashed agent comes,
        // and its stderr says more than "connection closed".
        (error: unknown): Promise<AcpCheck> =>
          Promise.race([
            failed,
            new Promise<AcpCheck>((resolve) => {
              exitTimer = setTimeout(
                () =>
                  resolve({
                    ready: false,
                    reason: scrub(
                      `${agent.name} failed initialize: ${messageOf(error)}`,
                    ),
                  }),
                exitWaitMs,
              )
            }),
          ]),
      )
    return await Promise.race([answered, failed, late, loud.promise])
  } finally {
    clearTimeout(timer)
    clearTimeout(exitTimer)
    connection?.close()
    stdin?.end()
    // A process outside the group can hold the pipes after the kill.
    stdout?.destroy()
    child.stderr?.destroy()
    if (child.pid !== undefined && child.pid > 1) killGroup(child.pid)
  }
}

/** The registry of the ACP agents of a runner. */
export type AcpAgents = {
  /** Starts the check of each agent: at the start of the runner. */
  checkAll(): void
  /**
   * The provider of each agent, the oldest first. It never waits for a
   * check: an agent with no result yet shows as `checking`.
   */
  providers(): ProviderInfo[]
  /**
   * The same list with the `status` of each agent, for Settings. It checks
   * an agent again when its last check is old (`recheck.ts`).
   */
  forSettings(): ProviderInfo[]
  /** The command of an agent, or null when no agent has the id. */
  agent(id: string): AcpAgent | null
  /**
   * Does one runner command, with the rule of one effect (protocol rule 6).
   * An add answers when the agent is stored, and its check runs after, as
   * VS Code and Claude Code do for an MCP server.
   */
  command(command: RunnerCommand): Receipt
  /** Keeps the lists of the last session of an agent (spec 5.7). */
  saveLists(
    id: string,
    lists: { modes: AgentChoice[]; models: AgentChoice[] },
  ): void
}

export type AcpAgentsOptions = {
  rows: AcpAgentRows
  check?: CheckAcpAgent
  now?: () => number
  log?: (line: string) => void
}

function agentOf(row: AcpAgentRow): AcpAgent {
  return { name: row.name, command: row.command, args: row.args, env: row.env }
}

/**
 * The key id, a colon, then an HMAC of the command with the key of the
 * runner, not a plain hash: the body of an add holds the environment of the
 * agent, and a plain hash of a short value can be found by a guess. A
 * receipt kept before the key id holds the bare HMAC.
 */
function digestOf(key: Uint8Array, command: RunnerCommand): string {
  const hmac = new Bun.CryptoHasher("sha256", key)
    .update(canonical(command))
    .digest("hex")
  return `${keyId(key)}:${hmac}`
}

/**
 * A short id of the receipt key, which each digest starts with, so a retry
 * after a new key tells the new key from a new body. It is an HMAC of a
 * fixed text, so it says nothing of the key. A digest from before the id
 * has none.
 */
function keyId(key: Uint8Array): string {
  return new Bun.CryptoHasher("sha256", key)
    .update("receipt key id")
    .digest("hex")
    .slice(0, 8)
}

/** The key id that a kept digest starts with, or null for an old digest. */
function keptKeyId(digest: string): string | null {
  const at = digest.indexOf(":")
  return at === -1 ? null : digest.slice(0, at)
}

/** The reason of an agent that the runner checks now. */
export const CHECKING_REASON = "The runner is checking this agent."

const defaultChoice = { value: "", label: "Default" }

/** The lists of a session, with "Default" first (spec 5.7). */
function withDefault(list: AgentChoice[] | null): AgentChoice[] {
  return [defaultChoice, ...(list ?? []).filter((one) => one.value !== "")]
}

function refused(
  command: RunnerCommand,
  code: string,
  message: string,
): Receipt {
  return { command: command.id, state: "refused", reason: { code, message } }
}

export function makeAcpAgents(options: AcpAgentsOptions): AcpAgents {
  const { rows } = options
  const check = options.check ?? ((agent) => checkAcpAgent(agent))
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.log(line))
  /** The checks of each agent. A row never changes, only comes and goes. */
  const checks = new Map<string, Recheck<AcpCheck>>()

  function checksOf(row: AcpAgentRow): Recheck<AcpCheck> {
    const known = checks.get(row.id)
    if (known !== undefined) return known
    let told: boolean | null = null
    const made = makeRecheck<AcpCheck>({
      now,
      good: (result) => result.ready,
      run: () =>
        check(agentOf(row)).catch((error: unknown): AcpCheck => ({
          ready: false,
          reason: scrubSecrets(messageOf(error), process.env, row.env),
        })),
      onEnd: (result) => {
        // Only the name: the reason can hold the stderr of the agent. A
        // check that finds the same as before says nothing.
        if (checks.has(row.id) && told !== result.ready) {
          told = result.ready
          log(
            `runner: the ACP agent ${row.name} is ${result.ready ? "ready" : "not ready"}`,
          )
        }
      },
    })
    checks.set(row.id, made)
    void made.start()
    return made
  }

  function providerOf(row: AcpAgentRow, result: AcpCheck | null): ProviderInfo {
    return {
      id: row.id,
      label: row.name,
      kind: "acp",
      ready: result?.ready ?? false,
      ...(result === null
        ? { reason: CHECKING_REASON, checking: true }
        : result.ready
          ? {}
          : { reason: result.reason }),
      models: withDefault(
        cleanChoices(row.models ?? [], { agent: row.name, list: "model" }),
      ).map((one) => ({
        ...one,
        efforts: [],
      })),
      defaultModel: "",
      // The driver refuses a message with files (runner/drivers/acp).
      attachments: false,
      modes: withDefault(
        cleanChoices(row.modes ?? [], { agent: row.name, list: "mode" }),
      ),
      defaultMode: "",
      agent: {
        command: row.command,
        args: row.args,
        env: Object.keys(row.env),
      },
    }
  }

  return {
    checkAll() {
      for (const row of rows.list()) checksOf(row)
    },

    providers() {
      return rows
        .list()
        .map((row) => providerOf(row, checksOf(row).last()?.result ?? null))
    },

    forSettings() {
      return rows.list().map((row) => {
        const checksOfRow = checksOf(row)
        const checking = checksOfRow.poke()
        const last = checksOfRow.last()
        const result = last?.result ?? null
        return {
          ...providerOf(row, result),
          status: statusOf(
            last,
            {
              ...(result?.version !== undefined && { version: result.version }),
              ...(result?.ready === false && { problem: result.reason }),
            },
            checking,
            now(),
          ),
        }
      })
    },

    agent(id) {
      const row = rows.get(id)
      return row === null ? null : agentOf(row)
    },

    command(command) {
      const digest = digestOf(rows.receiptKey, command)
      const kept = rows.receipt(command.id)
      if (kept !== null) {
        const now = keptKeyId(digest)
        const was = keptKeyId(kept.digest)
        // A digest from before the key id is the bare HMAC.
        const same =
          was === null
            ? kept.digest === digest.slice(digest.indexOf(":") + 1)
            : kept.digest === digest
        if (same) return kept.receipt
        const reason =
          was === null
            ? "This command id was sent before with another body, or before the runner made a new receipt key."
            : was === now
              ? "This command id was sent before with another body."
              : "This command id was sent before the runner made a new receipt key, so it cannot tell whether the body is the same."
        return refused(
          command,
          REFUSAL.idReused,
          was === now
            ? reason
            : `${reason} The command did not run again, but the first one may have run: check the agent list before you send it with a new id.`,
        )
      }
      const accepted: Receipt = { command: command.id, state: "accepted" }
      const receipt = (r: Receipt): RunnerReceipt => ({ digest, receipt: r })
      if (command.type === "acp_agent.remove") {
        if (!rows.remove(command.agent, receipt(accepted))) {
          const unknown = refused(
            command,
            REFUSAL.agentUnknown,
            "This runner has no such agent.",
          )
          rows.keepReceipt(receipt(unknown))
          return unknown
        }
        checks.delete(command.agent)
        return accepted
      }
      const row: AcpAgentRow = {
        id: command.id,
        name: command.name,
        command: command.command,
        args: command.args ?? [],
        env: command.env ?? {},
        addedAt: now(),
        modes: null,
        models: null,
      }
      rows.add(row, receipt(accepted))
      checksOf(row)
      return accepted
    },

    saveLists(id, lists) {
      rows.saveLists(id, lists)
    },
  }
}
