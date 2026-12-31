import {
  CHECKOUT,
  CLAUDE_PROVIDER,
  DRAFTS_KEY,
  draftStore,
  memoryStorage,
  type NewThreadDraft,
  type ThreadCreate,
} from "@jrnxf/tiller/chat/client"
import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { createCopies } from "../machines/copies"
import { testPhone } from "../machines/phone.fixtures"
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
const URL = "https://studio.example.com"

/** A phone and its machine. `answer`: what a command gets. */
function phone(answer: () => Response | Promise<Response>) {
  const files = testPhone()
  const storage = memoryStorage()
  const sent: ThreadCreate[] = []
  const versions = { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION }
  function start() {
    const life = { isDead: false }
    const fetch: OpenMachine["fetch"] = async (_input, init) => {
      if (life.isDead) return new Promise(() => undefined)
      if (init?.method !== "POST") {
        const name = "studio"
        return Response.json({ kind: "runner", id: name, name, versions })
      }
      sent.push(JSON.parse(String(init.body)) as ThreadCreate)
      return answer()
    }
    const at = { url: URL, fetch }
    const copies = createCopies(files.start())
    const machine: OpenMachine = {
      ...at,
      key: "runner:studio",
      runner: "studio",
      ...copies.open({ ...at, onSignedOut: () => undefined }),
    }
    const drafts = draftStore(storage)
    return {
      life,
      machine,
      drafts,
      store: createNewThread({ storage, drafts }),
      forget: () => copies.forget(machine),
    }
  }
  return { start, sent, storage }
}

/** The machine takes it. */
const accepted = (sent: readonly ThreadCreate[]) =>
  Response.json({ command: sent.at(-1)?.id, state: "accepted" })

// The bug: the machine has the thread and its answer is lost. The owner opens
// the app again, and the same words start a second thread.
test("One press of Send makes one thread, also after a double press, a lost answer and a restart of the app.", async () => {
  let isLost = true
  const { start, sent } = phone(() => {
    if (isLost) throw new TypeError("Network request failed")
    return accepted(sent)
  })
  const first = start()
  first.drafts.write(WORDS, { text: draft.text })
  const one = first.store.send(first.machine, "Studio", draft)
  expect(await first.store.send(first.machine, "Studio", draft)).toBeNull()
  while (sent.length === 0) await Bun.sleep(5)
  // iOS ends the app before the answer.
  first.life.isDead = true
  first.machine.outbox.close()
  void one.catch(() => undefined)

  isLost = false
  const second = start()
  await second.machine.outbox.ready
  expect(second.drafts.read(WORDS).text).toBe("")
  second.machine.outbox.wake()
  while (second.machine.outbox.snapshot().rows.length > 0) await Bun.sleep(5)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual(sent[0] as ThreadCreate)
})

// The bug: the pairing ends in the middle of a Send. The words are gone with
// the outbox, or the sheet stays busy, or they stay in the storage.
test("A lost pairing gives the words back to the draft, and leaves them in no other place.", async () => {
  const { start, sent, storage } = phone(() => new Promise(() => undefined))
  const { store, machine, drafts, forget } = start()
  drafts.write(WORDS, { text: draft.text })
  const sending = store.send(machine, "Studio", draft)
  while (sent.length === 0) await Bun.sleep(5)
  await forget()
  expect((await sending)?.is).toBe("failed")
  expect(store.state().isSending).toBe(false)
  expect(store.state().error).toContain("may have started")
  expect(drafts.read(WORDS).text).toBe(draft.text)
  expect(storage.get("tiller.new-thread.v1")).not.toContain(draft.text)
})

// The bug: the owner removes a machine, and the words and the folder names of
// its threads stay on the phone.
test("The drafts and the choices of a removed machine go, and the ones of another machine stay.", () => {
  const { start, storage } = phone(() => new Response())
  const { store, drafts } = start()
  drafts.write("runner:studio/1", { text: "words for studio" })
  drafts.write("runner:studio-2/1", { text: "words for the other" })
  store.pick("runner:studio", { folder: "/home/user/race-timer" })
  store.pick("runner:studio-2", { folder: "/home/user/games" })
  drafts.forget("runner:studio/")
  store.forget("runner:studio")
  const kept = `${storage.get(DRAFTS_KEY)}${storage.get("tiller.new-thread.v1")}`
  expect(kept).not.toContain("words for studio")
  expect(kept).not.toContain("race-timer")
  expect(kept).toContain("words for the other")
  expect(kept).toContain("/home/user/games")
})
