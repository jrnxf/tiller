// What the composer of a thread does: send, queue, steer, stop and the picks.
// The rules are the ones of the web app
// (web/src/components/thread/thread-composer.tsx).
import {
  cancelCommand,
  cancelTurnOf,
  composerControls,
  draftOf,
  isEarlyTurn,
  largeDraft,
  modePick,
  modelPick,
  noticeFromOf,
  optionCommand,
  outboxRowOf,
  outgoingLanded,
  removeCommand,
  retryOutgoing,
  sendCommand,
  sendHowOf,
  sendPlace,
  steerQueuedCommand,
  type OutboxAnswer,
  type Outgoing,
} from "@jrnxf/tiller/chat/client"
import {
  REFUSAL,
  type Command,
  type SendHow,
} from "@jrnxf/tiller/chat/protocol"
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { STILL_MS } from "../home/guard"
import { haptic } from "../ui/haptics"
import { draftKey, drafts } from "./drafts"
import { NO_ANSWER, outgoing, sendCommandTo, type Failure } from "./send"
import { isOnItsWay } from "./view"
import { wordsAfter } from "./words-after"

import type { OpenMachine } from "../machines/store"
import type { ThreadView } from "./view"

export type QueueRow = {
  id: string
  text: string
  /** Who wrote it, when the owner did not. */
  from: ReturnType<typeof noticeFromOf>
  /** It can go in the turn that runs. */
  isOwn: boolean
  /** It can go back to the field, which holds text and nothing else. */
  canEdit: boolean
  /** The machine has not said yet that it is in the queue. */
  isWaiting: boolean
}

/**
 * The words can stay after the connection is back. So they name what did not
 * happen, as an approval does.
 */
const notDone = (what: string, { reason, isUnsent }: NonNullable<Failure>) =>
  isUnsent ? `${what} ${reason}` : reason

