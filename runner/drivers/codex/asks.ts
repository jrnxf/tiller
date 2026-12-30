// The map of the Codex approvals and questions to the cards of the owner
// (more drivers spec, section 5.5). The shapes come from
// `codex app-server generate-ts`, Codex CLI 0.167.1. Each answer that the
// owner did not give is a decline or a cancel, never an accept.
import { HIDDEN_CHAR, questionItemsSchema } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { innerCommand } from "./map"

import type {
  ApprovalOption,
  ApprovalParts,
  JsonObject,
  QuestionItem,
  QuestionReply,
  TextPart,
} from "@jrnxf/tiller/chat/protocol"

import type {
  ApprovalAsk,
  ApprovalReply,
  QuestionAnswer,
} from "../../queue/types"

/** The answers of a command or a file change approval. */
export type Decision = "accept" | "acceptForSession" | "decline" | "cancel"

/**
 * The answers of an approval (spec section 2.5). The id is the answer.
 * The session answer names what it grants, as Codex CLI 0.167.1 does, and
 * a card with no session grant leaves it out.
 */
export function approvalOptions(session: string | null): ApprovalOption[] {
  return [
    { id: "accept", label: "Allow", kind: "allow_once" },
    ...(session === null
      ? []
      : [
          {
            id: "acceptForSession",
            label: session,
            kind: "allow_always" as const,
          },
        ]),
    { id: "decline", label: "Deny", kind: "reject_once" },
    { id: "cancel", label: "Deny and stop", kind: "reject_once" },
  ]
}

// Codex keeps a session grant in its process, and the driver keeps that
// process 2m after the last turn (driver.ts). The line is a fact of the
// card, not a line of the effect: the effect box scrolls, and a long
// command would hide the line below its fold.
export const SESSION_LINE =
  "A session grant lasts until the Codex process ends (2m after the last turn, or a runner restart), across turns."

const decisions: Partial<Record<string, Decision>> = {
  accept: "accept",
  acceptForSession: "acceptForSession",
  decline: "decline",
  cancel: "cancel",
}

/**
 * The Codex answer of the owner's reply. An option that the card did not
 * offer, or that is unknown, declines.
 */
export function decisionOf(
  reply: ApprovalReply,
  offered: readonly ApprovalOption[],
): Decision {
  if (reply.answer === "approve") return "accept"
  if (reply.answer === "deny") return "decline"
  const { option } = reply.answer
  if (!offered.some((one) => one.id === option)) return "decline"
  return decisions[option] ?? "decline"
}

/** The line for a note that cannot reach Codex with the answer. */
export const NO_NOTE_LINE = "Codex takes no note with an answer."

/** The steer that carries the owner's note after the answer. */
export function noteSteer(note: string) {
  return `My note on that approval: ${note}`
}

// The lines that the thread shows when the runner answers by itself.
export const SECRET_LINE =
  "Codex asked for a secret. Type it in Codex CLI, not here."
export const declineLines: Partial<Record<string, string>> = {
  "item/permissions/requestApproval":
    "Codex asked for more permissions. The runner declined: it cannot ask for them yet.",
  "mcpServer/elicitation/request":
    "An MCP server asked for input through Codex. The runner declined: it cannot ask for it yet.",
  execCommandApproval:
    "Codex asked for an approval in its old form. The runner declined it.",
  applyPatchApproval:
    "Codex asked for an approval in its old form. The runner declined it.",
}
export const UNFIT_QUESTION_LINE =
  "Codex asked a question that this app cannot show, so the runner gave it no answer."

/** The decline of each request that the owner never sees. */
export const declines: Partial<Record<string, unknown>> = {
  // Grants nothing, for this turn only.
  "item/permissions/requestApproval": { permissions: {}, scope: "turn" },
  "mcpServer/elicitation/request": {
    action: "decline",
    content: null,
    _meta: null,
  },
  // The v1 answer (`ReviewDecision`): deny, and the turn goes on.
  execCommandApproval: {
    decision: { denied: { rejection: "The runner declined it." } },
  },
  applyPatchApproval: {
    decision: { denied: { rejection: "The runner declined it." } },
  },
}

