// The messages that the agent did not read yet, over the composer: the
// queued messages, the messages that a Send now cut, and the notes for an
// answer. The host gives its actions and the label of its queue. A missing
// action hides its button.
import { filesOutOfText, plainLinks } from "@jrnxf/tiller/chat/protocol"
import {
  CornerDownLeftIcon,
  CornerDownRightIcon,
  PencilIcon,
  RotateCcwIcon,
  ScissorsIcon,
  StickyNoteIcon,
  XIcon,
  ZapIcon,
} from "lucide-react"
import * as React from "react"

import {
  Queue,
  QueueItem,
  QueueItemAction,
  QueueItemActions,
  QueueItemContent,
  QueueItemFile,
  QueueItemIndicator,
  QueueList,
  QueueSection,
  QueueSectionContent,
  QueueSectionLabel,
  QueueSectionTrigger,
} from "@/components/ai/queue"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

/**
 * A message in the queue. A queued draft of the session
 * (`@jrnxf/tiller/chat/protocol`) has this shape.
 */
export type QueueEntry = {
  id: string
  text: string
  /** The files that the message sent, in order. */
  attachments?: readonly { id: string; name: string }[]
  /** How many notes the message carries. Unset or 0: none. */
  notes?: number
  /** A Send now of this message cut the turn, so it waits for its turn. */
  cut?: boolean
  /** A line after the text, as the delivery line of a held message. */
  status?: React.ReactNode
  /** The host does not have the message yet, so its controls wait. */
  waiting?: boolean
  /** The turn that runs can take the message (`steer`). */
  steers?: boolean
  /** The message can go back to the field (`edit`). */
  edits?: boolean
}

/** An action on one message of the queue, by its id. */
export type QueueAction = {
  run(id: string): void
  /** The message whose action is on its way, or null. */
  pending: string | null
}

/**
 * A message that the host does not have yet, or that it refused. It shows
 * in the queue, in the shape it takes then.
 */
export type QueueOutgoing = {
  kind: "steer" | "note"
  text: string
  files: readonly { id: string; name: string }[]
  /** Why the send failed. Null while it is on its way. */
  error: Error | null
  onRetry(): void
  /** Puts the message back in the field. */
  onEdit(): void
}

const NONE: readonly QueueEntry[] = []

/** True when the queue holds a message, apart from one on its way. */
export function queueShows(
  queued: readonly QueueEntry[],
  held: readonly QueueEntry[] = NONE,
  notes: readonly QueueEntry[] = NONE,
): boolean {
  return queued.length > 0 || held.length > 0 || notes.length > 0
}

