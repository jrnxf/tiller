// The composer of a protocol thread (thread screens spec 5.6, issue 02):
// the field, the plus button, the mode pick, the model pick and Send, in one
// row under the field, with the queue above it. Each action is a command of
// the protocol, and the screen follows the stream, not the click (rule 6):
// a pick shows the value of the latest `session` frame, and a sent message
// shows as pending until the stream returns it. It fills the composer slot
// of the thread view, and reads the log of the view.
import {
  cancelCommand,
  cancelTurnOf,
  composerControls,
  copyBehindOf,
  deliveryOf,
  runnerNameOf,
  waitingAgainOf,
  draftOf,
  draftProblem,
  fileDraft,
  largeDraft,
  isEarlyTurn,
  lineOpenOf,
  mailboxOf,
  noticeFromOf,
  CannotWait,
  NoAnswer,
  othersWaiting,
  outboxDelivery,
  outboxRowOf,
  TAKEN_BACK,
  MESSAGE_FILE,
  modelPick,
  modePick,
  notePlace,
  openCardOf,
  optionCommand,
  outgoingLanded,
  pendingLine,
  removeCommand,
  removeDraftNote,
  restoredOutgoing,
  retryOutgoing,
  sendCommand,
  sendHowOf,
  sendPlace,
  uniqueNotes,
  withOutbox,
  type Delivery,
  type WaitingMessage,
  type Outgoing,
  type Outbox,
  type OutboxRow,
  type PickView,
  type ThreadLog,
} from "@jrnxf/tiller/chat/client"
import {
  MAILBOX_REFUSAL,
  REFUSAL,
  type Draft,
  type MailboxCommand,
  type Refusal,
} from "@jrnxf/tiller/chat/protocol"
import { useNavigate } from "@tanstack/react-router"
import { ChevronDownIcon, ShieldIcon } from "lucide-react"
import * as React from "react"

import {
  COMPOSER_COLUMN,
  DESKTOP_BOX,
  PHONE_BOX,
  PHONE_COMPOSER,
} from "./composer-frame"
import {
  DraftFileRow,
  LargeDraftError,
  PlanLimitLine,
  useDraftFiles,
} from "./draft-files"
import { newThreadDraft } from "./new-thread-draft"
import { NoticeRow, QueueSender, useSummaries } from "./notice-row"
import {
  forgetSent,
  keepSent,
  markHanded,
  markListed,
  markQueued,
  useSentCommands,
} from "./sent-commands"
import { useThreadActions } from "./thread-actions"
import { ThreadEditor } from "./thread-editor"
import { DeliveryLine, type DeliveryAction } from "./thread-lines"
import { PlusSheet, plusSheetHasRows } from "./thread-phone"
import { ThreadMessage } from "./thread-reference"
import { useThreadView } from "./thread-view"
import { ownerOfState } from "@/api/hub-owner"
import { usePlanLimits } from "@/api/limits"
import { limitLine } from "@/api/limits-view"
import { outboxAt, useOutbox } from "@/api/outbox"
import { useOwnMachine } from "@/api/own-machine"
import { ProtocolError, type ProtocolClient } from "@/api/protocol-client"
import { appDrafts } from "@/api/thread-drafts"
import { useMachineKey } from "@/app/machine"
import {
  ComposerShell,
  type ComposerShellProps,
} from "@/components/chat/composer"
import {
  ComposerQueue,
  notesLabel,
  type QueueEntry,
} from "@/components/chat/composer-queue"
import {
  GitCommandApproval,
  useGitCommandReview,
} from "@/components/git-command-approval"
import { newThreadTo } from "@/components/nav"
import { NoteTray, useDraftNotes } from "@/components/notes/note-tray"
import { isAway, useRunnerView } from "@/components/runner-state"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { useIsPhone } from "@/hooks/use-media-query"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { Command, SendHow } from "@jrnxf/tiller/chat/protocol"

/**
 * The first message of a thread that the new thread page started, by thread
 * id (issue 06 item 8). The composer of the new thread takes it once and
 * shows it as pending until the stream returns it.
 */
const started = new Map<string, Outgoing>()

/** Hands the first message of a new thread to its composer. */
export function handOffFirstMessage(threadId: string, message: Outgoing) {
  started.set(threadId, message)
}

/**
 * The log of a new thread, read up to `live` by the new thread page, by
 * thread id. The view takes it once, so its first frame shows the thread.
 */
const primedLogs = new Map<string, ThreadLog>()

/** Hands the log that the new thread page read to the view of its thread. */
export function handOffPrimedLog(threadId: string, log: ThreadLog) {
  primedLogs.set(threadId, log)
}

/** The log that the new thread page read for this thread, if any. */
export function primedLogOf(threadId: string): ThreadLog | null {
  return primedLogs.get(threadId) ?? null
}

/** Drops the log once the view holds it. */
export function dropPrimedLog(threadId: string) {
  primedLogs.delete(threadId)
}

/** How long a message that the hub holds for an open Mac shows as taken. */
const HUB_TAKES_MS = 4000

const PLACEHOLDER = "Message, or select text in an answer to add a note"

/** The text of a refusal or a failed request. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The command did not go."
}

/** Sends a refused message of the outbox again. */
async function sendAgain(
  outbox: Outbox | null,
  row: OutboxRow,
): Promise<{ reason: string; code: string | null } | null | "held"> {
  try {
    const answer = await outbox?.retry(row.id)
    if (answer?.state !== "refused") {
      return answer?.state === "accepted" ? null : "held"
    }
    return { reason: answer.reason.message, code: answer.reason.code }
  } catch (failure) {
    return { reason: reasonOf(failure), code: null }
  }
}

