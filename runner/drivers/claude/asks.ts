// The card of a Claude permission request: the facts of the call, so the
// owner sees what an Approve allows. Claude Code sends the input of the tool
// and a short description. The description is the agent's own words, so the
// input itself always shows.
import { EXIT_PLAN_TOOL, quotedName } from "@jrnxf/tiller/chat/protocol"

import { capped, flat, line, lines, partsOf, shown, textOf } from "../shown"

import type { TextPart } from "@jrnxf/tiller/chat/protocol"

type Input = Record<string, unknown>
type Field = { label: string; value: TextPart[] }

/**
 * The most characters of all fields of a card. An entry of the thread holds
 * 64 KiB, and the input of the call goes with the fields. The runner cuts the
 * longest string first, so up to this size the input gives way and the
 * fields stay whole.
 */
export const FIELDS_MAX = 40_000

/** Too little room for a value: the card then counts the rest. */
const ROOM_MIN = 200

/** How the card shows the input of a tool that it knows. */
type View = {
  /** The keys that name what the call touches, with their labels. */
  first?: Record<string, string>
  /** A switch that shows only when it is on, with its label and its text. */
  flags?: Record<string, [label: string, text: string]>
  /** The keys whose value can be long. They come last, under the switches. */
  last?: Record<string, string>
  /** The keys that change nothing about what the call can do. */
  skip?: readonly string[]
}

const SANDBOX_OFF: [string, string] = ["Sandbox", "Off for this command"]

// A key that no view names still shows, under its own name. So a new key of
// Claude Code cannot change a call with no sign on the card.
const views = new Map<string, View>([
  [
    "Bash",
    {
      first: { allowed_domains: "Network" },
      flags: {
        dangerouslyDisableSandbox: SANDBOX_OFF,
        run_in_background: ["Runs", "In the background"],
      },
      last: { command: "Command" },
      skip: ["timeout"],
    },
  ],
  [
    "Monitor",
    {
      first: { allowed_domains: "Network" },
      flags: { dangerouslyDisableSandbox: SANDBOX_OFF },
      last: { command: "Command" },
      skip: ["timeout_ms"],
    },
  ],
  ["Read", { first: { file_path: "File" }, skip: ["offset", "limit"] }],
  ["Write", { first: { file_path: "File" }, last: { content: "Content" } }],
  [
    "Edit",
    {
      first: { file_path: "File" },
      flags: { replace_all: ["Matches", "Every match in the file"] },
    },
  ],
  ["MultiEdit", { first: { file_path: "File" } }],
  [
    "NotebookEdit",
    {
      first: {
        notebook_path: "File",
        edit_mode: "Action",
        cell_id: "Cell",
        cell_type: "Type",
      },
      last: { new_source: "Source" },
    },
  ],
  [
    "WebFetch",
    { first: { url: "URL" }, last: { prompt: "Prompt" }, skip: ["offset"] },
  ],
  [
    "WebSearch",
    {
      first: {
        query: "Query",
        allowed_domains: "Only from",
        blocked_domains: "Not from",
      },
      skip: ["mode"],
    },
  ],
])

function isText(value: unknown): value is string {
  return typeof value === "string"
}

/** A value of the input. An empty text shows as `""`, not as nothing. */
function valueOf(value: unknown): TextPart[] {
  if (value === "") return ['""']
  if (isText(value)) return partsOf(value, true)
  return partsOf(JSON.stringify(value, null, 2) ?? String(value), true)
}

/** A path, a URL or a list of hosts: a line break in one shows as a chip. */
function nameOf(value: unknown): TextPart[] {
  if (isText(value) && value !== "") return partsOf(value)
  if (Array.isArray(value) && value.length > 0 && value.every(isText)) {
    return lines(value.map((one) => partsOf(one)))
  }
  return valueOf(value)
}

/** The two texts of an edit, or null when it does not have them. */
function editFields(edit: unknown, mark = ""): Field[] | null {
  if (edit === null || typeof edit !== "object") return null
  const { old_string: before, new_string: after } = edit as Input
  if (!isText(before) || !isText(after)) return null
  if (before !== "" && after === "") {
    return [{ label: `Delete${mark}`, value: valueOf(before) }]
  }
  return [
    ...(before === ""
      ? []
      : [{ label: `Replace${mark}`, value: valueOf(before) }]),
    {
      label: `${before === "" ? "Write" : "With"}${mark}`,
      value: valueOf(after),
    },
  ]
}

