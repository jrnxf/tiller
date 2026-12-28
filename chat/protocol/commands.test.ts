import { expect, test } from "bun:test"

import {
  checkRepeat,
  type Command,
  commandSchema,
  decide,
  type KeptCommand,
  refuseUnknownCommand,
  type ThreadView,
} from "./commands"

const thread = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"
const id = "0b7e9f2a-1c3d-4e5f-9a8b-7c6d5e4f3a2b"

// The runner side of rule 6, as the runner build will call it.
function take(kept: Map<string, KeptCommand>, raw: unknown) {
  const command = commandSchema.parse(raw)
  const repeat = checkRepeat(kept, command)
  if (repeat.kind !== "new") return { ran: false, receipt: repeat.receipt }
  const receipt = { command: command.id, state: "accepted" as const, seq: 7 }
  kept.set(command.id, { command, receipt })
  return { ran: true, receipt }
}

const send = {
  id,
  thread,
  type: "message.send",
  draft: { id: "draft-1", text: "fix the test" },
  how: "auto",
}

// Bug: a message sent again after a drop runs two times.
test("the same command sent two times runs once and gets the first receipt", () => {
  const kept = new Map<string, KeptCommand>()
  const first = take(kept, send)
  // The same body again, with its keys in another order, as a retry from
  // another part may send it.
  const again = take(kept, {
    how: "auto",
    draft: { text: "fix the test", id: "draft-1" },
    type: "message.send",
    thread,
    id,
  })

  expect([first.ran, again.ran]).toEqual([true, false])
  expect(again.receipt).toEqual(first.receipt)
})

// Bug: a retried approval answer, after the first one ran, gets
// approval_answered instead of its first receipt.
test("an approval answer sent again after it ran gets its first receipt", () => {
  const answer = commandSchema.parse({
    id,
    thread,
    type: "approval.answer",
    approval: "approval-1",
    answer: "approve",
  })
  const receipt = { command: id, state: "accepted" as const, seq: 9 }
  const kept = new Map([[id, { command: answer, receipt }]])
  const view: ThreadView = {
    turn: "turn-1",
    approvals: new Map([["approval-1", "answered"]]),
  }

  expect(decide(kept, view, answer)).toEqual({ kind: "again", receipt })
})

// Bug: a command that reuses an id with another body takes the first receipt.
test("the same id with another body is refused, and the first receipt stays", () => {
  const kept = new Map<string, KeptCommand>()
  const first = take(kept, send)
  const other = take(kept, {
    ...send,
    draft: { id: "draft-2", text: "delete the repo" },
  })

  expect(other.ran).toBe(false)
  expect(other.receipt).toMatchObject({
    command: id,
    state: "refused",
    reason: { code: "id_reused" },
  })
  expect(take(kept, send).receipt).toEqual(first.receipt)
})

// Bug: an old approval answer from the mailbox answers a new approval.
test("an answer to an approval that has an answer is refused, and the new approval stays open", () => {
  const view: ThreadView = {
    turn: "turn-2",
    approvals: new Map([
      ["approval-old", "answered"],
      ["approval-new", "open"],
    ]),
  }
  const kept = new Map<string, KeptCommand>()
  const answer = (approval: string): Command =>
    commandSchema.parse({
      id,
      thread,
      type: "approval.answer",
      approval,
      answer: "approve",
    })

  expect(decide(kept, view, answer("approval-old"))).toMatchObject({
    kind: "refused",
    receipt: { state: "refused", reason: { code: "approval_answered" } },
  })
  expect(decide(kept, view, answer("approval-new"))).toBeNull()
})

// Bug: an older runner drops a newer field, or throws on a newer command.
test("a command from a newer app keeps its unknown fields, and an unknown type gets a refused receipt", () => {
  expect(commandSchema.parse({ ...send, newer: 1 })).toMatchObject({
    newer: 1,
  })
  expect(
    refuseUnknownCommand({ id, thread, type: "thread.fork", from: 3 }),
  ).toMatchObject({
    command: id,
    state: "refused",
    reason: { code: "command_unknown" },
  })
  expect(refuseUnknownCommand(send)).toBeNull()
})

// Bug: a runner with no handler for a pull request command takes it, and the
// owner's "Merge" click gets no receipt or a failure of the runner, not a
// refusal that the app can show.
test("a runner refuses a pull request command it cannot handle", () => {
  const pr = { id, thread, repository: "example/app", number: 421 }
  const commands = [
    { ...pr, type: "pr.merge", when: "green" },
    { ...pr, type: "pr.ready" },
    { ...pr, type: "pr.fix", on: true },
  ]
  for (const command of commands) {
    expect(refuseUnknownCommand(command)).toBeNull()
    expect(commandSchema.parse(command)).toMatchObject(command)
  }
})
