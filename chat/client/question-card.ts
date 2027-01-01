// The question card of a thread (thread screens spec 5.4): the answer that
// the owner builds on the open card, the command that sends it, and the
// line that a closed question leaves in its turn. The open card itself is
// `openCardOf` of ./open-card. Pure: no React, no DOM, no clock.
import {
  plainTitle,
  type QuestionCard,
  type QuestionItem,
  type QuestionReply,
} from "../protocol"

/**
 * The answer of the owner to one question while the card is open: the
 * picked labels, or a text of the owner's own. A pick clears the text, and
 * a text clears the picks, so a reply is always one or the other.
 */
export type QuestionDraft = { labels: string[]; text: string }

export const EMPTY_DRAFT: QuestionDraft = { labels: [], text: "" }

/** The number beside the text field doubles as its keyboard shortcut. */
export function answerFieldNumber(item: QuestionItem): number | null {
  return item.options.length === 0 ? null : item.options.length + 1
}

/** The draft after a pick of `label`: one for a single choice, a toggle for many. */
export function pickOption(
  item: QuestionItem,
  draft: QuestionDraft,
  label: string,
): QuestionDraft {
  if (!item.multiSelect) return { labels: [label], text: "" }
  const on = draft.labels.includes(label)
  const labels = on
    ? draft.labels.filter((l) => l !== label)
    : [...draft.labels, label]
  // The order of the options, not the order of the clicks.
  const order = item.options.map((option) => option.label)
  labels.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return { labels, text: "" }
}

/** The draft with the owner's own text. A text that is not blank clears the picks. */
export function typeAnswer(draft: QuestionDraft, text: string): QuestionDraft {
  return { labels: text.trim() === "" ? draft.labels : [], text }
}

/** The reply of one draft, or null when the owner has not answered it. */
export function questionReplyOf(draft: QuestionDraft): QuestionReply | null {
  const text = draft.text.trim()
  if (text !== "") return { text }
  if (draft.labels.length > 0) return { labels: draft.labels }
  return null
}

/** The text of a reply: its labels ("Unit tests, Replay"), its text, or "Skipped". */
export function replyText(reply: QuestionReply): string {
  if ("skipped" in reply) return "Skipped"
  if ("text" in reply) return reply.text
  return reply.labels.join(", ")
}

/** The text of a draft for the review, or null while it has no reply. */
export function draftText(draft: QuestionDraft): string | null {
  const reply = questionReplyOf(draft)
  return reply === null ? null : replyText(reply)
}

/**
 * The answer of `question.answer`: one reply for each question, in order.
 * Null until each question has one.
 */
export function answerOf(
  drafts: readonly QuestionDraft[],
): { answers: QuestionReply[] } | null {
  const answers: QuestionReply[] = []
  for (const draft of drafts) {
    const reply = questionReplyOf(draft)
    if (reply === null) return null
    answers.push(reply)
  }
  return answers.length === 0 ? null : { answers }
}

/** One question of an answered card, and what the owner said to it. */
export type AnsweredRow = {
  question: string
  /** The picked labels ("Unit tests, Replay"), the own text, or "Skipped". */
  answer: string
  /** The description of a single pick. Null for many picks or a text. */
  detail: string | null
  /** True when the owner skipped this one question and answered the others. */
  skipped: boolean
}

/** The card that an answered question leaves in its turn. */
export type AnsweredQuestion = {
  kind: "question"
  id: string
  /** "You answered", or "You answered 3 questions". */
  title: string
  rows: AnsweredRow[]
}

function answeredRow(item: QuestionItem, reply: QuestionReply): AnsweredRow {
  const labels = "labels" in reply ? reply.labels : []
  const [only] = labels
  const detail =
    labels.length === 1
      ? (item.options.find((option) => option.label === only)?.description ??
        null)
      : null
  return {
    question: item.question,
    answer: replyText(reply),
    detail: detail === null || detail.trim() === "" ? null : detail,
    skipped: "skipped" in reply,
  }
}

/** The line of a closed question in its turn, as `ThreadLine` writes one. */
export type QuestionLine = {
  kind: "skipped" | "unanswered"
  text: string
}

/**
 * What a question leaves in its turn: the answered card, the skip line, or
 * the line of a turn that ended first. Null while it waits: then it shows
 * as the open card, in place of the composer.
 */
export function closedQuestionOf(
  card: QuestionCard,
): AnsweredQuestion | QuestionLine | null {
  const { questions } = card.event
  switch (card.state) {
    case "pending":
      return null
    case "answered": {
      const answers = card.answers ?? []
      const rows = questions.flatMap((item, index) => {
        const reply = answers[index]
        return reply === undefined ? [] : [answeredRow(item, reply)]
      })
      // A question that the owner skipped among others is no answer.
      const answered = rows.filter((row) => !row.skipped).length
      return {
        kind: "question",
        id: card.event.id,
        title:
          answered <= 1 ? "You answered" : `You answered ${answered} questions`,
        rows,
      }
    }
    case "skipped": {
      const [first] = questions
      return {
        kind: "skipped",
        text:
          questions.length === 1 && first !== undefined
            ? `You skipped the question: ${plainTitle(first.question) ?? ""}`
            : `You skipped ${questions.length} questions.`,
      }
    }
    case "cancelled": {
      const [first] = questions
      return {
        kind: "unanswered",
        text:
          questions.length === 1 && first !== undefined
            ? `Closed before you answered: ${plainTitle(first.question) ?? ""}`
            : `Closed before you answered ${questions.length} questions.`,
      }
    }
    // A close state from a newer runner: the card closed with no answer
    // that this reader can show.
    case "closed":
      return { kind: "unanswered", text: "The question closed." }
  }
}
