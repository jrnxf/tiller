// Whether the sandbox of Claude Code can start on this host (no-folder
// threads spec 4.4). A thread with no folder runs only in it. The check
// starts Claude Code with the sandbox settings of such a thread, sends no
// message, and ends it: Claude Code refuses before it answers `initialize`
// where the sandbox cannot start. No model runs.
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { mkdir } from "node:fs/promises"

/** The sandbox of a thread with no folder (runner issue 29, case 2). */
export const FOLDERLESS_SANDBOX = {
  enabled: true,
  failIfUnavailable: true,
  allowUnsandboxedCommands: false,
}

// The error result of Claude Code when a sandbox that the settings require
// cannot start (claude 2.1.332, `startup_failure_reason`
// `sandbox_required_unavailable`): `Sandbox required but unavailable:
// <cause>. Set sandbox.failIfUnavailable=false to allow unsandboxed
// execution.` The SDK throws it with the reason as `startupFailureReason`.
const sandboxHead = "Sandbox required but unavailable"
const sandboxTail =
  ". Set sandbox.failIfUnavailable=false to allow unsandboxed execution."

export function sandboxUnavailable(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "startupFailureReason" in error &&
    error.startupFailureReason === "sandbox_required_unavailable"
  )
}

/** The cause that Claude Code gives, with no head and no advice to turn it off. */
export function sandboxCause(line: string): string {
  const at = line.indexOf(sandboxHead)
  let cause = at < 0 ? line : line.slice(at + sandboxHead.length)
  const end = cause.lastIndexOf(sandboxTail)
  if (end >= 0) cause = cause.slice(0, end)
  cause = cause.replace(/^:\s*/, "").replace(/\.$/, "").trim()
  return cause === "" ? "Claude Code gave no cause" : cause
}

/**
 * The words of the menu: `Host has no sandbox (bwrap and socat are missing)`.
 * Claude Code names each tool as `bubblewrap (bwrap) not installed`.
 */
function noSandboxWords(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const cause = sandboxCause(text.split("\n")[0] ?? text)
  const tools = [...cause.matchAll(/([\w-]+)\)? not installed/g)].map(
    ([, tool]) => tool,
  )
  const missing = `${tools.join(" and ")} ${tools.length === 1 ? "is" : "are"} missing`
  return `Host has no sandbox (${tools.length === 0 ? cause : missing})`
}

/** A Claude Code that answers nothing in this time says nothing. */
const CHECK_LIMIT_MS = 30_000

/** How old an answer of "no sandbox" may be before a read checks again. */
const RECHECK_MS = 60_000

export type SandboxCheck = {
  /**
   * Why the sandbox cannot start, or null: it can, or no check has ended.
   * While it cannot, no start can fail and so check again. So a read of an
   * old answer checks again for the next read: the owner may have installed
   * the tools.
   */
  reason(): string | null
  /** Checks again. A check that runs already is the answer. */
  check(): Promise<void>
}

export function makeSandboxCheck(options: {
  /** The working folder. The check makes it. */
  cwd: string
  /** The Claude Code of the runner, when it has its own copy. */
  executable?: string
  /** Runs before each check: puts a removed copy of Claude Code back. */
  before?: () => Promise<void>
  query?: typeof sdkQuery
}): SandboxCheck {
  const query = options.query ?? sdkQuery
  let reason: string | null = null
  let running: Promise<void> | null = null
  let checkedAt = 0

  async function run(): Promise<void> {
    const abort = new AbortController()
    const over = Promise.withResolvers<void>()
    const timer = setTimeout(over.resolve, CHECK_LIMIT_MS)
    try {
      await mkdir(options.cwd, { recursive: true, mode: 0o700 })
      await options.before?.()
      const messages = query({
        // No message: the input stays open until the check is over.
        // oxlint-disable-next-line eslint/require-yield -- the check sends none
        prompt: (async function* () {
          await over.promise
        })(),
        options: {
          cwd: options.cwd,
          settingSources: [],
          strictMcpConfig: true,
          tools: [],
          persistSession: false,
          abortController: abort,
          settings: { sandbox: FOLDERLESS_SANDBOX },
          env: { ...process.env, CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1" },
          ...(options.executable === undefined
            ? {}
            : { pathToClaudeCodeExecutable: options.executable }),
        },
      })
      const started = await Promise.race([
        messages.initializationResult().then(() => true),
        over.promise.then(() => false),
      ])
      if (started) reason = null
    } catch (error) {
      // Another failure, such as no Claude Code, says nothing of the sandbox.
      if (sandboxUnavailable(error)) {
        reason = noSandboxWords(error)
        console.log(`${reason}: no Claude thread starts with no folder.`)
      }
    } finally {
      clearTimeout(timer)
      over.resolve()
      abort.abort()
    }
  }

  function check(): Promise<void> {
    running ??= run().finally(() => {
      running = null
      checkedAt = Date.now()
    })
    return running
  }

  return {
    reason() {
      if (reason !== null && Date.now() - checkedAt > RECHECK_MS) void check()
      return reason
    },
    check,
  }
}
