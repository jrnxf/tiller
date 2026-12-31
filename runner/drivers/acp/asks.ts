// The card of an ACP permission request: the facts of the call, so the owner
// sees what an Approve allows. The title is the agent's own words, so the raw
// input and the content of the call always show too. ACP fixes no form for
// the raw input: each key that the card has no word for shows as it is.
import { ENTRY_MAX_BYTES, eventBytes } from "@jrnxf/tiller/chat/protocol"

import { AskRefused, type ApprovalAsk } from "../../queue/types"
import { unwritableCall, writable } from "../../thread/cut"
import {
  changeFields,
  flat,
  isText,
  join,
  nameOf,
  partsOf,
  rawField,
  short,
  shownCall,
  textOf,
  valueOf,
} from "../shown"
import { bare, TITLE_KEYS } from "./details"
import { toolView } from "./map"

import type {
  PermissionOption,
  ToolCallContent,
} from "@agentclientprotocol/sdk"
import type { ApprovalOptionKind } from "@jrnxf/tiller/chat/protocol"

import type { Field } from "../shown"
import type { SaidCall } from "./map"

// The keys of a raw input that repeat a part of the call that ACP names. A
// row goes away only when its value is the same as the one that shows. Under
// another key the same value can mean another thing, so that row stays.
const PATH_KEYS = [
  "file_path",
  "filePath",
  "filepath",
  "path",
  "abs_path",
  "absolute_path",
]
const OLD_KEYS = ["old_string", "oldString", "old_text", "oldText"]
const NEW_KEYS = ["new_string", "newString", "new_text", "newText", "content"]

/** The label of an option that the agent gave no name. */
const kindLabels: Record<ApprovalOptionKind, string> = {
  allow_once: "Allow",
  allow_always: "Always allow",
  reject_once: "Deny",
  reject_always: "Always deny",
}

/** What an option does, behind a label that does not say it. */
const kindWords: Record<ApprovalOptionKind, string> = {
  ...kindLabels,
  allow_once: "Allow once",
  reject_once: "Deny once",
}

const YES = "allow|yes|approve|accept|ok|okay|proceed|confirm|grant|permit"
const NO =
  "deny|no|not|never|reject|refuse|decline|cancel|block|stop|don['’]?t|skip"
const saysYes = new RegExp(`\\b(?:${YES})\\b`, "i")
const saysNo = new RegExp(`\\b(?:${NO})\\b`, "i")
const saysLasting =
  /\b(?:always|forever|permanent(?:ly)?|session|project|again|all|every)\b/i
const namesAlways = {
  allow_always: /^(?:always (?:allow|approve)|(?:allow|approve) always)\b/i,
  reject_always: /^(?:always (?:deny|reject)|(?:deny|reject) always)\b/i,
}

/**
 * True when the label of an option already says its kind. The agent writes
 * the label, and the kind says what the answer does. An allow must say so: a
 * label such as "Close" gives no sign that it allows the call.
 */
function saysKind(label: string, kind: ApprovalOptionKind): boolean {
  switch (kind) {
    case "allow_once":
      return (
        saysYes.test(label) && !saysNo.test(label) && !saysLasting.test(label)
      )
    case "reject_once":
      return !saysYes.test(label) || saysNo.test(label)
    default:
      return namesAlways[kind].test(label)
  }
}

/** The kinds of call whose location is a file. */
const fileKinds = new Set(["read", "edit", "delete"])

/**
 * The longest name that the card reads in one of its short places: a title,
 * a label or the name of the tool. A longer one is cut there in any case, and
 * a title of 30 MB took the runner 5s for each read of it.
 */
const NAME_MAX = 10_000
const clip = (text: string) =>
  text.length > NAME_MAX ? `${text.slice(0, NAME_MAX)} (cut)` : text

/** True when `show`, a short place of the card, takes the text with no cut. */
const fits = (text: string, show: typeof flat) =>
  text.length <= NAME_MAX && textOf(show(text)) === textOf(partsOf(text))

