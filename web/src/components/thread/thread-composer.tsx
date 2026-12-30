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
  draftOf,
  draftProblem,
  fileDraft,
  largeDraft,
  isEarlyTurn,
  noticeFromOf,
  CannotWait,
  NoAnswer,
  outboxDelivery,
  refusalText,
  outboxRowOf,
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
  retryOutgoing,
  sendCommand,
  sendHowOf,
  sendPlace,
  steerQueuedCommand,
  uniqueNotes,
  withOutbox,
  type Delivery,
  type Outgoing,
  type Outbox,
  type OutboxRow,
  type PickView,
  type QueueEdit,
  type ThreadLog,
} from "@jrnxf/tiller/chat/client"
import {
  filesOutOfText,
  plainFiles,
  REFUSAL,
  type Draft,
} from "@jrnxf/tiller/chat/protocol"
import { useQueryClient } from "@tanstack/react-query"
import { ChevronDownIcon, ShieldIcon } from "lucide-react"
import * as React from "react"

import { type SendEnd, useComposerDock, useIsLent } from "./composer-dock"
import {
  COMPOSER_COLUMN,
  DESKTOP_BOX,
  PHONE_BOX,
  PHONE_COMPOSER,
} from "./composer-frame"
import {
  DraftFileTiles,
  draftViewFile,
  LargeDraftError,
  PlanLimitLine,
  stateOf,
  storedText,
  useDraftFiles,
  type DraftFile,
} from "./draft-files"
import { fileBytes, keepSentFile } from "./file-bytes"
import { useFileViewer } from "./file-viewer"
import { QueueSender } from "./notice-row"
import { ChoiceText, choiceLabels, hasLines } from "./pick-choice"
import { useStopKey } from "./stop-key"
import {
  useReportFieldEmpty,
  useServeEdit,
  useThreadActions,
  type EditMessage,
} from "./thread-actions"
import { ThreadEditor, type EditorHandle } from "./thread-editor"
import { DeliveryLine, type DeliveryAction } from "./thread-lines"
import { PlusSheet, plusSheetHasRows } from "./thread-phone"
import { ThreadMessage } from "./thread-reference"
import { useThreadView } from "./thread-view"
import { useTypeToField } from "./type-to-field"
import { isMedia } from "@/api/attachments"
import { usePlanLimitsRead } from "@/api/limits"
import { limitLine } from "@/api/limits-view"
import { outboxAt, useOutbox } from "@/api/outbox"
import { useOwnMachine } from "@/api/own-machine"
import { appDrafts, appQueueEdits } from "@/api/thread-drafts"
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
import { Kbd } from "@/components/ui/kbd"
import { Spinner } from "@/components/ui/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useIsPhone } from "@/hooks/use-media-query"
import { keyAria, keyLabel, keyRow, type KeyChord } from "@/lib/keys"
import { usePickFocus } from "@/lib/pick-focus"
import { cn } from "@/lib/utils"

import type {
  AttachmentRef,
  Command,
  Note,
  SendHow,
} from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** A message as the field held it. */
type SentDraft = { text: string; files: readonly DraftFile[] }

const EDIT_WAITS =
  "The machine did not answer. Your queued message comes back to the field when it does."