/** The edits of a MultiEdit, or null when one does not have its texts. */
function multiEditFields(edits: unknown): Field[] | null {
  if (!Array.isArray(edits)) return null
  const fields: Field[] = []
  for (const [index, edit] of edits.entries()) {
    const own = editFields(edit, ` ${index + 1}`)
    if (own === null) return null
    fields.push(...own)
    for (const [key, value] of Object.entries(edit as Input)) {
      if (key === "old_string" || key === "new_string") continue
      if (key === "replace_all" && value === false) continue
      fields.push({
        label: `${quotedName(key)} ${index + 1}`,
        value: valueOf(value),
      })
    }
  }
  return fields
}

/** The fields of a call, whole. `said` is the text above them. */
function fieldsOf(toolName: string, input: Input, said: string): Field[] {
  const view = views.get(toolName) ?? {}
  const left = new Map(Object.entries(input))
  // The keys of a view that are in the input. Each one leaves the rest.
  const take = (
    labels: Record<string, string> = {},
    show: (value: unknown) => TextPart[],
  ) =>
    Object.entries(labels).flatMap(([key, label]) => {
      if (!left.has(key)) return []
      const value = show(left.get(key))
      left.delete(key)
      return [{ label, value }]
    })

  const first = take(view.first, nameOf)
  const flags: Field[] = []
  for (const [key, [label, text]] of Object.entries(view.flags ?? {})) {
    const value = left.get(key)
    // Another value than a boolean stays, and shows as it is.
    if (typeof value !== "boolean") continue
    left.delete(key)
    if (value) flags.push({ label, value: [text] })
  }
  const edits =
    toolName === "Edit"
      ? editFields(input)
      : toolName === "MultiEdit"
        ? multiEditFields(input.edits)
        : null
  if (edits !== null) {
    for (const key of ["old_string", "new_string", "edits"]) left.delete(key)
  }
  const last = take(view.last, valueOf)
  for (const key of view.skip ?? []) left.delete(key)
  // The agent's description is the text above the fields.
  if (said !== "" && left.get("description") === said) {
    left.delete("description")
  }
  const rest = [...left].map(([key, value]) => ({
    label: quotedName(key),
    value: valueOf(value),
  }))
  return [...first, ...flags, ...rest, ...(edits ?? []), ...last]
}

// The reasons of Claude Code that say only that the call needs an answer. The
// card itself says so. Each pattern takes the whole reason, so a reason with a
// fact, such as a symlink out of the folder, always shows.
const GENERIC_REASONS = [
  /^This (?:\S+ )?command requires approval$/,
  /^[\w .-]+ requires permission$/,
  /^Claude requested permissions to .*, but you haven't granted it yet$/,
  /^Current permission mode \([^()]*\) requires approval for this \S+ command$/,
]

/** Why Claude Code asks, when it says more than that it asks. */
function whyField(reason = ""): Field[] {
  const text = reason.trim()
  const plain = text.replace(/\.$/, "")
  if (text === "" || GENERIC_REASONS.some((one) => one.test(plain))) return []
  return [{ label: "Why", value: partsOf(text, true) }]
}

/** The fields that fit the card. Each cut shows, and so does the count. */
function fitted(fields: readonly Field[]): Field[] {
  const kept: Field[] = []
  let room = FIELDS_MAX
  for (const [index, { label, value }] of fields.entries()) {
    if (room < ROOM_MIN) {
      const count = fields.length - index
      kept.push({
        label: "Not shown",
        value: [`${count} more ${count === 1 ? "value" : "values"}`],
      })
      break
    }
    const part = capped(value, room)
    kept.push({ label, value: part })
    room -= label.length + textOf(part).length
  }
  return kept
}

/**
 * True when the text above the fields only repeats one of them. Claude Code
 * describes a file tool by its path in the folder, and a web tool by its URL
 * or its query.
 */
function repeats(said: string, input: Input): boolean {
  return Object.entries(input).some(
    ([key, value]) =>
      key !== "description" &&
      isText(value) &&
      (value === said ||
        ((key === "file_path" || key === "notebook_path") &&
          value.endsWith(`/${said}`))),
  )
}

/** The texts of the card of a Claude tool call. */
export function claudeCard(
  toolName: string,
  input: Input,
  {
    title,
    description = "",
    decisionReason,
  }: { title?: string; description?: string; decisionReason?: string },
) {
  const question = title ?? `Claude wants to use ${toolName}.`
  // The plan shows in the thread, so its card has no facts.
  if (toolName === EXIT_PLAN_TOOL) {
    return { question, effect: description, fields: [] }
  }
  return shown({
    question: flat(question),
    effect: repeats(description, input) ? [] : line(description),
    fields: fitted([
      ...whyField(decisionReason),
      ...fieldsOf(toolName, input, description),
    ]),
  })
}