/** The rows of a content item that is not a change to a file. */
function contentFields(
  one: Exclude<ToolCallContent, { type: "diff" }>,
): Field[] {
  if (one.type === "terminal") {
    return [{ label: "Terminal", value: nameOf(one.terminalId) }]
  }
  if (one.type === "session") {
    return [{ label: "Session", value: nameOf(one.sessionId) }]
  }
  const block = one.content
  switch (block.type) {
    case "text":
      return [{ label: "Details", value: valueOf(block.text) }]
    case "resource_link":
      return [
        { label: "Link", value: nameOf(block.uri) },
        ...(block.title
          ? [{ label: "Link title", value: valueOf(block.title) }]
          : []),
        ...(block.description
          ? [{ label: "Link description", value: valueOf(block.description) }]
          : []),
      ]
    case "resource":
      return "text" in block.resource
        ? [
            { label: "Address", value: nameOf(block.resource.uri) },
            { label: "Details", value: valueOf(block.resource.text) },
          ]
        : [{ label: "Not shown", value: nameOf(block.resource.uri) }]
    default:
      return [{ label: "Not shown", value: nameOf(block.mimeType) }]
  }
}

/** The title of a call in the line that says that the runner denied it. */
export function shownTitle({ call }: SaidCall): string {
  const title = bare((call.title ?? "").trim())
  return textOf(short(clip(title === "" ? toolView(call).name : title)))
}

/** The question and the fields of a call, whole. */
function textsOf(agent: string, { call, lost: parts }: SaidCall) {
  const lost = parts.content + parts.locations
  const title = (call.title ?? "").trim()
  const said = bare(title)
  // The place of the title shows all of it, and it has one line.
  const whole = fits(title, flat) && !/[\n\t]/.test(said)
  const { rawInput: raw, content = [], kind } = call
  const object = raw !== null && typeof raw === "object" && !Array.isArray(raw)
  const input = new Map(object ? Object.entries(raw) : [])

  const items = content ?? []
  const diffs = items.filter((one) => one.type === "diff")
  const changed = new Set(diffs.map((one) => one.path))
  const located = new Set((call.locations ?? []).map((one) => one.path))
  const under = (keys: readonly string[]) => [
    ...new Set(keys.map((key) => input.get(key)).filter(isText)),
  ]
  const drop = (keys: readonly string[]) => {
    for (const key of keys) if (isText(input.get(key))) input.delete(key)
  }
  const [path, ...morePaths] = under(PATH_KEYS)
  const olds = under(OLD_KEYS)
  const news = under(NEW_KEYS)
  if (olds.length > 0 || news.length > 0) {
    // A change repeats one diff as a whole, or its rows stay: a path of one
    // diff with the text of another is a change that no diff shows.
    const repeated = diffs.some(
      (one) =>
        [path ?? one.path, ...morePaths].every((it) => it === one.path) &&
        olds.every((text) => text === (one.oldText ?? "")) &&
        news.every((text) => text === one.newText),
    )
    if (repeated) for (const keys of [PATH_KEYS, OLD_KEYS, NEW_KEYS]) drop(keys)
  } else if (
    path !== undefined &&
    // Two keys with two paths, such as a source and a target.
    morePaths.length === 0 &&
    (changed.has(path) || located.has(path))
  ) {
    drop(PATH_KEYS)
  }
  for (const key of TITLE_KEYS) {
    const value = input.get(key)
    if (whole && (value === title || value === said)) input.delete(key)
  }

  let command: string | null = null
  const given = input.get("command")
  if (kind === "execute" && isText(given) && given.trim() !== "") {
    command = given
    input.delete("command")
  }
  // A title that is the command: one of the two shows. The command stays when
  // it has lines, or when it is too long for the place of the title.
  const repeats = command !== null && command.trim() === said
  if (repeats && whole) command = null

  // The texts that show already. A text of the content has no name of its
  // own, so the same text in another row takes nothing away.
  const shown = new Set([said, title, command ?? "", ...input.values()])
  const others = items.filter((one) => one.type !== "diff")
  const details = others.filter(
    (one) =>
      one.type !== "content" ||
      one.content.type !== "text" ||
      !(one.content.text.trim() === "" || shown.has(one.content.text)),
  )

  const paths = [...located].filter(
    (path) => !changed.has(path) && !(whole && path === said),
  )
  const noun = fileKinds.has(kind ?? "") ? "File" : "Path"
  const { name } = toolView(call)
  const fields: Field[] = [
    ...(call.name && call.name !== name
      ? [{ label: "Tool", value: nameOf(call.name) }]
      : []),
    ...(lost > 0
      ? [
          {
            label: "Not shown",
            value: [
              lost === 1
                ? "1 part of the call that this app cannot read"
                : `${lost} parts of the call that this app cannot read`,
            ],
          },
        ]
      : []),
    // A title that is cut above shows whole here.
    ...(repeats || fits(title, flat)
      ? []
      : [{ label: "Title", value: valueOf(title) }]),
    ...(paths.length === 0
      ? []
      : [
          {
            label: paths.length === 1 ? noun : `${noun}s`,
            value: nameOf(paths),
          },
        ]),
    ...[...input].map(([key, value]) => rawField(key, value)),
    ...(object || raw === undefined || raw === null
      ? []
      : [{ label: "Input", value: valueOf(raw) }]),
    ...details.flatMap(contentFields),
    ...diffs.flatMap(({ path, oldText, newText }, index) => {
      const mark = diffs.length === 1 ? "" : ` ${index + 1}`
      return [
        // One change under a title that is its path.
        ...(whole && path === said && diffs.length === 1
          ? []
          : [{ label: `File${mark}`, value: nameOf(path) }]),
        ...changeFields(oldText ?? "", newText, mark),
      ]
    }),
    ...(command === null
      ? []
      : [{ label: "Command", value: valueOf(command) }]),
  ]
  const question =
    title === ""
      ? `${agent} asks for permission.`
      : !repeats
        ? title
        : whole
          ? said
          : `${agent} wants to run a command.`
  return { question: flat(clip(question)), fields }
}