/** The words, the files and the notes of a message that the machine has. */
type SentWords = {
  text: string
  attachments?: readonly AttachmentRef[] | undefined
  notes?: readonly Note[] | undefined
}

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
  const { log, turns, toEnd, provider, viewState, showEarly, showSteers } =
    useThreadView()
  const state = log.state
  const controls = composerControls(viewState)
  const turn = cancelTurnOf(turns)
  // A plan limit of the provider of the thread that is close or reached
  // (more drivers spec 5.8), as one line under the field.
  const { limits, now } = usePlanLimitsRead()
  const limit =
    provider === null || limits === undefined
      ? null
      : limitLine(limits, provider, now)
  // The phone moves the mode and the model to the sheet of the plus button
  // (spec 5.12).
  const phone = useIsPhone()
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
  // The text of the field at once, before its render.
  const inField = React.useRef(text)
  // The text that this tab stored last. Another tab can have its own there.
  const stored = React.useRef(text)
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
      inField.current = next
      setTextState(next)
      setLarge(null)
      stored.current = storedText(next)
      appDrafts.write(threadId, { text: stored.current })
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
  // The note dock of the review shows this composer while the review is open.
  const dock = useComposerDock()
  const docked = useIsLent(dock)

  // A question of the agent takes the place of the composer while it waits
  // (spec 5.4). When it closes, the field comes back with the focus.
  const openCard = React.useMemo(() => openCardOf(log.entries), [log.entries])
  const question = openCard?.kind === "question"
  const hadQuestion = React.useRef(question)
  React.useEffect(() => {
    if (hadQuestion.current && !question) field.current?.focus()
    hadQuestion.current = question
  }, [question, field])

  // The messages that this device takes back now, until each one is back. A
  // set: two take backs at once each keep their own hold.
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
  const shown = withKept.filter(
    (o) => !landed.includes(o) && !outgoingLanded(o, log.entries, state),
  )
  // A message shows in its final place from the send: as the next turn, in
  // the turn that runs, or in the queue. One that failed, or that waits for a machine that is
  // away, shows over the composer with its line and its actions.
  const placed = shown.filter(
    (o) => o.place !== undefined && o.state !== "refused" && o.state !== "held",
  )
  const early = placed.findLast((o) => o.place === "turn") ?? null
  const joining = placed.filter((o) => o.place === "queue")
  const earlySteers = placed.filter((o) => o.place === "steer")
  const pendingMessages = shown.filter(
    (o) => o !== early && !joining.includes(o) && !earlySteers.includes(o),
  )
  // Before the paint too. The view keeps its list while the steers stay.
  React.useLayoutEffect(() => showSteers(earlySteers))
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
  const [steering, setSteering] = React.useState<string | null>(null)
  const [editing, setEditing] = React.useState<string | null>(null)
  const queries = useQueryClient()
  const draftFiles = useDraftFiles({
    client,
    limits: controls.attachments,
    onError: setError,
    readSent: async (ref, bytes) => {
      if (!bytes) return (await client.attachmentFile(ref.id, false)).blob
      const { id: key, name, kind, bytes: size } = ref
      return queries.fetchQuery(
        fileBytes(client, threadId, {
          key,
          name,
          kind,
          bytes: size,
          local: null,
        }),
      )
    },
  })
  const { files, refs, hold } = draftFiles
  const editor = React.useRef<EditorHandle>(null)
  const focusEditor = React.useCallback(() => editor.current?.focus(), [])
  // In the dock of the review, the letters are the keys of the review.
  useTypeToField(field, focusEditor, !docked)
  const view = useFileViewer()
  const addFiles = (picked: File[]) =>
    editor.current?.insertFiles(draftFiles.add(picked))
  // The words and the files of each message on its way, by draft id: a
  // message that comes back to the field brings them. The words of a message
  // that went as a file are nowhere else.
  const sentDrafts = React.useRef(new Map<string, SentDraft>())
  React.useEffect(() => {
    for (const id of sentDrafts.current.keys()) {
      if (!outgoing.some((o) => o.command.draft.id === id))
        sentDrafts.current.delete(id)
    }
  }, [outgoing])
  // The draft now, for "Send as a file": the upload takes time, and an
  // edit in that time must not go lost.
  const draftNow = React.useRef({ text, files, notes })
  React.useEffect(() => {
    draftNow.current = { text, files, notes }
  }, [text, files, notes])

  /**
   * Sends a command, and gives the reason of a refusal or a failure. A
   * message that waits on this device gives `held`.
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

  /** Sends a command that is no message, so it never waits. */
  async function act(command: Command): Promise<string | null> {
    const answer = await run(command)
    return answer === "held" || answer === null ? null : answer.reason
  }

  /**
   * `again`: the outbox has the message, and sends it once more. It gives how
   * the send ended, once the receipt is here.
   */
  async function dispatch(
    sentMessage: Outgoing,
    again?: OutboxRow,
  ): Promise<SendEnd> {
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
      return "refused"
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
    if (reason === "held") return "held"
    if (reason !== null) return "refused"
    return message.place === "queue" ? "queued" : "taken"
  }

  // A draft with notes and no text can send (notes spec 5.7).
  const empty = text.trim() === "" && files.length === 0 && notes.length === 0
  // A space is text here: ⌘⌫ edits it.
  useReportFieldEmpty(empty && text === "")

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
    // The question hides the composer: the owner does not see what would go.
    if (question) return
    if (empty || hold !== null || filingNow.current !== null) return
    if (controls.off || off) return
    if (putAgainFirst(how, submit)) return
    const draft = draftOf({
      text: draftFiles.message(text),
      attachments: refs,
      notes,
    })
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
    if (hold !== null) {
      setError(hold)
      return
    }
    if (putAgainFirst(how, (next) => void sendAsFile(next))) return
    const before = { text, files, notes }
    const draft = draftOf({
      text: draftFiles.message(text),
      attachments: refs,
      notes,
    })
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
      const words = new File([plainFiles(draft.text)], MESSAGE_FILE, {
        type: "text/plain",
      })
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
    inField.current = ""
    setTextState("")
    setLarge(null)
    // Only what goes leaves the store: the text of another tab can be a
    // message that left the queue, and it is nowhere else.
    const now = appDrafts.read(threadId)
    const gone = new Set(draft.notes?.map(({ id }) => id))
    appDrafts.write(threadId, {
      ...(now.text === stored.current && { text: "" }),
      notes: now.notes.filter(({ id }) => !gone.has(id)),
    })
    stored.current = ""
    for (const { ref, file } of files) {
      if (ref !== null && file !== null)
        keepSentFile(queries, threadId, ref.id, file)
    }
    sentDrafts.current.set(draft.id, {
      text: draftFiles.message(text),
      files,
    })
    draftFiles.clear()
    setError(null)
    const end = dispatch({
      command: sendCommand(threadId, draft, how),
      state: "sending",
      reason: null,
    })
    // Comparable chats show a sent message at its end, also after a scroll up.
    toEnd()
    field.current?.focus()
    // Last, as the dock folds and takes the focus with it.
    dock?.sent(end)
  }

  /** The message leaves, and its text comes back to the field. */
  function putBack(
    message: Outgoing,
    sent = sentDrafts.current.get(message.command.draft.id),
  ) {
    const { draft } = message.command
    setOutgoing((all) => all.filter((o) => o.command.draft.id !== draft.id))
    intoField({
      // A message that waited has its words nowhere else.
      over: outbox !== null,
      back: () =>
        draftFiles.restore(sent?.files ?? [], sent?.text ?? draft.text),
      notes: draft.notes,
    })
  }

  /**
   * Puts the words and the notes of a message in the field. `over`: also
   * when the owner wrote there since. Then the draft stays, after the words.
   */
  function intoField({
    over,
    back: words,
    notes: backNotes = [],
  }: {
    over: boolean
    back: () => string
    notes: readonly Note[] | undefined
  }) {
    // Some callers come after an await, so nothing here is of the render. The
    // notes come back before the notes of the tray, so none is lost.
    const now = appDrafts.read(threadId)
    // The field has the words: a full storage keeps an old draft and does not
    // say so, and another tab writes the same one. Only a composer that is
    // gone has no field.
    const kept = open.current.signal.aborted ? now.text : inField.current
    const blank = kept.trim() === ""
    if (blank || storedText(kept).trim() === "" || over) {
      const back = words()
      setText(
        [back, blank ? "" : kept].filter((part) => part !== "").join("\n\n"),
      )
    }
    if (backNotes.length > 0) {
      appDrafts.write(threadId, {
        notes: uniqueNotes([...backNotes, ...now.notes]),
      })
    }
    field.current?.focus()
  }

  /**
   * Puts a message that the machine has in the field, and gives its text
   * there. `at`: when its files left, or null while the log holds them.
   */
  function sentIntoField(message: SentWords, at: number | null): string {
    let text = ""
    intoField({
      over: true,
      back: () => {
        text = draftFiles.restoreSent(
          message.attachments ?? [],
          message.text,
          at,
        )
        return text
      },
      notes: message.notes,
    })
    return text
  }

  /**
   * The pencil of a queued message. The message comes to the field only when
   * the machine took it out of the queue, so it never runs and is edited too.
   */
  function editQueued(id: string) {
    const message = state?.queued.find((q) => q.id === id)
    if (message === undefined) return
    // The machine does a command once, so a second press asks the same one.
    const edit = appQueueEdits
      .of(threadId)
      .find((one) => one.message.id === id) ?? {
      message,
      command: removeCommand(threadId, id),
    }
    // Only the store has the message between the queue and the field.
    if (!appQueueEdits.keep(edit)) {
      setError(
        "This browser cannot keep the message now, so it stays in the queue.",
      )
      return
    }
    setEditing(id)
    setError(null)
    // It waits for an answer already, so the press asks at once.
    if (taking.current.has(id)) signAll()
    else void takeQueued(edit)
  }

  // Ends with the composer: the next one of the thread asks again, because
  // an answer after that would put the files in a field that is gone.
  const open = React.useRef(new AbortController())
  React.useEffect(() => {
    const here = new AbortController()
    open.current = here
    return () => here.abort()
  }, [])

  /** The edits that this composer asks for, by the id of the message. */
  const taking = React.useRef(new Set<string>())
  /** Who hears a sign that the machine answers again. */
  const signs = React.useRef(new Set<() => void>())
  const signAll = () => {
    for (const sign of signs.current) sign()
  }

  /** Brings the message of an edit to the field when the machine says so. */
  async function takeQueued(edit: QueueEdit) {
    const { id } = edit.message
    const settled = () => {
      setEditing((now) => (now === id ? null : now))
      setError((now) => (now === EDIT_WAITS ? null : now))
    }
    taking.current.add(id)
    try {
      await appQueueEdits.take(edit, {
        signal: open.current.signal,
        ask: async () => {
          const answer = await run(edit.command)
          // A failure with no code: the message can be out of the queue.
          return answer === "held" || answer?.code === null ? "lost" : answer
        },
        onLost: () => {
          setEditing((now) => (now === id ? null : now))
          setError((now) => now ?? EDIT_WAITS)
        },
        onSign: (again) => {
          signs.current.add(again)
          return () => signs.current.delete(again)
        },
        onAnswer: (answer) => {
          settled()
          if (answer === null) {
            sentIntoField(edit.message, edit.message.at ?? null)
            return
          }
          setError(
            answer.code === REFUSAL.queuedUnknown
              ? "This message left the queue already, so it did not come back to the field."
              : answer.reason,
          )
        },
      })
    } finally {
      taking.current.delete(id)
      settled()
    }
  }

  // An edit that did not end, also of a page that is gone, asks again with the
  // same command. The machine then says if the edit took the message out, or if
  // the message started. A new state is a sign that the machine answers again.
  const settle = React.useEffectEvent(() => {
    signAll()
    for (const edit of appQueueEdits.of(threadId)) {
      if (!taking.current.has(edit.message.id)) void takeQueued(edit)
    }
  })
  React.useEffect(() => {
    if (state !== null) queueMicrotask(settle)
  }, [state])

  // The last stopped message that came back, and its text in the field.
  const returned = React.useRef<{ text: string; back: string } | null>(null)
  /** The pencil of a stopped message, which stays in the thread. */
  const editStopped: EditMessage = (message) => {
    const { attachments = [], notes: own = [], text: words } = message
    const now = draftNow.current
    const last = returned.current
    // A second press must not put the message there twice.
    const there =
      last !== null &&
      last.text === words &&
      now.text.includes(last.back) &&
      attachments.every((ref) => now.files.some((f) => f.ref?.id === ref.id)) &&
      own.every((note) => now.notes.some(({ id }) => id === note.id))
    if (there) {
      field.current?.focus()
      return
    }
    returned.current = { text: words, back: sentIntoField(message, null) }
  }
  useServeEdit(editStopped, !controls.off)

  /** "Take back" of a message that waits on this device. */
  async function takeBack(message: Outgoing) {
    const command = message.command.id
    // Read before the wait: the message leaves the list in that time.
    const sent = sentDrafts.current.get(message.command.draft.id)
    holdTakeBack(command)
    setError(null)
    try {
      // False: it left in the meantime, and its line says so.
      if (await outbox?.takeBack(command)) putBack(message, sent)
    } catch (failure) {
      setError(reasonOf(failure))
    } finally {
      dropTakeBack(command)
    }
  }

  /** "Remove" of a refused message. */
  async function removeRefused(message: Outgoing) {
    const row = outboxRowOf(kept.rows, message)
    const sent = sentDrafts.current.get(message.command.draft.id)
    try {
      // False: another tab sent it again or removed it, so its line says so.
      if (row !== undefined && !(await outbox?.remove(row.id))) return
      putBack(message, sent)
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

  // In the dock of the review, Esc closes the review.
  const escape = useStopKey(
    controls.stop && turn !== null && !cancelling && !docked
      ? () => void cancel()
      : null,
  )

  async function remove(queued: string) {
    setRemoving(queued)
    setError(await act(removeCommand(threadId, queued)))
    setRemoving(null)
  }

  /** "Steer" of a queued message: it goes into the turn that runs. */
  async function steerQueued(queued: string) {
    setSteering(queued)
    const answer = await run(steerQueuedCommand(threadId, queued))
    // It left the queue in the meantime, so it is on its way already.
    const left =
      answer !== null &&
      answer !== "held" &&
      answer.code === REFUSAL.queuedUnknown
    setError(
      answer === null || answer === "held" || left ? null : answer.reason,
    )
    setSteering(null)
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
  const sendNow = controls.sendNow && controls.send !== null && !empty
  // Send steers, so the queue has its own button and key.
  const steers = controls.send === "steer"

  /** The × of a note, in the tray and in the folded dock. */
  function removeNote(note: Note) {
    removeDraftNote(appDrafts, threadId, note.id)
    // A refusal of the limits goes with the note that broke it. Another
    // error stays.
    const refusal = notesRefusal.current
    setError((shown) => (shown === refusal ? null : shown))
    field.current?.focus()
  }

  const uploading = files.some((file) => stateOf(file) === "uploading")
  // The folded dock shows what the composer holds, and sends as it does.
  React.useLayoutEffect(() => {
    dock?.report({
      question,
      text,
      files: files.length,
      send: primary?.label ?? null,
      ready:
        primary !== null && hold === null && !filing && !off && !controls.off,
      pending: uploading || filing,
      off: controls.off
        ? (controls.reason ?? "")
        : off
          ? `${machine} does not answer.`
          : null,
      trouble:
        large?.message ??
        error ??
        shown.findLast((o) => o.state === "refused")?.reason ??
        null,
      waiting: shown.filter((o) => o.state === "held").length,
    })
    return dock?.serve({
      submit: () => {
        if (primary !== null) submit(primary.how)
      },
      removeNote,
    })
  })

  const queued: QueueEntry[] = (state?.queued ?? []).map((q) => {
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
      // Only the words of the owner go into a turn that runs or back to the
      // field. A message with a setup needs a turn of its own, and the field
      // cannot hold the setup.
      ...(notice === null && q.session === undefined && q.options === undefined
        ? { steers, edits: !controls.off }
        : {}),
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
  const phoneFiles = controls.attachments !== false && !controls.off
  const plusRows = plusSheetHasRows({ mode, model, files: phoneFiles })

  // No answer shows round the dock, so there is no text to select.
  const planWaits = openCard?.kind === "approval" && openCard.plan !== undefined
  const placeholder = planWaits
    ? "Say what to change in the plan"
    : phone || docked
      ? "Message"
      : PLACEHOLDER
  const renderField: NonNullable<ComposerShellProps["field"]> = (shell) => (
    <ThreadEditor
      {...shell}
      fieldRef={field}
      value={text}
      onChange={setText}
      {...(steers ? { queue: () => submit("auto") } : {})}
      escape={escape}
      threadId={threadId}
      commands={state?.commands}
      findFiles={(q, signal) =>
        client.files(threadId, q, signal).then((answer) => answer.files)
      }
      phone={phone}
      addFiles={addFiles}
      files={draftFiles}
      handleRef={editor}
      label="Message"
      placeholder={placeholder}
    />
  )

  return (
    <div
      data-slot="thread-composer"
      hidden={question}
      className={cn(COMPOSER_COLUMN, phone && PHONE_COMPOSER)}
    >
      <div className="mx-auto flex max-w-(--chat-width) flex-col gap-2">
        {pendingMessages.map((message) => {
          const row = outboxRowOf(kept.rows, message)
          const delivery =
            message.state !== "held" || row === undefined
              ? null
              : outboxDelivery(row, machine)
          return (
            <PendingMessage
              key={message.command.draft.id}
              message={{
                ...message,
                reason: refusalText(message.reason, row),
              }}
              delivery={delivery}
              takeBack={
                delivery?.kind === "waiting"
                  ? {
                      label: "Take back",
                      pending: takingBack.has(message.command.id),
                      run: () => void takeBack(message),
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
          placeholder={placeholder}
          label="Message"
          empty={empty}
          send={{
            // The upload of "Send as a file" shows on Send.
            pending: filing,
            ready: primary !== null && hold === null && !off,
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
          renderSend={(button, cancels) => (
            <StopTooltip
              button={button}
              on={cancels}
              hasKey={!phone && !docked}
            />
          )}
          {...(controls.attachments === false || (phone && !plusRows)
            ? {}
            : { files: { add: addFiles } })}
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
                steer={{
                  run: (id) => void steerQueued(id),
                  pending: steering,
                }}
                edit={{
                  run: editQueued,
                  pending: editing,
                }}
                inFlow={docked}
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
                onRemove={removeNote}
                {...(docked && dock !== null ? { onShow: dock.show } : {})}
              />
            )
          }
          attachments={
            files.some(isMedia) && (
              <DraftFileTiles
                files={files}
                onOpen={(file) =>
                  view?.(files.map(draftViewFile), files.indexOf(file))
                }
                onRetry={draftFiles.retry}
                onRemove={(key) => {
                  draftFiles.remove(key)
                  editor.current?.removeFile(key)
                  field.current?.focus()
                }}
              />
            )
          }
          options={
            <>
              {steers && !empty && (
                <SendOption
                  label="Queue"
                  hint="Wait for the next turn"
                  chord={keyRow("queue-message").chord}
                  off={off}
                  run={() => submit("auto")}
                />
              )}
              {sendNow && (
                <SendOption
                  label="Send now"
                  hint="Stop the turn and send"
                  off={off}
                  run={() => submit("interrupt")}
                />
              )}
              {!phone && mode !== null && (
                <Pick
                  pick={mode}
                  label="Mode"
                  icon={<ShieldIcon className="size-3.5" />}
                  field={field}
                  onPick={(value) => void pick(mode.option, value)}
                />
              )}
              {!phone && model !== null && (
                <Pick
                  pick={model}
                  label="Model"
                  field={field}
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
                    // "Queue" stays too, where Send steers.
                    large.how === "interrupt" ||
                      (large.how === "auto" && steers)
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
            addFiles={phoneFiles ? addFiles : null}
            opener={plusButton}
          />
        )}
      </div>
    </div>
  )
}

/** Another way to send the message, beside Send: what it does on a hover. */
function SendOption({
  label,
  hint,
  chord,
  off,
  run,
}: {
  label: string
  hint: string
  chord?: KeyChord
  off: boolean
  run: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <InputGroupButton
            size="pick"
            aria-disabled={off}
            {...(chord === undefined
              ? {}
              : { "aria-keyshortcuts": keyAria(chord) })}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={run}
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipContent>
        {hint}
        {chord !== undefined && <Kbd>{keyLabel(chord)}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}

/** The tooltip of Stop, with its key. Send draws it too, and it stays shut. */
function StopTooltip({
  button,
  on,
  hasKey,
}: {
  button: React.ReactElement
  on: boolean
  /** Esc stops the turn here. */
  hasKey: boolean
}) {
  const { chord } = keyRow("stop-turn")
  return (
    <Tooltip disabled={!on}>
      <TooltipTrigger
        render={button}
        {...(on && hasKey ? { "aria-keyshortcuts": keyAria(chord) } : {})}
      />
      <TooltipContent>
        Stop the turn
        {hasKey && <Kbd className="lowercase">{keyLabel(chord)}</Kbd>}
      </TooltipContent>
    </Tooltip>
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
  field,
  onPick,
}: {
  pick: PickView
  label: string
  icon?: React.ReactNode
  /** The text field, which gets the focus after a pick. */
  field: React.RefObject<HTMLElement | null>
  onPick: (value: string, option: string) => void
}) {
  const focus = usePickFocus(field)
  const id = React.useId()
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
            onClick={focus.picked}
            title={item.option === "provider" ? choice.label : choice.value}
            {...choiceLabels(`${id}-${choice.value}`, choice)}
          >
            <ChoiceText id={`${id}-${choice.value}`} choice={choice} />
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
        ref={focus.menu}
        finalFocus={focus.finalFocus}
        className={
          pick.effort ? "flex w-72" : hasLines(pick.choices) ? "w-85" : "w-48"
        }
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
  /** The line of a message that waits on this device, or null. */
  delivery: Delivery | null
  /** "Take back" of a message that waits. */
  takeBack: DeliveryAction | undefined
  onRetry: () => void
  onRemove: () => void
}) {
  const { draft } = message.command
  // The text shows the name of a file at its place. The rest show under it.
  const rest = filesOutOfText(draft.text, draft.attachments)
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
          message.state !== "refused" && "opacity-60",
        )}
      >
        <ThreadMessage text={draft.text} files={draft.attachments ?? []} />
        {rest.length > 0 && (
          <span className="block text-xs text-muted-foreground">
            {rest.map((a) => a.name).join(", ")}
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
          role="alert"
          data-slot="thread-pending-refusal"
          className="flex flex-wrap items-center gap-2 text-xs text-destructive"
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