const onTurn = { turnId: z.string(), itemId: z.string() }
const commandApproval = z.looseObject({
  ...onTurn,
  // Older servers send no kind: it is then a command.
  kind: z.string().nullish(),
  reason: z.string().nullish(),
  command: z.string().nullish(),
  cwd: z.string().nullish(),
  networkApprovalContext: z
    .looseObject({ host: z.string(), protocol: z.string() })
    .nullish(),
  // Not in the 0.167.1 types of this request, but in the auto review of a
  // stdin write: read it if it comes.
  stdin: z.string().nullish(),
})
const fileApproval = z.looseObject({
  ...onTurn,
  reason: z.string().nullish(),
  grantRoot: z.string().nullish(),
})
const userInput = z.looseObject({
  ...onTurn,
  questions: z.array(
    z.looseObject({
      id: z.string(),
      header: z.string(),
      question: z.string(),
      // Not a strict boolean: a question that does not say false is secret.
      isSecret: z.unknown(),
      options: z
        .array(z.looseObject({ label: z.string(), description: z.string() }))
        .nullish(),
    }),
  ),
})

/** The place of an item in the thread: its step, if the map has one. */
export type ItemLookup = (itemId: string) => {
  step: number | null
  item: unknown
}

const fileChanges = z.looseObject({
  changes: z.array(
    z.looseObject({
      path: z.string(),
      kind: z.looseObject({ type: z.string() }),
    }),
  ),
})

// Each hidden character (`HIDDEN_CHAR`), found one after another. The app
// refuses a text piece that still holds one, with the same rule.
const hidden = new RegExp(HIDDEN_CHAR.source, "gu")

// The mark that opens a text escape, and the brackets that look like it.
// The text form escapes each one, so in an older app model text cannot
// pass off its own words as an escape. A newer app draws a hidden
// character as a chip, which no text can make, so there these stay text.
// The list cannot hold every lookalike (an ASCII "<" is one): the chip is
// the fix, and the list only narrows what an older app can be shown.
const opener =
  /[\u27E8\u2329\u3008\u276C\u27EA\uFE64\u2039\u29FC\u276E\u2989\u2991\uFF1C\u1438\u02C2\u16B2]/u

/**
 * Model text in pieces: each hidden character apart, as a chip of its
 * code point. With `lines`, a newline and a tab stay text.
 */
function partsOf(text: string, lines = false): TextPart[] {
  const parts: TextPart[] = []
  let from = 0
  for (const found of text.matchAll(hidden)) {
    const char = found[0]
    if (lines && (char === "\n" || char === "\t")) continue
    if (found.index > from) parts.push(text.slice(from, found.index))
    parts.push({ hidden: char.codePointAt(0) ?? 0 })
    from = found.index + char.length
  }
  if (from < text.length) parts.push(text.slice(from))
  return parts
}

/** The text escape of one code point, such as `⟨U+202E⟩`. */
function escapeOf(code: number): string {
  return `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`
}

/** One character of a string piece in the text form. */
function charText(char: string): string {
  return opener.test(char) ? escapeOf(char.codePointAt(0) ?? 0) : char
}

/** One piece in the text form. */
function pieceText(part: TextPart): string {
  if (typeof part !== "string") return escapeOf(part.hidden)
  return opener.test(part) ? Array.from(part, charText).join("") : part
}

/**
 * The text form of the pieces, for an older app and for a log line: each
 * chip as an escape such as `⟨U+202E⟩`, and each mark that opens an
 * escape as an escape too.
 */
function textOf(parts: readonly TextPart[]): string {
  return parts.map(pieceText).join("")
}

/** True when the text form of the pieces differs from their plain text. */
function escaped(parts: readonly TextPart[]): boolean {
  return parts.some((part) => typeof part !== "string" || opener.test(part))
}