export function ThreadComposer({
  client,
  threadId,
  pending,
}: {
  client: ProtocolClient
  threadId: string
  /** The options of the summary that wait for a new process. */
  pending?: readonly string[]
}) {
  const machineKey = useMachineKey()
  const { log, turns, toEnd, provider, viewState, showEarly } = useThreadView()
  const state = log.state
  const controls = composerControls(viewState)
  const turn = cancelTurnOf(turns)
  // A plan limit of the provider of the thread that is close or reached
  // (more drivers spec 5.8), as one line under the field.
  const limits = usePlanLimits()
  const now = useMinute()
  const limit =
    provider === null || limits === undefined
      ? null
      : limitLine(limits, provider, now)
  // The phone moves the mode and the model to the sheet of the plus button
  // (spec 5.12).
  const phone = useIsPhone()
  const navigate = useNavigate()
  // An option change that waits for a new process (issue 13, item 7): the
  // live query and its tasks run on until the next message.
  const waits = pendingLine(pending)
  const [plusOpen, setPlusOpen] = React.useState(false)
  const plusButton = React.useRef<HTMLButtonElement>(null)

  // The draft stays when the owner leaves the thread and comes back (spec
  // 5.6), and when the phone drops the page (decision 0013).
  const [text, setTextState] = React.useState(
    () => appDrafts.read(threadId).text,
  )
  // A draft over the entry limit, with "Send as a file" when its words can
  // go as a file (protocol issue 15). A new word in the field takes it away.
  const [large, setLarge] = React.useState<{
    message: string
    asFile: boolean
    how: SendHow
  } | null>(null)
  const [filing, setFiling] = React.useState(false)
  // The upload of "Send as a file". It is the guard of a second click, and
  // a thread switch stops it: the draft stays in the store of drafts.
  const filingNow = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => filingNow.current?.abort(), [])
  const setText = React.useCallback(
    (next: string) => {
      setTextState(next)
      setLarge(null)
      appDrafts.write(threadId, { text: next })
    },
    [threadId],
  )
  // The notes of the draft live in the drafts store, so the part that adds
  // a note and the tray here read one list (notes spec 5.7). They stay out
  // of the text (the owner's pick 7.3).
  const notes = useDraftNotes(threadId)
  // The field of the thread page, so a cut turn that waits can focus it.
  const ownField = React.useRef<HTMLDivElement>(null)
  const field = useThreadActions()?.field ?? ownField

  // A question of the agent takes the place of the composer while it waits
  // (spec 5.4). When it closes, the field comes back with the focus.
  const question = React.useMemo(
    () => openCardOf(log.entries)?.kind === "question",
    [log.entries],
  )
  const hadQuestion = React.useRef(question)
  React.useEffect(() => {
    if (hadQuestion.current && !question) field.current?.focus()
    hadQuestion.current = question
  }, [question, field])

  // The commands that this device takes back now, until each `DELETE`
  // answers. A set: two take backs at once each keep their own hold.
  const [takingBack, setTakingBack] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const holdTakeBack = (command: string) =>
    setTakingBack((all) => new Set([...all, command]))
  const dropTakeBack = (command: string) =>
    setTakingBack((all) =>
      all.has(command) ? new Set([...all].filter((id) => id !== command)) : all,
    )
  // The messages on their way, until the stream returns them.
  const [outgoing, setOutgoing] = React.useState<readonly Outgoing[]>(() => {
    const first = started.get(threadId)
    return first === undefined ? [] : [first]
  })
  // Taken once: an initializer runs twice in Strict Mode, so it only reads.
  React.useEffect(() => {
    started.delete(threadId)
  }, [threadId])
  // A message that the stream returned goes from the list for good. A queued
  // message that the owner then removes must not come back as on its way.
  const landed = outgoing.filter((o) => outgoingLanded(o, log.entries, state))
  if (landed.length > 0) {
    setOutgoing((all) => all.filter((o) => !landed.includes(o)))
  }
  // The commands that this device sent to the mailbox of a hub, and the
  // mailbox of the latest frame (spec 5.10).
  const sentCommands = useSentCommands(threadId)
  const mailbox = React.useMemo(() => mailboxOf(state), [state])
  // The ids as one string, so a new frame with the same ids does not write.
  const listed = mailbox
    .map((m) => m.command.id)
    .filter((id) => sentCommands.some((s) => s.command === id && !s.listed))
    .join(" ")
  React.useEffect(() => {
    if (listed !== "") markListed(threadId, listed.split(" "))
  }, [threadId, listed])
  // The ones that left the waiting state on the hub: only these can have
  // reached the Mac when they leave the mailbox.
  const handed = mailbox
    .filter((m) => m.state !== "waiting")
    .map((m) => m.command.id)
    .filter((id) => sentCommands.some((s) => s.command === id && !s.handed))
    .join(" ")
  React.useEffect(() => {
    if (handed !== "") markHanded(threadId, handed.split(" "))
  }, [threadId, handed])
  // The ones that are waiting again after they were sent or refused: the
  // line dropped, and the hub put them back. This tab saw both frames, or
  // its first frame lists as waiting a command that the store marks
  // handed (the tab opened, or came back to the thread, after the drop).
  // Kept in the tab, not in the store: a tab whose frame is behind must
  // not undo the mark of another tab (the two would write in a loop).
  const [waitingAgain, setWaitingAgain] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const lastListed = React.useRef(new Map<string, MailboxCommand["state"]>())
  React.useEffect(() => {
    const before = lastListed.current
    const now = new Map(mailbox.map((m) => [m.command.id, m.state]))
    lastListed.current = now
    setWaitingAgain((all) => waitingAgainOf(all, before, now, sentCommands))
  }, [mailbox, sentCommands])
  // The reason of each command that this tab last saw listed as refused,
  // so a Remove keeps the refused line until its `DELETE` answers. Set in
  // the render when the listed states change, as one string, so a new
  // frame with the same states does not render again. A command that left
  // the mailbox keeps its reason while its `DELETE` waits, and then until
  // the next change of the listed states. Nothing reads a kept reason
  // after the `DELETE`: `deliveryOf` reads it only while it waits.
  const listedKey = JSON.stringify(
    mailbox.map((m) => [m.command.id, m.state === "refused" ? m.reason : null]),
  )
  const [refused, setRefused] = React.useState<{
    key: string
    reasons: ReadonlyMap<string, Refusal>
  }>(() => ({ key: "", reasons: new Map() }))
  if (refused.key !== listedKey) {
    const listedNow = JSON.parse(listedKey) as [string, Refusal | null][]
    const ids = new Set(listedNow.map(([id]) => id))
    const reasons = new Map(
      [...refused.reasons].filter(([id]) => ids.has(id) || takingBack.has(id)),
    )
    for (const [id, reason] of listedNow) {
      if (reason === null) reasons.delete(id)
      else reasons.set(id, reason)
    }
    setRefused({ key: listedKey, reasons })
  }
  const refusedBefore = refused.reasons
  // When a frame first listed each draft of this device in the queue, for
  // the time of "Taken by the Mac".
  const queuedDrafts = (state?.queued ?? [])
    .flatMap((q) => (q.draftId === undefined ? [] : [q.draftId]))
    .join(" ")
  React.useEffect(() => {
    if (queuedDrafts === "") return
    markQueued(
      threadId,
      queuedDrafts.split(" "),
      Date.now() + log.clockOffsetMs,
    )
  }, [threadId, queuedDrafts, log.clockOffsetMs])
  // After a reload, a message of this device that waits in the mailbox
  // shows again as on its way. It joins the list, so it stays when it
  // leaves the mailbox, as a message sent from this page does.
  // A landed message is left out, so a frame that still lists it sets no
  // state: the state is set only when the list holds a message.
  const restored = restoredOutgoing(
    mailbox,
    new Set(sentCommands.map((s) => s.command)),
    outgoing,
    log.entries,
    state,
  )
  if (restored.length > 0) {
    setOutgoing((all) => [
      ...restored.filter(
        (r) => !all.some((o) => o.command.draft.id === r.command.draft.id),
      ),
      ...all,
    ])
  }
  const deliveryInput = {
    mailbox,
    queued: state?.queued ?? [],
    entries: log.entries,
    clockOffsetMs: log.clockOffsetMs,
    lineOpen: lineOpenOf(state),
    takingBack,
    waitingAgain,
    refusedBefore,
    behind: copyBehindOf(state, log.entries),
    name: runnerNameOf(state),
  }
  // A message of this device that another device took back (hub copy spec
  // 5.8): it leaves "Sent to the Mac", and its text stays on this page with
  // Retry and Remove, as a refused send does.
  const takenBack = outgoing.filter((o) => {
    if (o.state !== "held") return false
    const own = sentCommands.find((s) => s.command === o.command.id)
    return (
      own !== undefined && deliveryOf(own, deliveryInput).kind === "taken_back"
    )
  })
  if (takenBack.length > 0) {
    setOutgoing((all) =>
      all.map((o) =>
        takenBack.includes(o)
          ? { ...o, state: "refused" as const, reason: TAKEN_BACK }
          : o,
      ),
    )
  }
  // The device forgets the command once the message shows as taken back.
  const forget = outgoing
    .filter(
      (o) =>
        o.state === "refused" &&
        o.reason === TAKEN_BACK &&
        sentCommands.some((s) => s.command === o.command.id),
    )
    .map((o) => o.command.id)
    .join(" ")
  React.useEffect(() => {
    for (const command of forget === "" ? [] : forget.split(" ")) {
      forgetSent(threadId, command)
    }
  }, [threadId, forget])
  // The messages that wait on this device for the machine (no server spec
  // 5.5): of this page, of the page before a reload, and of another tab.
  const outbox = outboxAt(machineKey)
  const kept = useOutbox(machineKey)
  const away = isAway(useRunnerView(), machineKey)
  const machine = useOwnMachine().inline
  // Nothing on this device keeps a message for it, so Send waits for it.
  const off = away && outbox === null
  const withKept =
    outbox === null
      ? outgoing
      : withOutbox(outgoing, kept, {
          thread: threadId,
          entries: log.entries,
          state,
          away,
        })
  if (withKept !== outgoing) setOutgoing(withKept)
  const shown = [
    ...restored,
    ...withKept.filter((o) => !landed.includes(o)),
  ].filter((o) => !outgoingLanded(o, log.entries, state))
  // A message shows in its final place from the send: as the next turn, or
  // in the queue. One that failed, or that the hub holds for a Mac that is
  // away, shows over the composer with its line and its actions.
  const placed = shown.filter((o) => {
    if (o.place === undefined || o.state === "refused") return false
    if (o.state !== "held") return true
    const own = sentCommands.find((s) => s.command === o.command.id)
    return (
      lineOpenOf(state) === true &&
      (own === undefined ||
        ["waiting", "sent"].includes(deliveryOf(own, deliveryInput).kind))
    )
  })
  const early = placed.findLast((o) => o.place === "turn") ?? null
  const joining = placed.filter((o) => o.place === "queue")
  const pendingMessages = shown.filter(
    (o) => o !== early && !joining.includes(o),
  )
  // The last message that showed as a turn. The view drops it by itself once
  // the stream returned it and its state.
  const lastEarly = React.useRef<Outgoing | null>(null)
  const { entries } = log
  // Before the paint, so no frame shows the message in two places or none.
  React.useLayoutEffect(() => {
    const last = lastEarly.current
    lastEarly.current = early
    if (early !== null) showEarly(early)
    else if (last !== null && !outgoingLanded(last, entries, state)) {
      showEarly(null)
    }
  }, [early, lastEarly, showEarly, entries, state])
  // The Mac did not take a held message in time, so its line and "Take back"
  // show.
  const waitsAtHub = placed
    .filter((o) => o.state === "held")
    .map((o) => o.command.id)
    .join(" ")
  React.useEffect(() => {
    if (waitsAtHub === "") return
    const ids = waitsAtHub.split(" ")
    const timer = setTimeout(
      () =>
        setOutgoing((all) =>
          all.map((o) =>
            ids.includes(o.command.id) ? { ...o, place: undefined } : o,
          ),
        ),
      HUB_TAKES_MS,
    )
    return () => clearTimeout(timer)
  }, [waitsAtHub])
  // The messages that another device sent and that wait at the hub (hub
  // copy spec 5.8): pending, with "From your phone" and "Take back". A
  // frame can list a command of this device before the POST answers, so
  // the ids on their way count as this device's too.
  const ownIds = new Set([
    ...sentCommands.map((s) => s.command),
    ...outgoing.map((o) => o.command.id),
  ])
  const others = othersWaiting(
    mailbox,
    ownIds,
    log.clockOffsetMs,
    deliveryInput.name,
  )
  // The picked values that the stream has not returned yet.
  const [sent, setSent] = React.useState<Readonly<Record<string, string>>>({})
  const mode = modePick(state, sent.permissionMode ?? null)
  const model = modelPick(state, sent.model ?? null, sent.effort ?? null)
  // Once the stream shows a picked value, the pick waits no more, so a
  // later change from elsewhere does not look like this one.
  const took = Object.keys(sent).filter(
    (option) =>
      ![mode, model, model?.effort].some(
        (item) => item?.option === option && item.waiting !== null,
      ),
  )
  if (took.length > 0) {
    setSent((all) =>
      Object.fromEntries(
        Object.entries(all).filter(([option]) => !took.includes(option)),
      ),
    )
  }
  // Why the last stop, remove or pick did not go, under the field.
  const [error, setError] = React.useState<string | null>(null)
  // The last refusal of the notes limits: a note remove clears only it.
  const notesRefusal = React.useRef<string | null>(null)
  const [cancelling, setCancelling] = React.useState(false)
  // The draft of a turn that the owner stopped before the stream returned it.
  const [stopNext, setStopNext] = React.useState<string | null>(null)
  const stopTurn =
    stopNext === null
      ? undefined
      : turns.findLast((t) => t.messages.some((m) => m.draftId === stopNext))
  // The turn to stop, once the stream returned it. Null while it did not.
  // Blank when it was refused, queued or ended: there is no turn to stop.
  const stopId =
    stopNext === null || (stopTurn !== undefined && isEarlyTurn(stopTurn.id))
      ? null
      : stopTurn?.running === true
        ? stopTurn.id
        : ""
  React.useEffect(() => {
    if (stopId === null) return
    const answer =
      stopId === ""
        ? Promise.resolve(null)
        : client
            .command(cancelCommand(threadId, stopId))
            .then(
              (receipt) =>
                receipt.state === "refused" ? receipt.reason.message : null,
              reasonOf,
            )
    void answer.then((reason) => {
      if (reason !== null) setError(reason)
      setStopNext(null)
      setCancelling(false)
    })
  }, [stopId, client, threadId])
  const [removing, setRemoving] = React.useState<string | null>(null)
  const draftFiles = useDraftFiles({
    client,
    limits: controls.attachments,
    onError: setError,
  })
  const { files, refs, uploading } = draftFiles
  // The draft now, for "Send as a file": the upload takes time, and an
  // edit in that time must not go lost.
  const draftNow = React.useRef({ text, files, notes })
  React.useEffect(() => {
    draftNow.current = { text, files, notes }
  }, [text, files, notes])

  /**
   * Sends a command, and gives the reason of a refusal or a failure. A
   * command that the hub keeps in its mailbox gives `held`.
   */
  async function run(
    command: Command,
  ): Promise<{ reason: string; code: string | null } | null | "held"> {
    try {
      const answer = await client.command(command)
      if (answer.state === "waiting") return "held"
      return answer.state === "refused"
        ? { reason: answer.reason.message, code: answer.reason.code }
        : null
    } catch (failure) {
      const code =
        failure instanceof CannotWait || failure instanceof NoAnswer
          ? failure.code
          : null
      return { reason: reasonOf(failure), code }
    }
  }

  /** Sends a command that is no message: the mailbox makes no difference. */
  async function act(command: Command): Promise<string | null> {
    const answer = await run(command)
    return answer === "held" || answer === null ? null : answer.reason
  }

  /** `again`: the outbox has the message, and sends it once more. */
  async function dispatch(sentMessage: Outgoing, again?: OutboxRow) {
    const message = {
      ...sentMessage,
      // A message for a machine that is away waits over the composer.
      place: away ? undefined : sendPlace(viewState, sentMessage.command.how),
    }
    const draft = message.command.draft.id
    setOutgoing((all) => [
      ...all.filter((o) => o.command.draft.id !== draft),
      message,
    ])
    const reason = await (again === undefined
      ? run(message.command)
      : sendAgain(outbox, again))
    // The machine is away and this device cannot keep the message, so it did
    // not go. The words go back to the field.
    if (
      reason !== null &&
      reason !== "held" &&
      reason.code === "cannot_wait" &&
      message.command.draft.attachments === undefined &&
      appDrafts.read(threadId).text.trim() === ""
    ) {
      putBack(message)
      setError(reason.reason)
      return
    }
    // Only this device knows the id, so it keeps it for the delivery line.
    // The outbox keeps its own.
    if (reason === "held" && outbox === null) {
      keepSent(threadId, {
        command: message.command.id,
        draft,
        listed: false,
      })
    }
    // The stream can return the message before its receipt. Then it left
    // the list already, and an accepted receipt must not bring it back.
    setOutgoing((all) =>
      all.flatMap((o) =>
        o.command.draft.id !== draft
          ? [o]
          : reason === null
            ? [{ ...o, state: "accepted" as const }]
            : reason === "held"
              ? [{ ...o, state: "held" as const }]
              : [
                  {
                    ...o,
                    state: "refused" as const,
                    reason: reason.reason,
                    code: reason.code,
                  },
                ],
      ),
    )
  }

  // A draft with notes and no text can send (notes spec 5.7).
  const empty = text.trim() === "" && files.length === 0 && notes.length === 0

  /**
   * Puts each file whose last put is old again, then calls `go`. Gives
   * false when no file is old: the caller goes on. The same bytes answer
   * the same id. Send shows the wait, and an edit in that time keeps the
   * draft in the field.
   */
  function putAgainFirst(how: SendHow, go: (how: SendHow) => void): boolean {
    if (!draftFiles.old()) return false
    const upload = new AbortController()
    filingNow.current = upload
    setFiling(true)
    const before = draftNow.current
    void (async () => {
      const failed = await draftFiles.putAgain(upload.signal)
      // The owner left the thread: nothing goes, and the draft stays.
      if (upload.signal.aborted) return
      filingNow.current = null
      setFiling(false)
      if (failed !== null) {
        setError(failed)
        return
      }
      const after = draftNow.current
      if (
        after.text !== before.text ||
        after.files !== before.files ||
        after.notes !== before.notes
      ) {
        setError("The message changed during the upload. Send it again.")
        return
      }
      go(how)
    })()
    return true
  }

  function submit(how: SendHow) {
    if (empty || uploading || filingNow.current !== null) return
    if (controls.off || off) return
    if (putAgainFirst(how, submit)) return
    const draft = draftOf({ text, attachments: refs, notes })
    // The entry limit, before the send: the runner refuses the same drafts.
    // The draft stays.
    const over = largeDraft(draft, controls.attachments)
    if (over !== null) {
      setError(null)
      setLarge({ ...over, how })
      return
    }
    // The limits of notes spec 5.2, before the send. The draft stays.
    const problem = draftProblem(draft)
    if (problem !== null) {
      notesRefusal.current = problem
      setError(problem)
      return
    }
    send(draft, how)
  }

  /**
   * "Send as a file": the words go up as a text file, and the message
   * holds a reference to it. The checks of `submit` run again on the draft
   * of now, and on the draft that goes. Send waits for the upload, and an
   * edit in that time keeps the draft in the field.
   */
  async function sendAsFile(how: SendHow) {
    if (filingNow.current !== null || controls.off || off) return
    if (uploading) {
      setError("Wait for the files to upload.")
      return
    }
    if (putAgainFirst(how, (next) => void sendAsFile(next))) return
    const before = { text, files, notes }
    const draft = draftOf({ text, attachments: refs, notes })
    // The draft can have changed since the line came: its files, its notes.
    const over = largeDraft(draft, controls.attachments)
    if (over === null || !over.asFile) {
      setLarge(over === null ? null : { ...over, how })
      if (over === null) submit(how)
      return
    }
    const upload = new AbortController()
    filingNow.current = upload
    setFiling(true)
    try {
      const words = new File([draft.text], MESSAGE_FILE, { type: "text/plain" })
      const ref = await client.upload(words, MESSAGE_FILE, upload.signal)
      // The owner left the thread: nothing goes, and the draft stays.
      if (upload.signal.aborted) return
      const sent = fileDraft(draft, ref)
      const now = draftNow.current
      if (
        now.text !== before.text ||
        now.files !== before.files ||
        now.notes !== before.notes
      ) {
        setLarge(null)
        setError("The message changed during the upload. Send it again.")
        return
      }
      setLarge(null)
      const problem =
        largeDraft(sent, controls.attachments)?.message ?? draftProblem(sent)
      if (problem !== null) {
        notesRefusal.current = problem
        setError(problem)
        return
      }
      send(sent, how)
    } catch (failure: unknown) {
      if (upload.signal.aborted) return
      setLarge(null)
      setError(`${MESSAGE_FILE}: ${reasonOf(failure)}`)
    } finally {
      filingNow.current = null
      if (!upload.signal.aborted) setFiling(false)
    }
  }

  /** The draft leaves the field and goes. */
  function send(draft: Draft, how: SendHow) {
    setTextState("")
    setLarge(null)
    appDrafts.write(threadId, { text: "", notes: [] })
    draftFiles.clear()
    setError(null)
    void dispatch({
      command: sendCommand(threadId, draft, how),
      state: "sending",
      reason: null,
    })
    // Comparable chats show a sent message at its end, also after a scroll up.
    toEnd()
    field.current?.focus()
  }

  /**
   * The owner took the first message back before a Mac made the thread, so
   * no thread is left. Its text goes back to the new thread page, which
   * opens on the same Mac and folder.
   */
  function leaveUnmade(text: string) {
    if (newThreadDraft.read().trim() === "") newThreadDraft.write(text)
    const runner = ownerOfState(state)?.runner
    const create = heldCreate?.command
    const folder =
      create?.type === "thread.create" ? create.place.folder : undefined
    void navigate({
      to: newThreadTo(phone),
      replace: true,
      state:
        runner === undefined || folder === undefined
          ? {}
          : { startsIn: { runner, folder } },
    })
  }

  /** The `thread.create` of this thread, while the mailbox holds it. */
  const heldCreate = mailbox.find((m) => m.command.type === "thread.create")

  /** The message leaves, and its text comes back to the field. */
  function putBack(message: Outgoing) {
    const { draft } = message.command
    setOutgoing((all) => all.filter((o) => o.command.draft.id !== draft.id))
    // A take back calls this after an await, so the draft is read from the
    // store, not from the render. The text comes back to the field, unless
    // the owner wrote there since. The notes come back before the notes of
    // the tray, so none is lost.
    const now = appDrafts.read(threadId)
    if (now.text.trim() === "") setText(draft.text)
    // A message that waited has its words nowhere else.
    else if (outbox !== null) setText(`${draft.text}\n\n${now.text}`)
    if (draft.notes !== undefined && draft.notes.length > 0) {
      appDrafts.write(threadId, {
        notes: uniqueNotes([...draft.notes, ...now.notes]),
      })
    }
    field.current?.focus()
  }

  /**
   * Takes back a command that waits in the mailbox, or removes a refused
   * one: the `DELETE` of the mailbox does both (spec 5.10).
   */
  async function takeBack(message: Outgoing) {
    const command = message.command.id
    holdTakeBack(command)
    setError(null)
    try {
      await client.takeBack(threadId, command)
      forgetSent(threadId, command)
      if (heldCreate?.command.id === command) {
        leaveUnmade(message.command.draft.text)
      } else putBack(message)
    } catch (failure) {
      if (
        failure instanceof ProtocolError &&
        (failure.code === MAILBOX_REFUSAL.sent ||
          failure.code === MAILBOX_REFUSAL.unknown)
      ) {
        // The hub sent it in the meantime: the line says "Sent to the Mac"
        // (spec 5.10). Gone from the mailbox: the next frame shows whether
        // the runner took it or another device took it back.
        if (failure.code === MAILBOX_REFUSAL.sent) {
          markHanded(threadId, [command])
        } else {
          markListed(threadId, [command])
        }
      } else {
        setError(reasonOf(failure))
      }
    } finally {
      dropTakeBack(command)
    }
  }

  /**
   * Takes back a message of another device: the hub deletes it, and the
   * next frame drops it. The device that wrote it shows it as taken back,
   * with its text to send again or to edit (`TAKEN_BACK`).
   */
  async function takeBackOther({ command, draft }: WaitingMessage) {
    holdTakeBack(command)
    setError(null)
    try {
      await client.takeBack(threadId, command)
      if (heldCreate?.command.id === command) leaveUnmade(draft.text)
    } catch (failure) {
      // Sent or taken in the meantime: the next frame shows where it is.
      if (!(
        failure instanceof ProtocolError &&
        (failure.code === MAILBOX_REFUSAL.sent ||
          failure.code === MAILBOX_REFUSAL.unknown)
      )) {
        setError(reasonOf(failure))
      }
    } finally {
      dropTakeBack(command)
    }
  }

  /** "Take back" of a message that waits on this device. */
  async function takeBackKept(message: Outgoing) {
    const command = message.command.id
    holdTakeBack(command)
    setError(null)
    try {
      // False: it left in the meantime, and its line says so.
      if (await outbox?.takeBack(command)) putBack(message)
    } catch (failure) {
      setError(reasonOf(failure))
    } finally {
      dropTakeBack(command)
    }
  }

  /** "Remove" of a refused message. */
  async function removeRefused(message: Outgoing) {
    const row = outboxRowOf(kept.rows, message)
    try {
      if (row !== undefined) await outbox?.remove(row.id)
      putBack(message)
    } catch (failure) {
      setError(reasonOf(failure))
    }
  }

  async function cancel() {
    if (turn === null) return
    setCancelling(true)
    // The runner does not know the turn yet: the stop goes once it does.
    if (isEarlyTurn(turn)) {
      setStopNext(
        turns.find((t) => t.id === turn)?.messages[0]?.draftId ?? null,
      )
      return
    }
    setError(await act(cancelCommand(threadId, turn)))
    setCancelling(false)
  }

  async function remove(queued: string) {
    setRemoving(queued)
    setError(await act(removeCommand(threadId, queued)))
    setRemoving(null)
  }

  async function pick(option: string, value: string) {
    setSent((all) => ({ ...all, [option]: value }))
    const reason = await act(optionCommand(threadId, option, value))
    if (reason === null) return
    // A later pick may be on its way: only this pick stops waiting.
    setSent((all) => {
      if (all[option] !== value) return all
      const { [option]: _, ...rest } = all
      return rest
    })
    setError(reason)
  }

  // While a turn runs, Send does what `can.send` says. With Send off and
  // "Send now" on, Send is "Send now" (spec 5.6).
  const primary: { how: SendHow; label: string } | null =
    controls.send !== null
      ? {
          how: sendHowOf(controls.send),
          label: controls.send === "queue" ? "Queue" : "Send",
        }
      : controls.sendNow
        ? { how: "interrupt", label: "Send now" }
        : null
  const sendNow = controls.sendNow && controls.send !== null && !empty

  const queued: QueueEntry[] = (state?.queued ?? []).map((q) => {
    // A message of this device that the hub held: "Taken by the Mac" and
    // the time the queue took it (spec 5.10).
    const own =
      q.draftId === undefined
        ? undefined
        : sentCommands.find((s) => s.draft === q.draftId)
    // A message that the owner did not write names its sender here too.
    const notice = noticeFromOf(q)
    return {
      id: q.id,
      text: q.text,
      ...(q.attachments === undefined ? {} : { attachments: q.attachments }),
      ...(q.notes === undefined || q.notes.length === 0
        ? {}
        : { notes: q.notes.length }),
      ...(notice === null
        ? {}
        : {
            status: <QueueSender from={notice} />,
          }),
      ...(own === undefined
        ? {}
        : {
            status: (
              <DeliveryLine
                className="shrink-0 self-center"
                delivery={deliveryOf(own, deliveryInput)}
              />
            ),
          }),
    }
  })
  for (const { command } of joining) {
    const { draft } = command
    queued.push({
      // The id that the runner gives it in the queue, so its row stays.
      id: command.id,
      text: draft.text,
      ...(draft.attachments === undefined
        ? {}
        : { attachments: draft.attachments }),
      ...(draft.notes === undefined ? {} : { notes: draft.notes.length }),
      waiting: true,
    })
  }

  // The files row of the plus sheet, off while the composer is off (as
  // `takesFiles` turns off the menu row of the desktop). A sheet with no row
  // has no plus button.
  const phoneFiles =
    controls.attachments === false || controls.off ? null : draftFiles.add
  const plusRows = plusSheetHasRows({ mode, model, addFiles: phoneFiles })

  const renderField: NonNullable<ComposerShellProps["field"]> = (shell) => (
    <ThreadEditor
      {...shell}
      fieldRef={field}
      value={text}
      onChange={setText}
      threadId={threadId}
      commands={state?.commands}
      findFiles={(q, signal) =>
        client.files(threadId, q, signal).then((answer) => answer.files)
      }
      phone={phone}
      addFiles={draftFiles.add}
      label="Message"
      placeholder={phone ? "Message" : PLACEHOLDER}
    />
  )

  return (
    <div
      data-slot="thread-composer"
      hidden={question}
      className={cn(COMPOSER_COLUMN, phone && PHONE_COMPOSER)}
    >
      <div className="mx-auto flex max-w-(--chat-width) flex-col gap-2">
        {others.map((waiting) => (
          <OtherWaitingMessage
            key={waiting.command}
            waiting={waiting}
            takeBack={{
              label: "Take back",
              pending: takingBack.has(waiting.command),
              run: () => void takeBackOther(waiting),
            }}
          />
        ))}
        {pendingMessages.map((message) => {
          const own = sentCommands.find((s) => s.command === message.command.id)
          const row = outboxRowOf(kept.rows, message)
          const delivery =
            message.state !== "held"
              ? null
              : row !== undefined
                ? outboxDelivery(row, machine)
                : own !== undefined
                  ? deliveryOf(own, deliveryInput)
                  : null
          return (
            <PendingMessage
              key={message.command.draft.id}
              message={message}
              delivery={delivery}
              takeBack={
                delivery?.kind === "waiting" || delivery?.kind === "refused"
                  ? {
                      label:
                        delivery.kind === "waiting" ? "Take back" : "Remove",
                      pending: takingBack.has(message.command.id),
                      run: () =>
                        void (row === undefined
                          ? takeBack(message)
                          : takeBackKept(message)),
                    }
                  : undefined
              }
              onRetry={() => {
                // A retry is a send again, so it shows at the end too.
                toEnd()
                void dispatch(
                  // It can have reached the machine, so its id stays.
                  message.code === "no_answer"
                    ? { ...message, state: "sending", reason: null, code: null }
                    : retryOutgoing(message),
                  row,
                )
              }}
              onRemove={() => void removeRefused(message)}
            />
          )
        })}
        <ComposerShell
          field={renderField}
          onSubmit={() => {
            if (primary !== null) submit(primary.how)
          }}
          placeholder={phone ? "Message" : PLACEHOLDER}
          label="Message"
          empty={empty}
          send={{
            // The upload of "Send as a file" shows on Send.
            pending: filing,
            ready: primary !== null && !uploading && !off,
            ...(primary === null ? {} : { label: primary.label }),
          }}
          {...(controls.stop && turn !== null
            ? {
                cancel: {
                  run: () => void cancel(),
                  can: true,
                  pending: cancelling,
                  label: "Stop the turn",
                },
              }
            : {})}
          {...(controls.attachments === false || (phone && !plusRows)
            ? {}
            : { files: { add: draftFiles.add } })}
          {...(phone && plusRows
            ? { plus: () => setPlusOpen(true), plusRef: plusButton }
            : {})}
          // Round 12: a 10px corner and a field of two lines, as in the mock.
          // The phone: a one-line field in a rounder box.
          className={phone ? PHONE_BOX : DESKTOP_BOX}
          {...(controls.off ? { disabled: controls.reason ?? "" } : {})}
          above={
            queued.length > 0 && (
              <ComposerQueue
                queued={queued}
                label="queued for the next turn"
                remove={{
                  run: (id) => void remove(id),
                  pending: removing,
                }}
              />
            )
          }
          tray={
            notes.length > 0 && (
              <NoteTray
                notes={notes}
                placeOf={(note) =>
                  notePlace(note, { entries: log.entries, turns })
                }
                onRemove={(note) => {
                  removeDraftNote(appDrafts, threadId, note.id)
                  // A refusal of the limits goes with the note that broke it.
                  // Another error stays.
                  const refusal = notesRefusal.current
                  setError((shown) => (shown === refusal ? null : shown))
                  field.current?.focus()
                }}
              />
            )
          }
          attachments={
            files.length > 0 && (
              <DraftFileRow
                files={files}
                onRemove={(key) => {
                  draftFiles.remove(key)
                  field.current?.focus()
                }}
              />
            )
          }
          options={
            <>
              {sendNow && (
                <InputGroupButton
                  size="pick"
                  aria-disabled={off}
                  className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                  onClick={() => submit("interrupt")}
                >
                  Send now
                </InputGroupButton>
              )}
              {!phone && mode !== null && (
                <Pick
                  pick={mode}
                  label="Mode"
                  icon={<ShieldIcon className="size-3.5" />}
                  onPick={(value) => void pick(mode.option, value)}
                />
              )}
              {!phone && model !== null && (
                <Pick
                  pick={model}
                  label="Model"
                  onPick={(value, option) => void pick(option, value)}
                />
              )}
            </>
          }
          error={
            large === null ? (
              error
            ) : (
              <LargeDraftError
                large={large}
                pending={filing}
                // The turn can start or end while the line shows: the send
                // takes the mode of now. "Send now" stays.
                onSendAsFile={() =>
                  void sendAsFile(
                    large.how === "interrupt"
                      ? large.how
                      : (primary?.how ?? large.how),
                  )
                }
              />
            )
          }
          note={
            <>
              {/* In the padding under the box, so nothing moves. */}
              {off && (
                <p
                  role="status"
                  data-slot="composer-away"
                  className="absolute inset-x-0 top-full truncate px-3 text-xs leading-4.5 text-muted-foreground"
                >
                  {machine} does not answer.
                </p>
              )}
              {waits !== null && (
                <p
                  data-slot="composer-pending"
                  className="px-3 text-xs text-muted-foreground"
                >
                  {waits}
                </p>
              )}
              {limit !== null && <PlanLimitLine limit={limit} />}
            </>
          }
        />
        {phone && (
          <PlusSheet
            open={plusOpen}
            onOpenChange={setPlusOpen}
            mode={mode}
            model={model}
            onPick={(option, value) => void pick(option, value)}
            addFiles={phoneFiles}
            opener={plusButton}
          />
        )}
      </div>
    </div>
  )
}