export function ComposerQueue({
  queued,
  label,
  held = NONE,
  notes = NONE,
  outgoing = null,
  sendNow,
  steer,
  edit,
  remove,
  inFlow = false,
}: {
  /** The messages that wait for their turn, in order. */
  queued: readonly QueueEntry[]
  /** What the queue is for, after its count: "1 queued for the next turn". */
  label: string
  /** The messages that a Send now cut, which the owner can send again. */
  held?: readonly QueueEntry[]
  /** The notes for the answer of an approval. */
  notes?: readonly QueueEntry[]
  outgoing?: QueueOutgoing | null
  /**
   * Sends the queue now, from a message. Unset: no Send now. `can` false: a
   * queued message has no Send now, as no turn runs to cut.
   */
  sendNow?: QueueAction & { can: boolean }
  /** Sends a queued message into the turn that runs. Unset: no Steer. */
  steer?: QueueAction
  /** Takes a queued message back to the field. Unset: no pencil. */
  edit?: QueueAction
  /** Takes back a queued message. Unset: no remove button. */
  remove?: QueueAction
  /**
   * The queue takes room over the field and covers nothing: in the note dock
   * of the review, the last lines of a file stand above it, and in a thread,
   * the card that waits for an answer.
   */
  inFlow?: boolean
}) {
  const outgoingKind = outgoing?.kind ?? null
  const firstCan = sendNow?.can === true
  const ref = useOverlayRoom()
  // A short window: the list gives its height to what stands above the queue,
  // down to one row of a touch screen.
  const list = inFlow ? "max-h-[clamp(2.75rem,100dvh-26rem,10rem)]" : undefined
  return (
    <Queue
      ref={inFlow ? undefined : ref}
      data-slot="composer-queue"
      // The queue lies over the end of the transcript, tucked behind the
      // field. In the flow it grew the composer when a steer queued and
      // shrank it when the agent read the steer, so the whole transcript
      // jumped with no click. The muted tint lies on an opaque base, as the
      // transcript is under it now.
      className={cn(
        "-mb-5 rounded-t-2xl rounded-b-none border-foreground/10 bg-background bg-linear-to-b from-muted/50 to-muted/50 px-1.5 pt-1 pb-6 shadow-none",
        inFlow ? "mx-3" : "absolute inset-x-3 bottom-full",
      )}
    >
      {(queued.length > 0 || outgoingKind === "steer") && (
        <QueueSection>
          <QueueSectionTrigger>
            <QueueSectionLabel
              count={queued.length + (outgoingKind === "steer" ? 1 : 0)}
              label={label}
              icon={<CornerDownLeftIcon className="size-3.5" />}
            />
          </QueueSectionTrigger>
          <QueueSectionContent>
            <QueueList className={list}>
              {queued.map((item, i) => (
                <QueuedSteer
                  key={item.id}
                  item={item}
                  // Send now sends the whole queue in its order, so only the
                  // first steer has the button (spec 5.3).
                  onSendNow={
                    i === 0 && sendNow !== undefined && firstCan
                      ? () => sendNow.run(item.id)
                      : undefined
                  }
                  sending={sendNow?.pending === item.id}
                  onSteer={
                    steer !== undefined && item.steers === true
                      ? () => steer.run(item.id)
                      : undefined
                  }
                  steering={steer?.pending === item.id}
                  onEdit={
                    edit !== undefined && item.edits === true
                      ? () => edit.run(item.id)
                      : undefined
                  }
                  editing={edit?.pending === item.id}
                  removing={remove?.pending === item.id}
                  waiting={item.waiting === true}
                  onRemove={
                    remove === undefined ? undefined : () => remove.run(item.id)
                  }
                />
              ))}
              {outgoing !== null && outgoingKind === "steer" && (
                <OutgoingSteer
                  outgoing={outgoing}
                  first={queued.length === 0 && firstCan}
                  removable={remove !== undefined}
                />
              )}
            </QueueList>
          </QueueSectionContent>
        </QueueSection>
      )}
      {held.length > 0 && (
        <QueueSection>
          <QueueSectionTrigger>
            <QueueSectionLabel
              count={held.length}
              label="cut by Send now"
              icon={<ScissorsIcon className="size-3.5" />}
            />
          </QueueSectionTrigger>
          <QueueSectionContent>
            <QueueList className={list}>
              {held.map((item) => (
                <QueueItem key={item.id} data-slot="held-steer">
                  <QueueItemIndicator className="border-dashed" />
                  <QueueItemContent>
                    <SteerText item={item} />
                  </QueueItemContent>
                  {sendNow !== undefined && (
                    <QueueItemActions>
                      <span className="text-xs text-muted-foreground max-sm:hidden">
                        Send again?
                      </span>
                      <Button
                        size="xs"
                        variant="outline"
                        aria-label="Send again"
                        title="Cut by Send now. Send it again."
                        aria-disabled={sendNow.pending !== null}
                        className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                        onClick={
                          sendNow.pending !== null
                            ? undefined
                            : () => sendNow.run(item.id)
                        }
                      >
                        {sendNow.pending === item.id ? (
                          <Spinner className="size-3" />
                        ) : (
                          <CornerDownLeftIcon />
                        )}
                        Send again
                      </Button>
                    </QueueItemActions>
                  )}
                </QueueItem>
              ))}
            </QueueList>
          </QueueSectionContent>
        </QueueSection>
      )}
      {(notes.length > 0 || outgoingKind === "note") && (
        <QueueSection>
          <QueueSectionTrigger>
            <QueueSectionLabel
              count={notes.length + (outgoingKind === "note" ? 1 : 0)}
              label={
                notes.length + (outgoingKind === "note" ? 1 : 0) === 1
                  ? "note for your answer"
                  : "notes for your answer"
              }
              icon={<StickyNoteIcon className="size-3.5" />}
            />
          </QueueSectionTrigger>
          <QueueSectionContent>
            <QueueList className={list}>
              {/* The host keeps a note until the answer, so it has no remove
                control. */}
              {notes.map((item) => (
                <QueueItem key={item.id} data-slot="queued-note">
                  <QueueItemIndicator />
                  <QueueItemContent>
                    {plainLinks(item.text) || (
                      <span className="text-muted-foreground">Files only</span>
                    )}
                  </QueueItemContent>
                  {filesOutOfText(item.text, item.attachments).map((f) => (
                    <QueueItemFile key={f.id}>{f.name}</QueueItemFile>
                  ))}
                </QueueItem>
              ))}
              {outgoing !== null && outgoingKind === "note" && (
                <OutgoingSteer
                  outgoing={outgoing}
                  first={false}
                  removable={false}
                />
              )}
            </QueueList>
          </QueueSectionContent>
        </QueueSection>
      )}
    </Queue>
  )
}

