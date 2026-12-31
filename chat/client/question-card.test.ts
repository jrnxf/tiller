// Each test name is the bug that it guards, as docs/testing.md asks. The
// names come from the question card issue (thread screens, issue 11).
import { expect, test } from "bun:test"

import { checkReplies } from "../protocol"
import { openCardOf } from "./open-card"
import {
  answerFieldNumber,
  answerOf,
  EMPTY_DRAFT,
  pickOption,
  typeAnswer,
  type QuestionDraft,
} from "./question-card"
import { initialThreadLog, reduceThreadLog, type ThreadLog } from "./thread-log"
import { threadTurns } from "./thread-turns"

import type { QuestionItem } from "../protocol"

type Body = { type: string } & Record<string, unknown>

function play(bodies: Body[]): ThreadLog {
  return bodies.reduce((log, body, index) => {
    const event: Body = {
      ...body,
      seq: index + 1,
      loggedAt: 1000,
      turnId: "t1",
    }
    return reduceThreadLog(log, {
      type: "frame",
      frame: {
        type: "event",
        cursor: `log:${index + 1}`,
        event,
      },
    })
  }, initialThreadLog())
}

const migration: QuestionItem = {
  question: "How should I land the migration?",
  header: "Migration",
  multiSelect: false,
  options: [
    { label: "Run it now", description: "Restarts the database." },
    { label: "Wait for tonight", description: "Runs at 02:00." },
  ],
}

const tests: QuestionItem = {
  question: "Which tests should I run?",
  header: "Tests",
  multiSelect: true,
  options: [
    { label: "Unit tests", description: "About 40s." },
    { label: "Browser tests", description: "About 4m." },
    { label: "Replay the tape", description: "The real run." },
  ],
}

function asked(questions: QuestionItem[]): Body[] {
  return [
    { type: "user.message", text: "Land the fix." },
    {
      type: "question",
      id: "q1",
      step: null,
      toolUseId: "toolu_1",
      questions,
      state: "pending",
    },
  ]
}

function closed(
  questions: QuestionItem[],
  update: Record<string, unknown>,
): ThreadLog {
  return play([
    ...asked(questions),
    { type: "question.update", id: "q1", ...update },
  ])
}

test("a question with no options cannot be answered in the app", () => {
  const item = {
    ...migration,
    id: "time",
    question: "When should I run it?",
    options: [],
  }
  const card = openCardOf(play(asked([item])).entries)
  if (card?.kind !== "question") throw new Error("Missing question card")
  const [question] = card.questions
  if (question === undefined) throw new Error("Missing question")
  expect(question.id).toBe("time")
  expect(answerFieldNumber(question)).toBeNull()
  const reply = answerOf([typeAnswer(EMPTY_DRAFT, "Tonight")])
  if (reply === null) throw new Error("Missing answer")
  expect(reply.answers).toEqual([{ text: "Tonight" }])
  expect(checkReplies(card.questions, reply.answers)).toBeNull()
  expect(checkReplies(card.questions, [{ skipped: true }])).toBeNull()
  expect(checkReplies(card.questions, [{ labels: ["Tonight"] }])).not.toBeNull()
})

test("a waiting question opens the card in place of the composer", () => {
  const log = play(asked([migration, tests]))
  const card = openCardOf(log.entries)
  expect(card).toMatchObject({ kind: "question", id: "q1" })
  expect(card?.kind === "question" ? card.questions : null).toHaveLength(2)
  expect(threadTurns({ log, now: 2000 })[0]?.answers).toEqual([])
})

test("an answered question leaves its answers, not an open card", () => {
  const log = closed([migration, tests], {
    state: "answered",
    answers: [
      { labels: ["Wait for tonight"] },
      { labels: ["Unit tests", "Replay the tape"] },
    ],
  })
  expect(openCardOf(log.entries)).toBeNull()
  expect(
    threadTurns({ log, now: 2000 })[0]?.answers.map(({ row }) => row),
  ).toEqual([
    {
      kind: "question",
      id: "q1",
      title: "You answered 2 questions",
      rows: [
        {
          question: migration.question,
          answer: "Wait for tonight",
          detail: "Runs at 02:00.",
          skipped: false,
        },
        {
          question: tests.question,
          answer: "Unit tests, Replay the tape",
          detail: null,
          skipped: false,
        },
      ],
    },
  ])
})

test("a skipped question leaves the skip line, not an answer", () => {
  const log = closed([migration], { state: "skipped", answers: null })
  expect(openCardOf(log.entries)).toBeNull()
  expect(
    threadTurns({ log, now: 2000 })[0]?.answers.map(({ row }) => row),
  ).toMatchObject([
    {
      kind: "skipped",
      text: `You skipped the question: ${migration.question}`,
    },
  ])
})

test("a question that its turn cancelled shows as unanswered", () => {
  const log = closed([migration], { state: "cancelled", answers: null })
  expect(openCardOf(log.entries)).toBeNull()
  expect(
    threadTurns({ log, now: 2000 })[0]?.answers.map(({ row }) => row),
  ).toMatchObject([
    {
      kind: "unanswered",
      text: `Closed before you answered: ${migration.question}`,
    },
  ])
})

test("the answer of a card with many questions holds one reply for each", () => {
  const branch: QuestionItem = { ...migration, question: "Which branch?" }
  let drafts: QuestionDraft[] = [EMPTY_DRAFT, EMPTY_DRAFT, EMPTY_DRAFT]
  const set = (index: number, draft: QuestionDraft) => {
    drafts = drafts.map((d, i) => (i === index ? draft : d))
  }
  set(0, pickOption(migration, EMPTY_DRAFT, "Run it now"))
  // Picks in another order come back in the order of the options.
  set(1, pickOption(tests, EMPTY_DRAFT, "Replay the tape"))
  set(1, pickOption(tests, drafts[1] ?? EMPTY_DRAFT, "Unit tests"))
  // Not every question has a reply yet.
  expect(answerOf(drafts)).toBeNull()
  // An own text replaces the pick of its question.
  set(2, pickOption(branch, EMPTY_DRAFT, "Run it now"))
  set(2, typeAnswer(drafts[2] ?? EMPTY_DRAFT, "  the open PR  "))
  expect(answerOf(drafts)).toEqual({
    answers: [
      { labels: ["Run it now"] },
      { labels: ["Unit tests", "Replay the tape"] },
      { text: "the open PR" },
    ],
  })
})
