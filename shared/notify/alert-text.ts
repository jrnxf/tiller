// The words of an alert of the phone app (phone app spec 5.5): the title of the
// thread, then the kind and the place, then the text. They hold the command of
// an approval and the words of a question, so they go only in the box that one
// phone opens (apple-push.ts).
//
// The phone app reads the box with the type of this file, so it needs no Node.
import {
  HIDDEN_CHAR,
  plainTitle,
  type QuestionEvent,
  repositoryLabel,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import { approvalFit, type AskingThread } from "./approval-fit"

import type { ThreadPush } from "./thread-push"

/** What a thread tells. */
export type AlertKind = "approval" | "question" | "failed" | "done"

/** The JSON in the box of an alert. */
export type AppleBox = {
  title: string
  /** The kind and the place: "Approval · games on Mac". Empty with no thread. */
  subtitle: string
  body: string
  /** The thread that a tap opens, or null. */
  thread: string | null
  /**
   * What the thread tells, or null with no thread. An approval and a question
   * are time sensitive on the phone.
   */
  kind: AlertKind | null
  /** The id of an approval that waits. */
  approval?: string
  /**
   * The body is the whole of what an approve allows (approval-fit.ts), so the
   * alert has an Approve button. With false it has only Open.
   */
  answerable: boolean
}

const KINDS: Record<AlertKind, string> = {
  approval: "Approval",
  question: "Question",
  failed: "Failed",
  done: "Done",
}

const hidden = new RegExp(HIDDEN_CHAR.source, "gu")

/** One line of text with no hidden character, for words that nobody approves. */
const oneLine = (text: string) =>
  text.replaceAll(hidden, " ").replaceAll(/\s+/g, " ").trim()

/** "games on Mac": the name of the repository, with no owner, and the machine. */
function placeText({ place }: AskingThread, machine: string): string {
  const name = repositoryLabel(place)?.split("/").at(-1) ?? ""
  return name === "" ? machine : `${name} on ${machine}`
}

/** "How? Run it now, Wait or Skip it". More than one question gives the count. */
function questionText({ questions }: QuestionEvent): string {
  const [first] = questions
  if (first === undefined) return ""
  if (questions.length > 1) {
    return `${oneLine(first.question)}\n${questions.length} questions`
  }
  const labels = first.options.map((option) => oneLine(option.label))
  const last = labels.pop()
  const choices =
    labels.length === 0 ? (last ?? "") : `${labels.join(", ")} or ${last}`
  return `${oneLine(first.question)} ${choices}`.trim()
}

/** The alert of what a thread tells. */
export function threadAlert(
  { card, title }: ThreadPush,
  thread: AskingThread & Pick<ThreadSummary, "id" | "state">,
  machine: string,
): AppleBox {
  const kind = card?.type ?? (thread.state === "failed" ? "failed" : "done")
  const box: AppleBox = {
    title: oneLine(plainTitle(title) ?? title),
    subtitle: oneLine(`${KINDS[kind]} · ${placeText(thread, machine)}`),
    body:
      kind === "failed" ? "Open it to see why." : "Open it to read the answer.",
    thread: thread.id,
    kind,
    answerable: false,
  }
  if (card?.type === "question") return { ...box, body: questionText(card) }
  if (card?.type !== "approval") return box
  const { fits, text } = approvalFit(card, thread)
  // Apple reads a percent sign in the body of an alert as a format, and takes
  // it out, so `date +%s` can show as another command.
  const answerable = fits && !text.includes("%")
  return { ...box, body: text, approval: card.id, answerable }
}
