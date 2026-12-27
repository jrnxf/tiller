// The delivery line of a message that this device sent through the mailbox
// of the hub (thread screens spec 5.10, issue 07). The name is the one of
// the issue: the table of the line, from the hub to the Mac.
import { expect, test } from "bun:test"

import { sendCommand } from "./composer"
import {
  copyBehindOf,
  deliveryOf,
  othersWaiting,
  restoredOutgoing,
  runnerNameOf,
  waitingAgainOf,
  type SentCommand,
} from "./delivery"

import type { MailboxCommand, SessionInfo } from "../protocol"
import type { ThreadEntry } from "./thread-log"

const sent: SentCommand = {
  command: "c0a8e1d2-5b3f-4a6c-9d7e-1f2a3b4c5d6e",
  draft: "draft-1",
  listed: true,
}

const command = {
  type: "message.send" as const,
  id: sent.command,
  thread: "8f1e2d3c-4b5a-4968-8776-655443322110",
  draft: { id: sent.draft, text: "Also check the race page." },
  how: "auto" as const,
}

function held(state: "waiting" | "sent" | "refused"): MailboxCommand[] {
  const base = { command, runner: "mac", at: 1 }
  return [
    state === "refused"
      ? {
          ...base,
          state,
          reason: {
            code: "thread_archived",
            message: "The thread is archived.",
          },
        }
      : { ...base, state },
  ]
}

const message: ThreadEntry = {
  seq: 4,
  at: 1_700_000_000_000,
  turn: "t",
  event: { type: "user.message", text: "Also check", draftId: sent.draft },
}

test("the line names the Mac by the name the hub gives", () => {
  const none = { mailbox: [], queued: [], entries: [] }
  const name = runnerNameOf({ owner: { name: " Studio Mac " } })
  expect(
    deliveryOf(sent, { ...none, mailbox: held("waiting"), name }).text,
  ).toBe("Waiting for Studio Mac")
  expect(
    deliveryOf(sent, { ...none, mailbox: held("refused"), name }).text,
  ).toBe("Studio Mac refused it: The thread is archived.")
  // A real name keeps its case at the start of a line.
  expect(
    deliveryOf(sent, {
      ...none,
      mailbox: held("refused"),
      name: "mac-gaps",
    }).text,
  ).toBe("mac-gaps refused it: The thread is archived.")
  // A blank name, or none, reads "the Mac".
  expect(runnerNameOf({ owner: { name: "  " } })).toBeNull()
  expect(runnerNameOf({})).toBeNull()
})

test("a message that waits for the Mac shows as sent", () => {
  const none = { mailbox: [], queued: [], entries: [] }
  // At the hub: "Waiting for the Mac", which "Take back" can take back,
  // with its age on the clock of this device.
  expect(
    deliveryOf(sent, { ...none, mailbox: held("waiting"), clockOffsetMs: -4 }),
  ).toEqual({ kind: "waiting", text: "Waiting for the Mac", since: 5 })
  // The hub answered `waiting`, and no frame lists it yet: it waits still.
  expect(deliveryOf({ ...sent, listed: false }, none).kind).toBe("waiting")
  // Sent down the line: no "Take back", as the hub refuses it.
  expect(deliveryOf(sent, { ...none, mailbox: held("sent") }).kind).toBe("sent")
  // Sent, then gone with no `DELETE` of this device: the runner accepted
  // it. "Sent" stays until the queue or the conversation shows it.
  expect(deliveryOf({ ...sent, handed: true }, none).kind).toBe("sent")
  // In the queue: taken, at the time the frame first listed it.
  expect(
    deliveryOf(
      { ...sent, queuedAt: 42 },
      {
        ...none,
        queued: [{ id: "q1", text: "Also check", draftId: sent.draft }],
      },
    ),
  ).toEqual({ kind: "taken", text: "Taken by the Mac", at: 42 })
  // In the conversation: taken, at the time of the `user.message`.
  expect(deliveryOf(sent, { ...none, entries: [message] })).toEqual({
    kind: "taken",
    text: "Taken by the Mac",
    at: message.at,
  })
  // Refused: the reason, which "Remove" clears with the `DELETE`.
  expect(deliveryOf(sent, { ...none, mailbox: held("refused") }).text).toBe(
    "The Mac refused it: The thread is archived.",
  )
})

// Bug: another device took back a message of this device, and this device
// showed "Sent to the Mac" for good, with its text lost.
test("a message that another device took back does not show as sent", () => {
  const none = { mailbox: [], queued: [], entries: [] }
  // Listed as waiting, then gone while the line of the Mac is closed: the
  // hub sends nothing on a closed line, so a take back removed it.
  expect(deliveryOf(sent, { ...none, lineOpen: false }).kind).toBe("taken_back")
  // The runner took it after all: the conversation shows it.
  expect(
    deliveryOf(sent, { ...none, lineOpen: false, entries: [message] }).kind,
  ).toBe("taken")
})

