import { expect, test } from "bun:test"

import { previewOf } from "./automation-draft-view"
import { fakeDraft } from "./fake-source/automation-draft"
import { makeSentenceDraft } from "./sentence-draft"

import type {
  Automation,
  AutomationCreate,
  AutomationDraftAnswer,
} from "@jrnxf/tiller/chat/protocol"

const defaults = {
  runner: "runner-1",
  runnerName: "Studio Mac",
  provider: "claude",
  model: "",
  madeBy: { kind: "page" as const },
}
const at = { now: new Date("2027-03-01T08:00:00Z"), limits: null }

/** A field whose reads wait for the test, with a clock that it moves. */
function field(save: Promise<unknown> = Promise.resolve()) {
  const clock = { at: 0 }
  const reads: (() => Promise<void>)[] = []
  const created: AutomationCreate[] = []
  const told: unknown[] = []
  const draft = makeSentenceDraft({ now: () => clock.at })
  draft.use({
    read: (text) => {
      const wait = Promise.withResolvers<AutomationDraftAnswer>()
      reads.push(async () => {
        wait.resolve({ state: "read", draft: fakeDraft(text, "Europe/Paris") })
        await Bun.sleep(0)
      })
      return wait.promise
    },
    bodyOf: (read) => previewOf(read, defaults, at).create,
    create: async (body) => {
      created.push(body)
      await save
      return { id: "made" } as Automation
    },
    openForm: () => {},
    created: (_made, clear) => told.push({ clear }),
    failed: (message) => told.push({ message }),
  })
  return { draft, clock, reads, created, told }
}

// The bug: Enter goes to a draft that is not on the screen. The read got the
// time or the repository wrong, and an agent runs with it.
test("enter during the read makes an automation that the owner never saw", async () => {
  const { draft, clock, reads, created } = field()
  draft.setText("every morning run the tests")
  draft.submit()
  draft.submit()
  expect(draft.get().phase).toBe("reading")
  await reads[0]?.()
  expect(draft.get().phase).toBe("shown")
  // An Enter that was on its way when the preview came.
  draft.submit()
  expect(created).toEqual([])

  // The text changed under the preview: Enter must not create the old one.
  clock.at = 10_000
  draft.setText("remind me every evening")
  draft.submit()
  expect(created).toEqual([])
  await reads[1]?.()
  clock.at = 20_000
  draft.submit()
  draft.submit()
  expect(created.map(({ kind }) => kind)).toEqual(["reminder"])
})

// The bugs: the end of a save empties the field under the next sentence, or
// a refused save is lost in silence, because the owner typed on.
test("a save that ends while the owner types on keeps the text and tells a refusal", async () => {
  for (const [save, answer] of [
    [Promise.withResolvers<void>(), { clear: false }],
    [Promise.withResolvers<void>(), { message: "Over the limit." }],
  ] as const) {
    const { draft, clock, reads, told } = field(save.promise)
    draft.setText("every morning run the tests")
    draft.submit()
    await reads[0]?.()
    clock.at = 10_000
    draft.submit()
    draft.setText("remind me every evening")
    if ("clear" in answer) save.resolve()
    else save.reject(new Error(answer.message))
    await Bun.sleep(0)
    expect(told).toEqual([answer])
    expect(draft.get().phase).toBe("reading")
    draft.stop()
  }
})

// The bug: the draft of one Mac is saved for another one, with a folder that
// the other one does not have.
test("another runner reads the sentence again", async () => {
  const { draft, clock, reads, created } = field()
  draft.readBy("one")
  draft.setText("every morning run the tests")
  draft.submit()
  await reads[0]?.()
  clock.at = 10_000
  draft.readBy("two")
  draft.submit()
  expect(created).toEqual([])
  expect(reads).toHaveLength(2)
})

// The bug: a change during the save makes a new preview of the same text, and
// the next Enter makes the automation twice.
test("a new preview of a text that is being saved does not save it again", async () => {
  const save = Promise.withResolvers<void>()
  const { draft, clock, reads, created, told } = field(save.promise)
  draft.readBy("one")
  draft.setText("every morning run the tests")
  draft.submit()
  await reads[0]?.()
  clock.at = 10_000
  draft.submit()
  draft.readBy("two")
  await reads[1]?.()
  clock.at = 20_000
  draft.submit()
  save.resolve()
  await Bun.sleep(0)
  expect(created).toHaveLength(1)
  expect(told).toEqual([{ clear: true }])
  expect(draft.get().phase).toBe("idle")
})

// The bug: the owner thinks that the agent works in the repository, and each
// run starts with no folder.
test("a sentence with no repository makes an automation with no place and no notice", () => {
  const draft = fakeDraft("every morning check in example/blog", "Europe/Paris")
  const none = previewOf(draft, defaults, at)
  expect(none.create).toMatchObject({ kind: "run" })
  expect(none.create).not.toHaveProperty("place")
  expect(none.notes.find(({ kind }) => kind === "place")).toMatchObject({
    text: "No repository was read. The agent works in no repository.",
    field: "place",
  })

  // The place of the screen fills the gap, and the line names it.
  const place = { folder: "/home/user/api", repository: "example/api" }
  const filled = previewOf(draft, { ...defaults, place }, at)
  expect(filled.create).toMatchObject({ place })
  expect(filled.notes.find(({ kind }) => kind === "place")?.text).toBe(
    "No repository was read. The agent works in example/api.",
  )
})
