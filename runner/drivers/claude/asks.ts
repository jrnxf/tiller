// The card of a Claude permission request: the facts of the call, so the
// owner sees what an Approve allows. Claude Code sends the input of the tool
// and a short description. The description is the agent's own words, so the
// input itself always shows.
import { EXIT_PLAN_TOOL, quotedName } from "@jrnxf/tiller/chat/protocol"

import { tooDeep } from "../../thread/cut"
import { flat, line, lines, partsOf, shownCall, textOf } from "../shown"

import type { JsonObject, TextPart } from "@jrnxf/tiller/chat/protocol"

import type { ShownTexts } from "../shown"

type Input = Record<string, unknown>
type Field = ShownTexts["fields"][number]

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

/** A key that the card has no word for: it shows as it is, as code. */
function rawField(key: string, value: unknown, mark = ""): Field {
  const name = key === "" ? '""' : quotedName(key)
  return { label: `${name}${mark}`, value: valueOf(value), raw: true }
}

/**
 * The most levels of a value that shows with indentation. Below them, the
 * spaces grow with the square of the depth: 70 KB of JSON takes gigabytes.
 */
const INDENTED_LEVELS = 16

/** A value of the input. An empty text shows as `""`, not as nothing. */
function valueOf(value: unknown): TextPart[] {
  if (value === "") return ['""']
  if (isText(value)) return partsOf(value, true)
  const indent = tooDeep(value, INDENTED_LEVELS) ? 0 : 2
  return partsOf(JSON.stringify(value, null, indent) ?? String(value), true)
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
      fields.push(rawField(key, value, ` ${index + 1}`))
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
  // One that is too long for that place shows whole as a field.
  if (
    said !== "" &&
    left.get("description") === said &&
    textOf(line(said)) === textOf(partsOf(said, true))
  ) {
    left.delete("description")
  }
  const rest = [...left].map(([key, value]) => rawField(key, value))
  return [...first, ...flags, ...rest, ...(edits ?? []), ...last]
}

// The reasons of Claude Code that say only that the call needs an answer. The
// card itself says so. Each pattern takes the whole reason, so a reason with a
// fact, such as a symlink out of the folder, always shows.
const GENERIC_REASONS = [
  /^This (?:\S+ )?command requires approval$/,
  /^\w+ requires permission$/,
  /^Current permission mode \([^()]*\) requires approval for this \S+ command$/,
]

// The reason that names the tool, or the path that the call touches.
const REQUESTED =
  /^Claude requested permissions to (?:use|read from|write to|edit|glob) (.+), but you haven't granted it yet$/

/**
 * True when the card already shows what the reason names: the tool, or the
 * path in the row of the file. A command can reach a path with no word of
 * it (`cd ../..`, a variable), so there the reason is a fact of its own.
 */
function named(reason: string, toolName: string, fields: Field[]): boolean {
  const name = REQUESTED.exec(reason)?.[1]
  if (name === undefined) return false
  if (name === toolName) return true
  const text = textOf(partsOf(name))
  return fields.some(
    ({ label, value, raw = false }) =>
      label === (raw ? "path" : "File") && textOf(value) === text,
  )
}

/** Why Claude Code asks, when it says more than the rest of the card. */
function whyField(reason = "", toolName: string, fields: Field[]): Field[] {
  const text = reason.trim()
  const plain = text.replace(/\.$/, "")
  if (
    text === "" ||
    GENERIC_REASONS.some((one) => one.test(plain)) ||
    named(plain, toolName, fields)
  ) {
    return []
  }
  return [{ label: "Why", value: partsOf(text, true) }]
}

/**
 * True when the text above the fields only repeats one of them. Claude Code
 * describes a file tool by its path in the folder, or from the home folder
 * (`~/notes.md`) for a file outside it, and a web tool by its URL or query.
 */
function repeats(said: string, input: Input): boolean {
  // The end of the full path, which the field shows.
  const end = `/${said.replace(/^(?:~\/|(?:\.\.\/)+)/, "")}`
  return Object.entries(input).some(
    ([key, value]) =>
      key !== "description" &&
      isText(value) &&
      (value === said ||
        ((key === "file_path" || key === "notebook_path") &&
          value.endsWith(end))),
  )
}

/** The texts and the input of the card of a Claude tool call. */
export function claudeCard(
  toolName: string,
  input: JsonObject,
  {
    title,
    description = "",
    decisionReason,
  }: { title?: string; description?: string; decisionReason?: string },
) {
  // The card shows the plan itself, from the input.
  if (toolName === EXIT_PLAN_TOOL) {
    return { question: "Build the plan?", effect: "", fields: [], input }
  }
  const question = title ?? `Claude wants to use ${toolName}.`
  const fields = fieldsOf(toolName, input, description)
  return shownCall(
    {
      question: flat(question),
      effect: repeats(description, input) ? [] : line(description),
      fields: [...whyField(decisionReason, toolName, fields), ...fields],
    },
    input,
  )
}
