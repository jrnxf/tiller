// The card that waits for the owner now (thread screens spec 5.4, issue 04):
// an approval with no answer yet, or a question. The owner label, the cards
// in the thread and the rows that answer a card in place all read this one
// view model. Pure: no React, no DOM, no clock.
import {
  approvalGrantSchema,
  approvalPartsReadSchema,
  replayQuestions,
} from "../protocol"

import type {
  ApprovalEvent,
  ApprovalField,
  ApprovalGrant,
  ApprovalOption,
  ApprovalParts,
  ApprovalPullRequest,
  ApprovalUpdateEvent,
  ChangeSummary,
  Entry,
  JsonObject,
  QuestionItem,
  TextPart,
} from "../protocol"

/** An approval that has no `approval.update` yet. */
export type OpenApprovalCard = {
  kind: "approval"
  /** The id of the approval, for `approval.answer`. */
  id: string
  /** The `seq` of the `approval` entry. */
  seq: number
  /** The turn of the approval, when its entry names one. */
  turn: string | null
  /** The platform name of the tool, as `pr.open`. */
  toolName: string
  question: string
  effect: string
  /** The answers of the approval. Absent: Approve and Deny. */
  options?: ApprovalOption[]
  /** How far the lasting answer reaches, in words of the runner. */
  grant?: ApprovalGrant
  /**
   * The fields of the card, such as the command of a Bash call. Absent in a
   * card that a source builds by hand.
   */
  fields?: ApprovalField[]
  /** The pull request of a `pr.open` card of the host. */
  pullRequest?: ApprovalPullRequest | null
  /** The size of the changes of the card. */
  changes?: ChangeSummary | null
  /**
   * The input of the call, and the calls that one answer covers: the rule of
   * a request that fits in an alert reads both (shared/notify/approval-fit).
   */
  input?: JsonObject
  calls?: number
  /** The texts in pieces, with each hidden character apart. */
  parts?: ApprovalParts
  /** The agent finished a plan, and the card asks to build it. */
  plan?: PlanAsk
}

/** What the card of a finished plan shows and offers. */
export type PlanAsk = {
  /** The plan, in Markdown. */
  text: string
  /** One answer for each mode that can build the plan. The first one leads. */
  builds: (ApprovalOption & { mode: string })[]
  /** "Keep planning". */
  keep: ApprovalOption
}

/**
 * A question of the agent: a `question` event with no `question.update`
 * yet (protocol question 7.6). It holds one to four questions.
 */
export type OpenQuestionCard = {
  kind: "question"
  /** The id of the question event, for `question.answer`. */
  id: string
  /** The first question, in its short form ("Answer: now, or tonight?"). */
  question: string
  /** The labels of the options of the first question, in their order. */
  choices: string[]
  /** Each question of the event, in order. */
  questions: QuestionItem[]
  /** The `seq` of the `question` entry. */
  seq?: number
  /** The turn of the question, when its entry names one. */
  turn?: string | null
}

export type OpenCard = OpenApprovalCard | OpenQuestionCard

export function isApprovalEvent(event: {
  type: string
}): event is ApprovalEvent {
  return event.type === "approval"
}

export function isApprovalUpdateEvent(event: {
  type: string
}): event is ApprovalUpdateEvent {
  return event.type === "approval.update"
}

/**
 * The pieces of the texts of an approval, as the card can draw them. The
 * log does not check them, so each list is checked here: a list with a
 * piece that is not text or a hidden character reads as absent, and the
 * card shows that text as it is. A card never fails to show for its
 * pieces.
 */
function partsOf(raw: unknown): { parts?: ApprovalParts } {
  const checked = approvalPartsReadSchema.safeParse(raw)
  if (!checked.success) return {}
  const { question, effect, fields, options } = checked.data
  const parts: ApprovalParts = {
    ...(question === undefined ? {} : { question }),
    ...(effect === undefined ? {} : { effect }),
    ...(fields === undefined ? {} : { fields }),
    ...(options === undefined ? {} : { options }),
  }
  return Object.keys(parts).length === 0 ? {} : { parts }
}