// The part of the queue that hides behind the field.
const tuckPx = 20

/**
 * Gives the transcript room at its end for the queue that lies over it, so
 * the last message, the approval buttons or the retry stay in reach. It sets
 * --conversation-overlay (ConversationContent) on the nearest box that holds
 * the transcript, in the frame the queue shows, and takes it back when the
 * queue goes.
 */
function useOverlayRoom(): React.RefCallback<HTMLDivElement> {
  return React.useCallback((queue: HTMLDivElement | null) => {
    if (queue === null) return
    let host = queue.parentElement
    while (
      host !== null &&
      host.querySelector("[data-slot=message-scroller-viewport]") === null
    ) {
      host = host.parentElement
    }
    if (host === null) return
    const target = host
    const set = () => {
      // The transcript can mount again under the same queue, so each set
      // finds its scroller again.
      const scroller = target.querySelector<HTMLElement>(
        "[data-slot=message-scroller-viewport]",
      )
      // The scroller follows a taller transcript one frame late, so in that
      // frame the queue covered the last message. A transcript at its end
      // moves with the spacer in the same frame.
      const atEnd =
        scroller !== null &&
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1
      target.style.setProperty(
        "--conversation-overlay",
        `${Math.max(0, queue.offsetHeight - tuckPx)}px`,
      )
      if (atEnd) scroller.scrollTop = scroller.scrollHeight
    }
    set()
    const observer = new ResizeObserver(set)
    observer.observe(queue)
    return () => {
      observer.disconnect()
      target.style.removeProperty("--conversation-overlay")
    }
  }, [])
}

/**
 * A steer or a note in the queue before the host has it, in the shape it
 * takes then. Its controls wait for the host. A failed one offers a retry
 * and an edit, which puts it back in the field.
 */
function OutgoingSteer({
  outgoing,
  first,
  removable,
}: {
  outgoing: QueueOutgoing
  /** The first steer of a working run, which gets Send now. */
  first: boolean
  removable: boolean
}) {
  const { text, files, error } = outgoing
  if (error === null) {
    if (outgoing.kind === "note") {
      return (
        <QueueItem data-slot="queued-note">
          <QueueItemIndicator />
          <QueueItemContent>
            <SteerText item={{ text }} />
          </QueueItemContent>
          {files.map((f) => (
            <QueueItemFile key={f.id}>{f.name}</QueueItemFile>
          ))}
        </QueueItem>
      )
    }
    return (
      <QueuedSteer
        item={{ text, attachments: files }}
        onSendNow={first ? () => undefined : undefined}
        sending={false}
        onRemove={removable ? () => undefined : undefined}
        removing={false}
        waiting
      />
    )
  }
  return (
    <QueueItem data-slot="unsent-message">
      <QueueItemIndicator className="border-destructive" />
      <QueueItemContent>
        <SteerText item={{ text }} />
      </QueueItemContent>
      <QueueItemActions>
        <span className="text-xs text-destructive max-sm:hidden">Not sent</span>
        <Button size="xs" variant="outline" onClick={outgoing.onRetry}>
          <RotateCcwIcon />
          Retry
        </Button>
        <QueueItemAction
          aria-label="Edit the message"
          title="Put the message back in the field"
          onClick={outgoing.onEdit}
        >
          <PencilIcon />
        </QueueItemAction>
      </QueueItemActions>
    </QueueItem>
  )
}