/** The pieces after one another, with the runs of text joined. */
function join(...items: (string | readonly TextPart[])[]): TextPart[] {
  const parts: TextPart[] = []
  for (const part of items.flatMap((item) =>
    typeof item === "string" ? [item] : item,
  )) {
    const last = parts.at(-1)
    if (typeof part === "string" && typeof last === "string") {
      parts[parts.length - 1] = last + part
    } else if (part !== "") parts.push(part)
  }
  return parts
}

const CUT = " (cut)"

/**
 * The pieces, cut so that their text form holds at most `max` characters
 * with a mark. The cut never splits a chip, an escape or a surrogate pair.
 */
function capped(parts: readonly TextPart[], max: number): TextPart[] {
  if (textOf(parts).length <= max) return [...parts]
  const room = max - CUT.length
  const kept: TextPart[] = []
  let used = 0
  for (const part of parts) {
    if (typeof part !== "string") {
      const size = escapeOf(part.hidden).length
      if (used + size > room) break
      kept.push(part)
      used += size
      continue
    }
    let text = ""
    for (const char of part) {
      const size = charText(char).length
      if (used + size > room) break
      text += char
      used += size
    }
    if (text !== "") kept.push(text)
    if (text !== part) break
  }
  return join(kept, CUT)
}

/** The longest line of an effect, and of a value in a title or a label. */
export const EFFECT_MAX = 2000
const SHORT_MAX = 200

const line = (text: string) => capped(partsOf(text, true), EFFECT_MAX)
// A path, a folder or a host never needs a newline, so it shows one as a
// chip: a newline there cannot push the next line of the effect away.
const flat = (text: string) => capped(partsOf(text), EFFECT_MAX)
const short = (text: string) => capped(partsOf(text), SHORT_MAX)

/** The lines of an effect, with a newline between two. */
function lines(items: (readonly TextPart[] | null)[]): TextPart[] {
  return join(
    ...items
      .filter((item) => item !== null)
      .flatMap((item, index) => (index === 0 ? [item] : ["\n", item])),
  )
}

/** The texts of a card, in pieces. */
type ShownTexts = {
  question: TextPart[]
  effect: TextPart[]
  fields: { label: string; value: TextPart[] }[]
  /** The label of the session answer, or null when the card has none. */
  session: TextPart[] | null
}

/**
 * The texts of a card for the event: each text in its text form, and the
 * pieces when a text holds a chip or an escape. An older app reads the
 * text form, and a newer one draws the pieces.
 */
function shown({ question, effect, fields, session }: ShownTexts) {
  const options = approvalOptions(session === null ? null : textOf(session))
  const optionParts = options.map((option) =>
    option.kind === "allow_always" && session !== null
      ? session
      : [option.label],
  )
  const values = fields.map((field) => field.value)
  const pieces = [question, effect, ...values, ...optionParts]
  return {
    question: textOf(question),
    effect: textOf(effect),
    fields: fields.map(({ label, value }) => ({ label, value: textOf(value) })),
    options,
    ...(pieces.some(escaped)
      ? {
          parts: {
            question,
            effect,
            fields: values,
            options: optionParts,
          } satisfies ApprovalParts,
        }
      : {}),
  }
}

/** The kinds of a command approval that the card shows. */
const commandKinds = new Set(["command", "humanCommand"])

/** The line for a command approval of a kind that the card cannot show. */
export function unknownKindLine(kind: string) {
  return `Codex asked to approve an action of the kind "${textOf(short(kind))}", which this app cannot show. The runner declined it.`
}

/** The facts of a card: Codex's reason, apart from the title. */
function whyField(reason: string | null | undefined) {
  const text = reason?.trim()
  return text ? [{ label: "Why", value: line(text) }] : []
}

/** The facts of a card that offers a session grant. */
function sessionFields(reason: string | null | undefined) {
  return [...whyField(reason), { label: "Session", value: [SESSION_LINE] }]
}

/** A request that the card shows, or one that the runner declines. */
export type Asked =
  | { turnId: string; ask: ApprovalAsk }
  | { turnId: string; declined: string }