/**
 * A pick of the foot: the value of the stream, and a menu of its choices.
 * The new thread page shows its picks with it too.
 */
export function Pick({
  pick,
  label,
  icon,
  onPick,
}: {
  pick: PickView
  label: string
  icon?: React.ReactNode
  onPick: (value: string, option: string) => void
}) {
  const column = (item: PickView, name: string) => (
    <DropdownMenuGroup className="min-w-0 flex-1">
      <DropdownMenuLabel>{name}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={item.waiting ?? item.value}
        onValueChange={(value: string) => {
          if (value !== item.value || item.waiting !== null)
            onPick(value, item.option)
        }}
      >
        {item.choices.map((choice) => (
          <DropdownMenuRadioItem
            key={choice.value}
            value={choice.value}
            closeOnClick={item !== pick || !pick.effort}
            title={item.option === "provider" ? choice.label : choice.value}
          >
            <span className="truncate">{choice.label}</span>
            {/* The empty model is the default of the agent. A runner that
                knows that model names it, so the row says it is the
                default, as the menu lists that model again by its id. */}
            {item.option === "model" &&
              choice.value === "" &&
              choice.label !== "Default" && (
                <span
                  data-slot="composer-pick-default"
                  className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground"
                >
                  default
                </span>
              )}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <InputGroupButton
            size="pick"
            aria-label={`${label}: ${pick.label}`}
            data-slot={`composer-pick-${pick.option}`}
            className="min-w-0"
          />
        }
      >
        {icon}
        <span className="truncate">{pick.label}</span>
        {pick.waiting === null && (pick.effort?.waiting ?? null) === null ? (
          <ChevronDownIcon className="size-3 opacity-60" />
        ) : (
          <Spinner className="size-3" />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        className={pick.effort ? "flex w-72" : "w-48"}
      >
        {column(pick, label)}
        {pick.effort && (
          <div className="ml-1 w-28 border-l pl-1">
            {column(pick.effort, "Effort")}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A message that another device sent and that waits at the hub: faded, as
 * a message on its way, with "From your phone" over it (hub copy spec 5.8).
 * A message that the owner did not write is a notice, as in its turn.
 */
function OtherWaitingMessage({
  waiting,
  takeBack,
}: {
  waiting: WaitingMessage
  takeBack: DeliveryAction
}) {
  const summaries = useSummaries()
  const { draft, notice } = waiting
  const parts = (
    <>
      {draft.attachments !== undefined && draft.attachments.length > 0 && (
        <span className="block text-xs text-muted-foreground">
          {draft.attachments.map((a) => a.name).join(", ")}
        </span>
      )}
      {draft.notes !== undefined && draft.notes.length > 0 && (
        <span className="block text-xs text-muted-foreground">
          {notesLabel(draft.notes.length)}
        </span>
      )}
    </>
  )
  if (notice !== null) {
    return (
      <div
        data-slot="thread-pending-message"
        data-state="held"
        data-from={notice.kind}
        className={cn("flex flex-col gap-1", TURN_INSET)}
      >
        <div className="opacity-60">
          <NoticeRow
            notice={{ from: notice, text: draft.text }}
            summaries={summaries}
          >
            {parts}
          </NoticeRow>
        </div>
        <DeliveryLine
          className="self-start"
          delivery={waiting.delivery}
          action={takeBack}
        />
      </div>
    )
  }
  return (
    <div
      data-slot="thread-pending-message"
      data-state="held"
      data-from="device"
      className={cn("flex flex-col items-end gap-1", TURN_INSET)}
    >
      {waiting.from !== null && (
        <span
          data-slot="thread-message-from"
          className="meta-size text-muted-foreground"
        >
          {waiting.from}
        </span>
      )}
      <p
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- the size of a message of the thread view (round 12), between two steps of the scale
        className="max-w-[84%] rounded-xl bg-muted px-3 py-2 text-[13.5px]/[21px] wrap-break-word whitespace-pre-wrap opacity-60"
      >
        <ThreadMessage text={draft.text} />
        {parts}
      </p>
      <DeliveryLine delivery={waiting.delivery} action={takeBack} />
    </div>
  )
}

/**
 * From the edge of the box of the composer to the edge of the turns, so a
 * waiting message does not move when it lands (14px on a phone, else 8px).
 */
const TURN_INSET = "px-3.5 md:px-2"

/**
 * A message on its way: faded until the stream returns it. A refused one
 * shows its reason under it, with a retry and a remove.
 */
export function PendingMessage({
  message,
  delivery,
  takeBack,
  onRetry,
  onRemove,
}: {
  message: Outgoing
  /** The delivery line of a message that the hub holds, or null. */
  delivery: Delivery | null
  /** "Take back" or "Remove" of the mailbox. */
  takeBack: DeliveryAction | undefined
  onRetry: () => void
  onRemove: () => void
}) {
  const { draft } = message.command
  const takenBack = message.state === "refused" && message.reason === TAKEN_BACK
  const refused =
    (message.state === "refused" && !takenBack) || delivery?.kind === "refused"
  // A refusal for a git shell setting with no approval: "Review" opens the
  // approval screen, and its "Approve" sends the message again. Only the
  // socket of the Mac answers the approvals.
  const actions = useThreadActions()
  const review = useGitCommandReview(
    actions?.client ?? null,
    actions?.folder,
    message.state === "refused" &&
      message.code === REFUSAL.gitCommandUnapproved,
  )
  const [reviewing, setReviewing] = React.useState(false)
  return (
    <div
      data-slot="thread-pending-message"
      data-state={message.state}
      className={cn("flex flex-col items-end gap-1", TURN_INSET)}
    >
      <p
        className={cn(
          // oxlint-disable-next-line shadcn/no-arbitrary-values -- the size of a message of the thread view (round 12), between two steps of the scale
          "max-w-[84%] rounded-xl bg-muted px-3 py-2 text-[13.5px]/[21px] wrap-break-word whitespace-pre-wrap",
          !refused && "opacity-60",
        )}
      >
        <ThreadMessage text={draft.text} />
        {draft.attachments !== undefined && draft.attachments.length > 0 && (
          <span className="block text-xs text-muted-foreground">
            {draft.attachments.map((a) => a.name).join(", ")}
          </span>
        )}
        {draft.notes !== undefined && draft.notes.length > 0 && (
          <span className="block text-xs text-muted-foreground">
            {notesLabel(draft.notes.length)}
          </span>
        )}
      </p>
      {delivery !== null && (
        <DeliveryLine delivery={delivery} action={takeBack} />
      )}
      {message.state === "refused" && (
        <p
          // Taken back on another device is the owner's own act, not a
          // failure: a quiet line.
          role={takenBack ? "status" : "alert"}
          data-slot="thread-pending-refusal"
          data-kind={takenBack ? "taken_back" : "refused"}
          className={cn(
            "flex flex-wrap items-center gap-2 text-xs",
            takenBack ? "text-muted-foreground" : "text-destructive",
          )}
        >
          <span className="min-w-0 flex-[1_1_10rem] wrap-anywhere">
            {message.reason}
          </span>
          {review && (
            <Button
              size="xs"
              variant="outline"
              data-slot="git-command-review"
              onClick={() => setReviewing(true)}
            >
              Review
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={onRetry}>
            Retry
          </Button>
          <Button size="xs" variant="ghost" onClick={onRemove}>
            Remove
          </Button>
        </p>
      )}
      {review && actions !== null && (
        <GitCommandApproval
          client={actions.client}
          folder={reviewing ? (actions.folder ?? null) : null}
          thread={actions.title ?? "This thread"}
          onApproved={() => {
            setReviewing(false)
            onRetry()
          }}
          onCancel={() => setReviewing(false)}
        />
      )}
    </div>
  )
}