/**
 * The pieces of the item at `index` of a list of pieces (the label of an
 * option, the value of a field), when the list matches the list of texts by
 * its length. A list that does not match leaves each text as it is. The
 * card, the owner label and the rows read the pieces through this one rule.
 */
export function partsAt(
  list: readonly (readonly TextPart[])[] | undefined,
  index: number,
  length: number,
): readonly TextPart[] | undefined {
  if (!Array.isArray(list) || list.length !== length) return undefined
  const parts = list[index]
  // An empty item leaves its text as it is too: it would show an empty
  // button for a label with text.
  return parts !== undefined && parts.length > 0 ? parts : undefined
}

/**
 * The plan of an approval, or null for any other call. A plan is known by its
 * options, because each allow option names the mode that builds it. It is not
 * known by the name of the tool, which is of one provider.
 */
function planOf(event: ApprovalEvent): PlanAsk | null {
  const options = event.options ?? []
  const builds = options.flatMap((option) =>
    option.kind === "allow_once" && option.mode !== undefined
      ? [{ ...option, mode: option.mode }]
      : [],
  )
  const keep = options.find((option) => option.kind === "reject_once")
  if (builds.length === 0 || keep === undefined) return null
  const text = (event.input as JsonObject | undefined)?.["plan"]
  return { text: typeof text === "string" ? text.trim() : "", builds, keep }
}

/**
 * The parts of an entry that the open card reads. A log `Entry` fits, and
 * so does an entry of the thread view (`ThreadEntry`), whose turn is null
 * between two turns.
 */
export type OpenCardEntry = Pick<Entry, "seq" | "event"> & {
  turn?: string | null
}

/**
 * The card that waits for the owner now, from the entries of a thread in
 * their order, or null. An `approval` with no `approval.update` of its id is
 * open, and so is a `question` with no `question.update` of its id. The last
 * open one wins. An update in any state closes the card, `cancelled` too:
 * the turn ended before the owner answered.
 */
export function openCardOf(entries: readonly OpenCardEntry[]): OpenCard | null {
  // A question waits by the one rule of the log (`replayQuestions`): no
  // update of its id yet. Its place in the order is its first entry.
  const waiting = new Map(
    replayQuestions(entries.map((entry) => entry.event))
      .filter((card) => card.state === "pending")
      .map((card) => [card.event.id, card.event]),
  )
  const open = new Map<string, OpenCard>()
  for (const entry of entries) {
    const { event } = entry
    if (isApprovalEvent(event)) {
      const plan = planOf(event)
      const grant = approvalGrantSchema.safeParse(event.grant)
      open.delete(event.id)
      open.set(event.id, {
        kind: "approval",
        id: event.id,
        seq: entry.seq,
        turn: entry.turn ?? null,
        toolName: event.toolName,
        question: event.question,
        effect: event.effect,
        ...(event.options === undefined ? {} : { options: event.options }),
        ...(grant.success ? { grant: grant.data } : {}),
        // An older or a runner event can leave these out (rule 7).
        fields: Array.isArray(event.fields) ? event.fields : [],
        pullRequest: event.pullRequest ?? null,
        changes: event.changes ?? null,
        input: event.input,
        calls: event.calls,
        ...partsOf(event.parts),
        ...(plan === null ? {} : { plan }),
      })
    } else if (isApprovalUpdateEvent(event)) {
      open.delete(event.id)
    } else if (event.type === "question") {
      const id = (event as { id?: unknown }).id
      const question = typeof id === "string" ? waiting.get(id) : undefined
      if (question === undefined || open.has(question.id)) continue
      const { questions } = question
      const first = questions[0]
      open.set(question.id, {
        kind: "question",
        id: question.id,
        question: first?.question ?? "",
        choices: first?.options.map((option) => option.label) ?? [],
        questions,
        seq: entry.seq,
        turn: entry.turn ?? null,
      })
    }
  }
  let last: OpenCard | null = null
  for (const card of open.values()) last = card
  return last
}