/**
 * The card of a command approval or a file change approval, with the
 * Codex turn that asks. The title says what Codex wants, and Codex's
 * reason is the "Why" field. Each value from the model shows its control
 * characters. A kind that the card cannot show is declined with a line.
 * Null when the request does not fit its shape.
 */
export function approvalAsk(
  method: string,
  params: unknown,
  lookup: ItemLookup,
): Asked | null {
  if (method === "item/commandExecution/requestApproval") {
    const one = commandApproval.safeParse(params)
    if (!one.success) return null
    const { turnId, itemId, reason, cwd, networkApprovalContext } = one.data
    const kind = one.data.kind ?? "command"
    const command =
      typeof one.data.command === "string"
        ? innerCommand(one.data.command)
        : null
    if (kind === "writeStdin") {
      const sent = one.data.stdin ?? command
      const texts = shown({
        question: ["Codex wants to send input to a running command."],
        effect: lines([
          cwd ? flat(`In ${cwd}`) : null,
          sent === null
            ? ["Codex did not show the input."]
            : capped(join("Input: ", partsOf(sent)), EFFECT_MAX),
        ]),
        fields: whyField(reason),
        // Codex names no session grant for input.
        session: null,
      })
      return {
        turnId,
        ask: {
          step: lookup(itemId).step,
          toolName: "Bash",
          toolUseId: itemId,
          input: {
            ...(sent === null ? {} : { stdin: sent }),
            ...(cwd ? { cwd } : {}),
          },
          reason: null,
          ...texts,
          body: null,
          calls: 1,
        },
      }
    }
    if (!commandKinds.has(kind)) {
      return { turnId, declined: unknownKindLine(kind) }
    }
    const host = networkApprovalContext?.host ?? null
    const input: JsonObject = {
      ...(command === null ? {} : { command }),
      ...(cwd ? { cwd } : {}),
      ...(host === null ? {} : { host }),
    }
    const texts = shown({
      question:
        command !== null
          ? join("Codex wants to run `", short(command), "`.")
          : host !== null
            ? join("Codex wants network access to `", short(host), "`.")
            : ["Codex wants to run a command."],
      effect: lines([
        cwd ? flat(`In ${cwd}`) : null,
        command === null ? null : line(`$ ${command}`),
        networkApprovalContext
          ? flat(
              `Network access to ${networkApprovalContext.host} (${networkApprovalContext.protocol})`,
            )
          : null,
      ]),
      fields: sessionFields(reason),
      session:
        host === null
          ? ["Allow this command for the rest of the session"]
          : join(
              "Allow network access to `",
              short(host),
              "` for the rest of the session",
            ),
    })
    return {
      turnId,
      ask: {
        step: lookup(itemId).step,
        toolName: "Bash",
        toolUseId: itemId,
        input,
        reason: null,
        ...texts,
        body: null,
        calls: 1,
      },
    }
  }
  if (method === "item/fileChange/requestApproval") {
    const one = fileApproval.safeParse(params)
    if (!one.success) return null
    const { turnId, itemId, reason, grantRoot } = one.data
    // The approval names the item, and the item holds the files.
    const found = lookup(itemId)
    const parsed = fileChanges.safeParse(found.item)
    const changes = parsed.success
      ? parsed.data.changes.map(({ path, kind }) => ({ path, kind: kind.type }))
      : []
    const only = changes.length === 1 ? changes[0] : undefined
    const texts = shown({
      question: only
        ? join("Codex wants to change `", short(only.path), "`.")
        : changes.length > 1
          ? [`Codex wants to change ${changes.length} files.`]
          : ["Codex wants to change files."],
      effect: lines([
        ...(changes.length === 0
          ? [["Codex did not name the files."]]
          : changes.map(({ path, kind }) => flat(`${kind} ${path}`))),
        grantRoot ? flat(`Write access to ${grantRoot}`) : null,
      ]),
      fields: sessionFields(reason),
      session: grantRoot
        ? join(
            "Allow writes under `",
            short(grantRoot),
            "` for the rest of the session",
          )
        : ["Allow changes to these files for the rest of the session"],
    })
    return {
      turnId,
      ask: {
        step: found.step,
        toolName: only ? "Edit" : "MultiEdit",
        toolUseId: itemId,
        input: { changes, ...(grantRoot ? { grantRoot } : {}) },
        reason: null,
        ...texts,
        body: null,
        calls: 1,
      },
    }
  }
  return null
}

