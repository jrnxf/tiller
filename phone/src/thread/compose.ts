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
  outgoingLanded,
  removeCommand,
  sendCommand,
  sendHowOf,
  sendPlace,
  steerQueuedCommand,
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
  useState,
  useSyncExternalStore,
} from "react"

import { haptic } from "../ui/haptics"
import { draftKey, drafts } from "./drafts"
import {
  againOf,
  NO_ANSWER,
  outgoing,
  sendCommandTo,
  type Failure,
} from "./send"

import type { OpenMachine } from "../machines/store"
import type { ThreadView } from "./view"

export type QueueRow = {
  id: string
  text: string
  /** Who wrote it, when the owner did not. */
  from: ReturnType<typeof noticeFromOf>
  /** It can go in the turn that runs, or back to the composer. */
  isOwn: boolean
  /** The machine has not said yet that it is in the queue. */
  isWaiting: boolean
}

/** The words that come back stand before the ones in the field. */
export const wordsAfter = (words: string, kept: string) =>
  kept.trim() === "" ? words : `${words}\n\n${kept}`

export function useCompose({
  machine,
  name,
  thread,
  view: { log, turns, state },
  sending,
  isOff,
  asking,
  onSend,
}: {
  machine: OpenMachine
  name: string
  thread: string
  view: ThreadView
  sending: readonly Outgoing[]
  isOff: boolean
  /** The open question takes the words. Null when none is open. */
  asking: ((text: string) => void) | null
  /** The message left the field: the list shows its end. */
  onSend: () => void
}) {
  const key = draftKey(machine.key, thread)
  const text = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.read(key).text,
  )
  const setText = (next: string) => drafts.write(key, { text: next })
  const [error, setError] = useState<string | null>(null)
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

  async function dispatch(message: Outgoing) {
    const { draft } = message.command
    const sent: Outgoing = {
      ...message,
      place: isOff ? undefined : sendPlace(state, message.command.how),
    }
    outgoing.change(key, (all) => [
      ...all.filter((one) => one.command.draft.id !== draft.id),
      sent,
    ])
    const failure = await run(sent.command)
    if (failure?.isUnsent === true) {
      // It never left, so its words go back to the field.
      drop(draft.id)
      setText(wordsAfter(draft.text, drafts.read(key).text))
      setError(`Not sent. ${failure.reason}`)
      haptic("failed")
      return
    }
    if (failure !== null) haptic("failed")
    // The stream can return the message before its receipt. Then it left the
    // list already, and nothing brings it back.
    outgoing.change(key, (all) =>
      all.map((one) =>
        one.command.draft.id !== draft.id
          ? one
          : failure === null
            ? { ...one, state: "accepted" }
            : {
                ...one,
                state: "refused",
                reason: failure.reason,
                code: failure.code,
              },
      ),
    )
  }
  const drop = (id: string) =>
    outgoing.change(key, (all) =>
      all.filter((one) => one.command.draft.id !== id),
    )

  const controls = composerControls(state)
  const isEmpty = text.trim() === ""

  function submit(how: SendHow) {
    if (isEmpty) return
    if (asking !== null) {
      asking(text.trim())
      setText("")
      return
    }
    if (controls.off) return
    const draft = draftOf({ text, attachments: [], notes: [] })
    if (largeDraft(draft, false) !== null) {
      setError("The message is too long. A message has room for 64 KiB.")
      return
    }
    setText("")
    setError(null)
    haptic("snap")
    void dispatch({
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
  const cancelled = (failure: Failure) => {
    setError(failure?.reason ?? null)
    if (failure !== null) haptic("failed")
    setStopNext(null)
    setStopping(false)
  }
  const cancel = useEffectEvent((id: string) => {
    const out: Promise<Failure> =
      id === "" ? Promise.resolve(null) : run(cancelCommand(thread, id))
    void out.then(cancelled)
  })
  useEffect(() => {
    if (stopId !== null) cancel(stopId)
  }, [stopId])

  function stop() {
    if (turn === null) return
    setStopping(true)
    setError(null)
    if (!isEarlyTurn(turn)) {
      return void run(cancelCommand(thread, turn)).then(cancelled)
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
    setError(failure.reason)
    haptic("failed")
  }

  // --- The queue --------------------------------------------------------------

  /** The message whose command is on its way. */
  const [acting, setActing] = useState<string | null>(null)
  async function act(id: string, command: Command) {
    setActing(id)
    setError(null)
    const failure = await run(command)
    setActing(null)
    // It left the queue in the meantime, so the wish is done.
    if (failure === null || failure.code === REFUSAL.queuedUnknown) return true
    setError(failure.reason)
    haptic("failed")
    return failure.code === NO_ANSWER ? null : false
  }
  const queue = useMemo((): QueueRow[] => {
    const rows = (state?.queued ?? []).map((one): QueueRow => {
      const from = noticeFromOf(one)
      return {
        id: one.id,
        text: one.text,
        from,
        isOwn:
          from === null &&
          one.session === undefined &&
          one.options === undefined,
        isWaiting: false,
      }
    })
    for (const { command, place, state: at } of sending) {
      if (place !== "queue" || at === "refused") continue
      // The machine gives it this id, so its row stays.
      if (rows.some(({ id }) => id === command.id)) continue
      rows.push({
        id: command.id,
        text: command.draft.text,
        from: null,
        isOwn: false,
        isWaiting: true,
      })
    }
    return rows
  }, [state, sending])

  const primary: { how: SendHow; label: string } | null =
    controls.send !== null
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
    setText,
    isEmpty,
    error,
    setError,
    controls,
    primary,
    submit,
    /** The other ways to send while a turn runs. */
    ways:
      asking !== null || !controls.busy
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
    steerQueued: (id: string) => act(id, steerQueuedCommand(thread, id)),
    removeQueued: (id: string) => act(id, removeCommand(thread, id)),
    /** Takes a queued message back to the field, once it left the queue. */
    async editQueued({ id, text: words }: QueueRow) {
      const isOut = await act(id, removeCommand(thread, id))
      // With no answer it can be in both places. That is better than in none.
      if (isOut === false) return
      setText(wordsAfter(words, drafts.read(key).text))
    },
    retry: (message: Outgoing) => void dispatch(againOf(message)),
    /** Takes a message that did not go back to the field. */
    takeBack(message: Outgoing) {
      drop(message.command.draft.id)
      setText(wordsAfter(message.command.draft.text, drafts.read(key).text))
    },
  }
}

export type Compose = ReturnType<typeof useCompose>