// Bug: a message that the Mac accepted showed "Taken back on another
// device" when this device missed the frame that listed it as sent, and
// Retry sent it to the agent twice.
test("a message that the Mac took stays sent when the device missed the sent frame", () => {
  const none = { mailbox: [], queued: [], entries: [] }
  // Gone while the line is open: the hub can have sent it.
  expect(deliveryOf(sent, { ...none, lineOpen: true }).kind).toBe("sent")
  // A stream `reset` leaves no state for one render: no line to judge by.
  expect(deliveryOf(sent, { ...none, lineOpen: null }).kind).toBe("sent")
  // Sent, then gone with the line closed (it closed after the receipt).
  expect(
    deliveryOf({ ...sent, handed: true }, { ...none, lineOpen: false }).kind,
  ).toBe("sent")
  // On a resume the state comes before the entries: the copy mark names an
  // entry that the log lacks, so the `user.message` can still be on its way.
  const closed = { ...none, lineOpen: false }
  const state = { copy: { seq: message.seq, at: 1 } }
  const behind = copyBehindOf(state, [])
  expect(deliveryOf(sent, { ...closed, behind }).kind).toBe("waiting")
  expect(
    deliveryOf(sent, {
      ...closed,
      entries: [message],
      behind: copyBehindOf(state, [message]),
    }).kind,
  ).toBe("taken")
})

// Bug: a message that went back to waiting after a line drop showed "Sent
// to the Mac" for good when another device then took it back.
test("a message that waits again after a line drop can show as taken back", () => {
  const gone = { mailbox: [], queued: [], entries: [], lineOpen: false }
  const handed = { ...sent, handed: true }
  expect(deliveryOf(handed, gone).kind).toBe("sent")
  expect(
    deliveryOf(handed, { ...gone, waitingAgain: new Set([sent.command]) }).kind,
  ).toBe("taken_back")
})

// Bug: a page that came back to the thread after a line drop showed "Sent
// to the Mac" for good when another device then took the message back.
test("a page that comes back after a line drop counts a handed message as waiting again", () => {
  const waiting = new Map([[sent.command, "waiting" as const]])
  const again = waitingAgainOf(new Set(), new Map(), waiting, [
    { ...sent, handed: true },
  ])
  expect(again.has(sent.command)).toBe(true)
  expect(waitingAgainOf(new Set(), new Map(), waiting, [sent]).size).toBe(0)
})

// Bug: Remove on a refused message showed "Waiting for the Mac" until its
// `DELETE` answered, as the frame without it came first.
test("a Remove keeps the refused line until the hub answers", () => {
  const reason = { code: "busy", message: "Busy." }
  const delivery = deliveryOf(
    { ...sent, handed: true },
    {
      mailbox: [],
      queued: [],
      entries: [],
      lineOpen: true,
      takingBack: new Set([sent.command]),
      refusedBefore: new Map([[sent.command, reason]]),
    },
  )
  expect(delivery.kind).toBe("refused")
})

// Bug: the device that pressed Take back showed "Taken back on another
// device" until its `DELETE` answered, as the frame without it came first.
test("the device that takes a message back shows it waiting until the hub answers", () => {
  const takingBack = new Set([sent.command])
  for (const lineOpen of [false, true]) {
    const gone = { mailbox: [], queued: [], entries: [], lineOpen }
    expect(deliveryOf(sent, { ...gone, takingBack }).kind).toBe("waiting")
  }
})

// Bug: a frame that still listed a message of this device as sent, after
// the message was in the conversation, crashed the composer with "Too many
// re-renders": the message went back on its way each render, and left again.
test("a landed message that the mailbox still lists does not go back on its way", () => {
  const send = sendCommand(command.thread, command.draft, "auto")
  const row: MailboxCommand = {
    command: send,
    runner: "mac",
    at: 1,
    state: "sent",
  }
  const state = { state: "idle", queued: [] } as unknown as SessionInfo
  const own = new Set([send.id])
  // After a reload, a listed message of this device shows on its way.
  expect(restoredOutgoing([row], own, [], [], state)).toHaveLength(1)
  // Landed already: nothing to restore, so the composer sets no state.
  expect(restoredOutgoing([row], own, [], [message], state)).toEqual([])
})

// Bug: a message of an automation that waited for the Mac showed in the
// bubble of the owner, with no sender (automations spec 5.4).
test("a waiting message of an automation shows as a message of the owner", () => {
  const command = {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "message.send" as const,
    draft: { id: "draft", text: "Read the new issues." },
    how: "auto" as const,
    from: {
      kind: "automation",
      automation: crypto.randomUUID(),
      name: "Morning triage",
      run: crypto.randomUUID(),
    },
  }
  const held = { command, runner: "mac", at: 1, state: "waiting" as const }

  expect(othersWaiting([held], new Set())[0]?.notice).toEqual({
    kind: "automation",
    name: "Morning triage",
  })
})

// Bug: after a reload, the page of a new thread that waits for its Mac was
// empty. The first message waits in the `thread.create`, not in a send
// (thread protocol 5.28).
test("the first message of a thread that waits for its Mac shows after a reload", () => {
  const first = {
    type: "thread.create" as const,
    id: sent.command,
    thread: command.thread,
    runner: "mac",
    place: { kind: "mac" as const, folder: "/home/user/webshop" },
    provider: "claude",
    model: "opus",
    message: { id: "draft-1", text: "Fix the login test." },
  }
  const row = {
    command: first,
    runner: "mac",
    at: 1,
    state: "waiting" as const,
  }

  const own = restoredOutgoing([row], new Set([first.id]), [], [], null)
  expect(own.map((one) => one.command.draft)).toEqual([first.message])
  // Another device of the owner shows it too.
  const other = othersWaiting([row], new Set())
  expect(other.map((one) => one.draft)).toEqual([first.message])
})
