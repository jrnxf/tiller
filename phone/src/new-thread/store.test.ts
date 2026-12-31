import {
  CHECKOUT,
  CLAUDE_PROVIDER,
  draftStore,
  memoryStorage,
  NEW_WORKTREE,
  type Fetch,
  type NewThreadDraft,
  type ThreadCreate,
} from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import { createNewThread, WORDS } from "./store"

import type { OpenMachine } from "../machines/store"

const draft: NewThreadDraft = {
  runner: "studio",
  place: { folder: "/home/user/race-timer", repository: "example/race-timer" },
  pick: CHECKOUT,
  provider: CLAUDE_PROVIDER,
  model: "claude-opus-5-5",
  mode: "auto",
  text: "Export the laps of a race",
}

test("One press of Send makes one thread, also after a double press, a lost answer and a restart of the app.", async () => {
  const sent: ThreadCreate[] = []
  let isDead = true
  const fetch: Fetch = async (_input, init) => {
    const command = JSON.parse(String(init?.body)) as ThreadCreate
    sent.push(command)
    // The machine has it, but the way back is dead.
    if (isDead) throw new TypeError("Network request failed")
    return Response.json({ command: command.id, state: "accepted" })
  }
  const machine: OpenMachine = {
    key: "runner:studio",
    runner: "studio",
    url: "https://studio.example.com",
    fetch,
  }
  const storage = memoryStorage()
  const start = () => {
    const drafts = draftStore(storage)
    return { drafts, store: createNewThread({ storage, drafts }) }
  }

  const first = start()
  first.drafts.write(WORDS, { text: draft.text })
  const [one, two] = await Promise.all([
    first.store.send(machine, "Studio", draft),
    first.store.send(machine, "Studio", draft),
  ])
  expect(one?.is).toBe("failed")
  expect(two).toBeNull()

  // The thread runs in the checkout now, so the default is a new worktree.
  // The next Send must not start there.
  const second = start()
  expect(second.drafts.read(WORDS).text).toBe(draft.text)
  isDead = false
  const again = await second.store.send(machine, "Studio", {
    ...draft,
    pick: second.store.state().branch?.pick ?? NEW_WORKTREE,
  })

  expect(again?.is).toBe("started")
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual(sent[0] as ThreadCreate)
  expect(second.drafts.read(WORDS).text).toBe("")

  // The next thread with the same words is another one.
  await second.store.send(machine, "Studio", draft)
  expect(sent[2]?.thread).not.toBe(sent[0]?.thread)
})

test("A thread that may have started keeps its id through a lost pairing, and it takes no other message when it comes.", async () => {
  const sent: ThreadCreate[] = []
  let answer = (): Response => {
    throw new TypeError("Network request failed")
  }
  const machine: OpenMachine = {
    key: "runner:studio",
    runner: "studio",
    url: "https://studio.example.com",
    fetch: async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as ThreadCreate)
      return answer()
    },
  }
  const storage = memoryStorage()
  const drafts = draftStore(storage)
  const store = createNewThread({ storage, drafts })
  drafts.write(WORDS, { text: draft.text })

  await store.send(machine, "Studio", draft)
  answer = () =>
    Response.json(
      { code: "signin_required", message: "Pair again." },
      { status: 401 },
    )
  await store.send(machine, "Studio", draft)
  await store.send(machine, "Studio", draft)
  expect(sent.map(({ id }) => id)).toEqual(sent.map(() => sent[0]?.id ?? ""))

  // The owner writes the next message, and then the first thread is there.
  drafts.write(WORDS, { text: "Fix the start light" })
  expect(store.landed(machine.key, () => true)).toBeNull()
  expect(drafts.read(WORDS).text).toBe("Fix the start light")
  expect(store.state().kept).toBeNull()
})