/** "+ 1 note", "+ 2 notes": the notes of a message after its text. */
export function notesLabel(count: number): string {
  return `+ ${count} ${count === 1 ? "note" : "notes"}`
}

/**
 * The text of a steer, then "+ 2 notes" (notes spec 5.7), or a quiet word
 * for a steer of files only.
 */
function SteerText({ item }: { item: { text: string; notes?: number } }) {
  const notes = item.notes ?? 0
  if (notes > 0) {
    return (
      <>
        {plainLinks(item.text)}
        <span
          data-slot="queued-notes"
          className={cn("text-muted-foreground", item.text !== "" && "ml-1.5")}
        >
          {notesLabel(notes)}
        </span>
      </>
    )
  }
  if (item.text !== "") return <>{plainLinks(item.text)}</>
  return <span className="text-muted-foreground">Files only</span>
}

// On a touch screen, each icon takes taps in a 44px area, and the icons stand
// 20px apart.
const iconArea =
  "relative aria-disabled:pointer-events-none aria-disabled:opacity-40 pointer-coarse:mx-2 pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"

function QueuedSteer({
  item,
  onSendNow,
  sending,
  onSteer,
  steering = false,
  onEdit,
  editing = false,
  onRemove,
  removing,
  waiting = false,
}: {
  item: Pick<QueueEntry, "text" | "cut" | "attachments" | "status" | "notes">
  /** Set for the first queued steer of a working run. */
  onSendNow: (() => void) | undefined
  sending: boolean
  /** Unset: the turn that runs cannot take the message. */
  onSteer?: (() => void) | undefined
  steering?: boolean
  /** Unset: the message cannot go back to the field. */
  onEdit?: (() => void) | undefined
  editing?: boolean
  /** Unset: the host cannot take back a message. */
  onRemove: (() => void) | undefined
  removing: boolean
  /** The host does not have the steer yet, so its controls wait. */
  waiting?: boolean
}) {
  // After the interrupt result, the steer waits for its turn. Its button
  // has nothing more to do.
  const sent = sending || waiting || item.cut === true
  const busy = removing || steering || editing || waiting
  return (
    // On a touch screen the row is as high as the area of its icons.
    <QueueItem data-slot="queued-steer" className="pointer-coarse:min-h-11">
      <QueueItemIndicator />
      <QueueItemContent>
        <SteerText item={item} />
      </QueueItemContent>
      {filesOutOfText(item.text, item.attachments).map((f) => (
        <QueueItemFile key={f.id}>{f.name}</QueueItemFile>
      ))}
      {item.status}
      <QueueItemActions>
        {onSendNow !== undefined && (
          <Button
            size="xs"
            variant="outline"
            title="Stop the current step and send the queue now"
            aria-disabled={sent}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={sent ? undefined : onSendNow}
          >
            {sent && !waiting ? <Spinner className="size-3" /> : <ZapIcon />}
            Send now
          </Button>
        )}
        {onSteer !== undefined && (
          <Button
            size="xs"
            variant="outline"
            title="Send it into the turn that runs"
            disabled={busy}
            onClick={onSteer}
          >
            {steering ? (
              <Spinner className="size-3" />
            ) : (
              <CornerDownRightIcon />
            )}
            Steer
          </Button>
        )}
        {onEdit !== undefined && (
          <QueueItemAction
            aria-label="Edit the queued message"
            title="Put the message back in the field"
            data-command="edit-queued-message"
            aria-disabled={busy}
            className={iconArea}
            onClick={busy ? undefined : onEdit}
          >
            <PencilIcon />
          </QueueItemAction>
        )}
        {onRemove !== undefined && (
          <QueueItemAction
            aria-label="Remove the queued message"
            title="Remove the queued message"
            aria-disabled={busy}
            className={iconArea}
            onClick={busy ? undefined : onRemove}
          >
            <XIcon />
          </QueueItemAction>
        )}
      </QueueItemActions>
    </QueueItem>
  )
}