/**
 * The option of the agent behind an id of the card. The card counts the
 * options, and no id of the agent goes on it: the redaction can make two ids
 * the same, and a Deny would then name the Allow.
 */
export const offeredAs = (
  id: string,
  offered: readonly PermissionOption[],
): PermissionOption | undefined =>
  offered.find((_, index) => String(index) === id)

/**
 * The approval of an ACP call, with the answers of the agent. It throws
 * `AskRefused` for a call that the card cannot show: the driver then rejects
 * the call, and a line tells the owner why.
 */
export function approvalAsk(
  agent: string,
  asked: SaidCall & { step: number | null },
  offered: readonly PermissionOption[],
): ApprovalAsk {
  const { step, call } = asked
  const { name, input } = toolView(call)
  const toolName = textOf(short(clip(name)))
  // Before the card: a very deep value makes each later step slow, or throws.
  if (!writable({ input: call.rawInput })) {
    throw new AskRefused(unwritableCall(toolName))
  }
  let ask: ApprovalAsk
  try {
    const { question, fields } = textsOf(agent, asked)
    const names = offered.map(({ name, kind }) =>
      name.trim() === "" ? kindLabels[kind] : name,
    )
    // The kind goes last, after the cut, so no label can hide it.
    const labels = offered.map(({ kind }, index) => {
      const name = clip(names[index] ?? "")
      const label = short(name)
      return saysKind(name.trim(), kind)
        ? label
        : join(label, ` · ${kindWords[kind]}`)
    })
    // What an "always" allows is in its label, so a cut label shows whole.
    const long = names.flatMap((name, index) =>
      fits(name, short)
        ? []
        : [{ label: `Option ${index + 1}`, value: partsOf(name) }],
    )
    ask = {
      step,
      toolName,
      toolUseId: call.toolCallId,
      reason: null,
      ...shownCall(
        {
          question,
          effect: [],
          fields: [...long, ...fields],
          ...(offered.length > 0 ? { options: labels } : {}),
        },
        input,
      ),
      body: null,
      calls: 1,
      ...(offered.length > 0
        ? {
            options: offered.map(({ kind }, index) => ({
              // `offeredAs` reads it back.
              id: String(index),
              label: textOf(labels[index] ?? []),
              kind,
            })),
          }
        : {}),
    }
  } catch {
    throw new AskRefused(
      `The runner denied this ${toolName} call, and the owner did not see it: the runner could not make its card.`,
    )
  }
  // The id of the call and the answers stay whole, so only they can still
  // take the card over the limit, where the host would cut it with no mark.
  if (eventBytes(ask) > ENTRY_MAX_BYTES - ID_BYTES) {
    throw new AskRefused(
      `The runner denied this ${toolName} call, and the owner did not see it: its answers are too long for a card.`,
    )
  }
  return ask
}

/** The room for the type, the id and the state that the host adds. */
const ID_BYTES = 256