export function useCompose({
  machine,
  name,
  thread,
  view: { log, turns, state, sending },
  isOff,
  asking,
  onSend,
}: {
  machine: OpenMachine
  name: string
  thread: string
  view: ThreadView
  isOff: boolean
  /**
   * The open question takes the words. False: it does not take them now. Null
   * when none is open.
   */
  asking: ((text: string) => boolean) | null
  /** The list shows its end: the new message, or the question. */
  onSend: () => void
}) {
  const key = draftKey(machine.key, thread)
  const text = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.read(key).text,
  )
  const setText = (next: string) => drafts.write(key, { text: next })
  const giveBack = (words: string) =>
    setText(wordsAfter(words, drafts.read(key).text))
  const [error, setError] = useState<string | null>(null)
  // A stop that failed says so only while its turn runs.
  const [unstopped, setUnstopped] = useState<{
    turn: string
    words: string
  } | null>(null)
  const run = (command: Command) => sendCommandTo(machine, name, command)

  // A message that the stream returned goes from the list for good. A queued
  // one that the owner then removes must not come back as on its way.
  const landed = sending.filter((one) =>
    outgoingLanded(one, log.entries, log.state),
  )
  useEffect(() => {
    if (landed.length === 0) return
    outgoing.change(key, (all) => all.filter((one) => !landed.includes(one)))
  })

  /** Shows a message as on its way until `go` has the answer. */
  async function dispatch(message: Outgoing, go: () => Promise<OutboxAnswer>) {
    const { draft } = message.command
    outgoing.change(key, (all) => [
      ...all.filter((one) => one.command.draft.id !== draft.id),
      {
        ...message,
        state: "sending",
        reason: null,
        code: null,
        place: isOff ? undefined : sendPlace(state, message.command.how),
      },
    ])
    let answer: OutboxAnswer
    try {
      answer = await go()
    } catch (failure) {
      // This phone keeps nothing for the machine any more.
      drop(draft.id)
      giveBack(draft.text)
      return fail(failure)
    }
    if (answer.state === "refused") haptic("failed")
    // The stream can return the message before its receipt. Then it left the
    // list already, and nothing brings it back.
    outgoing.change(key, (all) =>
      all.map((one) => {
        if (one.command.draft.id !== draft.id) return one
        switch (answer.state) {
          case "accepted":
            return { ...one, state: "accepted" }
          case "waiting":
            return { ...one, state: "held" }
          case "refused": {
            const { message: reason, code } = answer.reason
            return { ...one, state: "refused", reason, code }
          }
        }
      }),
    )
  }
  function fail(failure: unknown) {
    haptic("failed")
    setError(
      failure instanceof Error
        ? failure.message
        : "It did not work. Try again.",
    )
  }
  const { outbox, runner } = machine
  const send = (message: Outgoing) =>
    void dispatch(message, () =>
      outbox.send({ kind: "command", command: message.command }, runner),
    )
  const drop = (id: string) =>
    outgoing.change(key, (all) =>
      all.filter((one) => one.command.draft.id !== id),
    )

  // The log is read again when the thread opens, so it holds each message that
  // the machine took before. A long thread holds it above its first page. Until
  // the log is here, the first message of a new thread is all that shows.
  const [taken] = useState(() =>
    outgoing.of(key).filter(({ state: at }) => at === "accepted"),
  )
  useEffect(() => {
    if (!log.live) return
    outgoing.change(key, (all) => all.filter((one) => !taken.includes(one)))
  }, [key, log.live, taken])

  const controls = composerControls(state)
  const isEmpty = text.trim() === ""
  /** When the words left the field. Stop then takes the place of Send. */
  const leftAt = useRef(-Infinity)
  /** When a send closed the keyboard. */
  const closedAt = useRef(-Infinity)

  function type(next: string) {
    // As the keyboard goes, iOS corrects the last word and puts it back in the
    // empty field. No one types with a keyboard that goes.
    if (Date.now() - closedAt.current < STILL_MS) return
    setText(next)
    setError(null)
  }

  /** The owner opened the keyboard again, so the next letters are theirs. */
  function focus() {
    closedAt.current = -Infinity
  }

  function submit(how: SendHow) {
    // The store and not the last draw: a second press finds an empty field.
    const words = drafts.read(key).text
    if (words.trim() === "") return
    if (asking !== null) {
      // The words stay when the question does not take them. In each case the
      // list goes to the question, so the owner sees what they answer.
      if (asking(words.trim())) {
        setText("")
        leftAt.current = Date.now()
        closedAt.current = leftAt.current
      }
      onSend()
      return
    }
    if (controls.off) return
    const draft = draftOf({ text: words, attachments: [], notes: [] })
    if (largeDraft(draft, false) !== null) {
      setError("The message is too long. A message has room for 64 KiB.")
      return
    }
    setText("")
    leftAt.current = Date.now()
    closedAt.current = leftAt.current
    setError(null)
    haptic("snap")
    send({
      command: sendCommand(thread, draft, how),
      state: "sending",
      reason: null,
    })
    onSend()
  }

  // --- Stop ---------------------------------------------------------------

  const turn = cancelTurnOf(turns)
  const [isStopping, setStopping] = useState(false)
  // The message of a turn that the owner stopped before the machine had it.
  const [stopNext, setStopNext] = useState<string | null>(null)
  const stopTurn =
    stopNext === null
      ? undefined
      : turns.findLast((one) =>
          one.messages.some(({ draftId }) => draftId === stopNext),
        )
  // Null while the machine has not returned it. Blank when it does not run.
  const stopId =
    stopNext === null || (stopTurn !== undefined && isEarlyTurn(stopTurn.id))
      ? null
      : stopTurn?.running === true
        ? stopTurn.id
        : ""
  const cancelled = (id: string, failure: Failure) => {
    if (failure !== null) {
      setUnstopped({ turn: id, words: notDone("Not stopped.", failure) })
      haptic("failed")
    }
    setStopNext(null)
    setStopping(false)
  }
  const cancel = useEffectEvent((id: string) => {
    const out: Promise<Failure> =
      id === "" ? Promise.resolve(null) : run(cancelCommand(thread, id))
    void out.then((failure) => cancelled(id, failure))
  })
  useEffect(() => {
    if (stopId !== null) cancel(stopId)
  }, [stopId])

  function stop() {
    // The second tap of a double tap on Send lands on Stop.
    if (turn === null || Date.now() - leftAt.current < STILL_MS) return
    setStopping(true)
    setError(null)
    setUnstopped(null)
    if (!isEarlyTurn(turn)) {
      return void run(cancelCommand(thread, turn)).then((failure) =>
        cancelled(turn, failure),
      )
    }
    // The machine does not know the turn yet: the stop goes once it does.
    setStopNext(
      turns.find(({ id }) => id === turn)?.messages[0]?.draftId ?? null,
    )
  }

  // --- Mode and model -------------------------------------------------------

  // The picks that the stream has not returned yet.
  const [sent, setSent] = useState<Readonly<Record<string, string>>>({})
  const mode = modePick(state, sent.permissionMode ?? null)
  const model = modelPick(state, sent.model ?? null, sent.effort ?? null)
  const took = Object.keys(sent).filter(
    (option) =>
      ![mode, model, model?.effort].some(
        (one) => one?.option === option && one.waiting !== null,
      ),
  )
  const without = (all: typeof sent, gone: readonly string[]) =>
    Object.fromEntries(
      Object.entries(all).filter(([option]) => !gone.includes(option)),
    )
  // Shown once, so a later change from elsewhere does not look like this one.
  if (took.length > 0) setSent((all) => without(all, took))
  async function pick(option: string, value: string) {
    setSent((all) => ({ ...all, [option]: value }))
    setError(null)
    const failure = await run(optionCommand(thread, option, value))
    if (failure === null) return
    setSent((all) => (all[option] === value ? without(all, [option]) : all))
    setError(notDone("Not changed.", failure))
    haptic("failed")
  }

  // --- The queue --------------------------------------------------------------

  /** The message whose command is on its way. */
  const [acting, setActing] = useState<string | null>(null)
  async function act(id: string, command: Command): Promise<Failure> {
    setActing(id)
    setError(null)
    const failure = await run(command)
    setActing(null)
    return failure
  }
  /** For a wish that is done when the message left the queue by itself. */
  async function actOnce(id: string, command: Command) {
    const failure = await act(id, command)
    if (failure === null || failure.code === REFUSAL.queuedUnknown) return
    setError(failure.reason)
    haptic("failed")
  }
  const queue = useMemo((): QueueRow[] => {
    const rows = (state?.queued ?? []).map((one): QueueRow => {
      const from = noticeFromOf(one)
      const isOwn =
        from === null && one.session === undefined && one.options === undefined
      return {
        id: one.id,
        text: one.text,
        from,
        isOwn,
        canEdit:
          isOwn &&
          (one.attachments ?? []).length + (one.notes ?? []).length === 0,
        isWaiting: false,
      }
    })
    for (const one of sending) {
      const { command, place } = one
      if (place !== "queue" || !isOnItsWay(one)) continue
      // The machine gives it this id, so its row stays.
      if (rows.some(({ id }) => id === command.id)) continue
      rows.push({
        id: command.id,
        text: command.draft.text,
        from: null,
        isOwn: false,
        canEdit: false,
        isWaiting: true,
      })
    }
    return rows
  }, [state, sending])

  const primary: { how: SendHow; label: string } | null =
    // A question takes the words also while the turn takes no message.
    asking !== null
      ? { how: "auto", label: "Send answer" }
      : // No one knows what the agent does when the message arrives.
        isOff && !controls.off
        ? { how: "auto", label: "Send" }
        : controls.send !== null
          ? {
              how: sendHowOf(controls.send),
              label:
                controls.send === "queue"
                  ? "Queue"
                  : controls.send === "steer"
                    ? "Steer"
                    : "Send",
            }
          : controls.sendNow
            ? { how: "interrupt", label: "Send now" }
            : null

  return {
    text,
    type,
    focus,
    isEmpty,
    error:
      error ??
      (unstopped !== null && unstopped.turn === turn ? unstopped.words : null),
    setError,
    controls,
    primary,
    submit,
    /** The other ways to send while a turn runs. */
    ways:
      asking !== null || isOff || !controls.busy
        ? []
        : [
            ...(controls.send === "steer"
              ? [
                  {
                    how: "steer" as const,
                    label: "Steer",
                    line: "Goes in the turn that runs",
                  },
                ]
              : []),
            ...(controls.send === null
              ? []
              : [
                  {
                    how: "auto" as const,
                    label: "Queue",
                    line: "Waits for the next turn",
                  },
                ]),
            ...(controls.sendNow
              ? [
                  {
                    how: "interrupt" as const,
                    label: "Send now",
                    line: "Stops the turn and sends",
                  },
                ]
              : []),
          ],
    canStop: controls.stop && turn !== null,
    isStopping,
    stop,
    mode,
    model,
    pick,
    queue,
    acting,
    steers: controls.send === "steer",
    steerQueued: (id: string) => actOnce(id, steerQueuedCommand(thread, id)),
    removeQueued: (id: string) => actOnce(id, removeCommand(thread, id)),
    /** Takes a queued message back to the field, once it left the queue. */
    async editQueued({ id, text: words }: QueueRow) {
      const failure = await act(id, removeCommand(thread, id))
      if (failure !== null) haptic("failed")
      if (failure === null) return giveBack(words)
      if (failure.code === REFUSAL.queuedUnknown) {
        // The agent has it, so the words in the field would go a second time.
        setError(
          "This message left the queue already, so it did not come back to the field.",
        )
      } else if (failure.code === NO_ANSWER) {
        // It can be in both places. That is better than in none.
        giveBack(words)
        setError(
          `No answer from ${name}. The message can still be in the queue.`,
        )
      } else setError(failure.reason)
    },
    retry(message: Outgoing) {
      // A second press finds the message on its way.
      if (message.state !== "refused") return
      const row = outboxRowOf(outbox.snapshot().rows, message)
      if (row === undefined) return send(retryOutgoing(message))
      void dispatch(message, () => outbox.retry(row.id))
    },
    /** Takes a message that waits, or that was refused, back to the field. */
    async takeBack(message: Outgoing) {
      const { draft } = message.command
      const row = outboxRowOf(outbox.snapshot().rows, message)
      try {
        if (row !== undefined) {
          // False: it left in the meantime, or a second press came first.
          const isBack = await (row.state === "refused"
            ? outbox.remove(row.id)
            : outbox.takeBack(row.id))
          if (!isBack) return
        } else if (
          !outgoing.of(key).some((one) => one.command.draft.id === draft.id)
        )
          return
      } catch (failure) {
        return fail(failure)
      }
      drop(draft.id)
      giveBack(draft.text)
    },
  }
}

export type Compose = ReturnType<typeof useCompose>