/** A Codex question request, split into what the owner sees and the rest. */
export type QuestionPlan = {
  turnId: string
  itemId: string
  /** The id of each Codex question, secret or not, in order. */
  ids: string[]
  /** The items of the card, each with its Codex id. Empty when all are secret. */
  shown: (QuestionItem & { id: string })[]
  /** True when a question was secret. */
  secret: boolean
}

// The label that Codex offered for each label that the card shows, by
// card item. The card shows a label escaped and cut, and the owner's pick
// goes back to Codex as the label that Codex offered.
const offeredLabels = new WeakMap<object, ReadonlyMap<string, string>>()

/**
 * The plan of a question request. A question that is secret never goes
 * into `shown` (rule 6). Each text from the model is in its text form and
 * cut, as on an approval card: a question has no pieces for a chip. Null
 * when the request does not fit the card: the driver then answers it with
 * empty lists. Two labels that are the same after the cut do not fit.
 */
export function questionPlan(params: unknown): {
  plan: QuestionPlan | null
  ids: string[]
  turnId: string | null
} {
  const one = userInput.safeParse(params)
  if (!one.success) {
    const turnId = (params as { turnId?: unknown } | undefined)?.turnId
    return {
      plan: null,
      ids: [],
      turnId: typeof turnId === "string" ? turnId : null,
    }
  }
  const { turnId, itemId, questions } = one.data
  const ids = questions.map((question) => question.id)
  const shown = questions
    .filter((question) => question.isSecret === false)
    .map(({ id, header, question, options }) => {
      const choices = (options ?? []).map(({ label, description }) => ({
        offered: label,
        label: textOf(short(label)),
        description: textOf(line(description)),
      }))
      const item = {
        id,
        question: textOf(line(question)),
        header: textOf(short(header)),
        options: choices.map(({ label, description }) => ({
          label,
          description,
        })),
        multiSelect: false,
      }
      offeredLabels.set(
        item,
        new Map(choices.map(({ label, offered }) => [label, offered])),
      )
      return item
    })
  const unique = new Set(ids).size === ids.length
  const fits =
    unique &&
    ids.length > 0 &&
    (shown.length === 0 || questionItemsSchema.safeParse(shown).success)
  if (!fits) return { plan: null, ids, turnId }
  return {
    plan: { turnId, itemId, ids, shown, secret: shown.length < ids.length },
    ids,
    turnId,
  }
}

function valuesOf(
  reply: QuestionReply | undefined,
  offered: ReadonlyMap<string, string> | undefined,
): string[] {
  if (reply === undefined) return []
  if ("labels" in reply) {
    return reply.labels.map((label) => offered?.get(label) ?? label)
  }
  if ("text" in reply) return [reply.text]
  return []
}

/**
 * The Codex answer of the owner's answer. Each reply belongs to the card
 * item at its place, and goes back under that item's Codex id, with each
 * picked label as Codex offered it. A secret question, a skip and a
 * missing reply get an empty list.
 */
export function questionResult(
  ids: readonly string[],
  shown: readonly { id: string }[],
  answer: QuestionAnswer | null,
) {
  const answers: Record<string, { answers: string[] }> = {}
  for (const id of ids) answers[id] = { answers: [] }
  if (answer !== null && answer !== "skip") {
    for (const [index, item] of shown.entries()) {
      answers[item.id] = {
        answers: valuesOf(answer.answers[index], offeredLabels.get(item)),
      }
    }
  }
  return { answers }
}
