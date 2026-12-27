// The SDK warns (CLAUDE_SDK_CAN_USE_TOOL_SHADOWED) at each query() whose
// `allowedTools` holds a bare name, because canUseTool never sees that tool.
// The runner pre-approves its own tool servers on purpose (tools for
// threads spec, section 5.4). Each tool that changes something checks the
// mode of the thread itself: the narrowest mode refuses it, and a tool that
// needs approval (pr.merge, a send to a wider mode) asks the owner through
// the runner in every other mode. A `dontAsk` thread runs only pre-approved
// tools, so the names must stay in `allowedTools`.
//
// The SDK (0.3.332) has no switch for this warning. So this drops it only
// when its list is exactly the names that the runner serves. Any other shadowed name, or a
// message in a form this does not know, still warns.

import { TOOL_SERVERS, type ToolServerName } from "../../tools/tool"

/**
 * The rule of `allowedTools` that pre-approves one server of the runner.
 * Each tool on these servers passes the mode check of the tool server. A
 * name added to `allowedTools` outside these rules makes the warning show
 * again.
 */
export function toolRule(server: ToolServerName): string {
  return `mcp__${server}__*`
}

const automationRule = toolRule("automations")
/**
 * The rules that each query with the tool server has. `run` has none: it
 * comes and goes with the turns, and a hook allows its tools.
 */
const fixedRules = TOOL_SERVERS.filter((name) => name !== "run")
  .map(toolRule)
  .filter((rule) => rule !== automationRule)

const CODE = "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED"
const START = "canUseTool will not be invoked for: "
const END = ". Bare allowedTools entries"

/** True for the warning that names exactly the pre-approved tool servers. */
export function isExpectedShadow(warning: unknown, code: unknown): boolean {
  // The SDK sends this warning as a string. An Error is never dropped: it
  // always reaches process.emitWarning.
  if (code !== CODE || typeof warning !== "string") return false
  const text = warning
  if (!text.startsWith(START)) return false
  const end = text.indexOf(END)
  if (end === -1) return false
  const names = text.slice(START.length, end).split(", ")
  // A runner with no hub serves no `automations` (automations spec 5.12).
  const others = names.filter((name) => name !== automationRule)
  return (
    others.length === fixedRules.length &&
    fixedRules.every((name) => others.includes(name))
  )
}

/** The code of a warning, from either call form of `process.emitWarning`. */
function codeOf(args: unknown[]): unknown {
  const [second, third] = args
  if (typeof second === "object" && second !== null && "code" in second)
    return second.code
  return third
}

let quiet = false

/** Drops the expected warning for the rest of the process. Idempotent. */
export function quietExpectedShadow(): void {
  if (quiet) return
  quiet = true
  const emit = process.emitWarning.bind(process)
  const filtered = (warning: string | Error, ...rest: unknown[]): void => {
    if (isExpectedShadow(warning, codeOf(rest))) return
    Reflect.apply(emit, process, [warning, ...rest])
  }
  process.emitWarning = filtered as typeof process.emitWarning
}
