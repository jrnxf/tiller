import {
  skillCall,
  type ApprovalCardState,
  type ChatFile,
  type ChatItem,
  type CoreItem,
  type ReplyTurn,
  type TurnItem,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import {
  AgentMessage,
  LiveNowContext,
  replyEnded,
  type TurnFailure,
} from "./agent-message"
import { CallSheetProvider } from "./call-sheet"
import { MarkerRow } from "./markers"
import { SkillChip } from "./skill-chip"
import {
  Conversation,
  ConversationContent,
  ConversationItem,
  useEndInFrame,
} from "@/components/ai/conversation"
import {
  Message,
  MessageAttachment,
  MessageAttachments,
  MessageContent,
} from "@/components/ai/message"
import { cn } from "@/lib/utils"

import type { RegisterAnchor } from "./anchors"

// The item shapes are chat client data (@jrnxf/tiller/chat/client), so a
// host builds them with `sessionItems` and no React.
export type {
  ChatFile,
  ChatItem,
  CoreItem,
  EventItem,
  MarkerItem,
  TurnItem,
  UserItem,
} from "@jrnxf/tiller/chat/client"

export type RendererProps<I extends ChatItem> = {
  item: I
  /** Receives the buttons of the item, for a bar that stands in for them. */
  registerAnchor?: RegisterAnchor
}

/**
 * The second seam: a part for each kind of item, by its `type`. A renderer
 * for `marker` or `user` replaces the default part. Turns always group into
 * the reply of the agent, so `turn` takes no renderer. A run that failed with
 * no failed step is an item of the host too, as `{ type: "failure" }` with
 * its renderer, placed after the last step of the run.
 */
export type Renderers<I extends ChatItem> = {
  [K in Exclude<I["type"], "turn">]?: React.ComponentType<
    RendererProps<Extract<I, { type: K }>>
  >
}

/**
 * What the host shows above an ended reply, as the pull request of the run.
 * The items that it takes right after the reply show there, and not as rows.
 */
export type Receipt<I extends ChatItem> = {
  takes(item: I): boolean
  render(args: { turns: readonly ReplyTurn[]; items: I[] }): React.ReactNode
}

/** How the host shows the files of a message. */
export type FileParts = {
  /** Where the browser loads the file. Null: an image shows as a file chip. */
  url?(file: ChatFile): string | null
  /** A line under the file, such as its size. */
  note?(file: ChatFile): React.ReactNode
}

const NO_CARDS: ReadonlyMap<number, ApprovalCardState> = new Map()
const NO_ANCHOR: RegisterAnchor = () => undefined
const NO_SKILLS: ReadonlySet<string> = new Set()

/**
 * A row of the chat: an item of the host, or the reply of the agent. A reply
 * holds the turns between two other items.
 */
type Row<I extends ChatItem> =
  | { type: "item"; id: string; item: I }
  | {
      type: "reply"
      id: string
      turns: ReplyTurn[]
      past: boolean
      /** The items of the host that its receipt shows. */
      taken: I[]
    }

function isTurn(item: ChatItem): item is TurnItem {
  return item.type === "turn"
}

function rowsOf<I extends ChatItem>(items: readonly I[]): Row<I>[] {
  const rows: Row<I>[] = []
  for (const item of items) {
    if (!isTurn(item)) {
      rows.push({ type: "item", id: item.id, item })
      continue
    }
    const turn = { turn: item.turn, failedStep: item.failedStep }
    const past = item.past === true
    const last = rows.at(-1)
    // A marker stands between two runs of a chat, so a reply holds the turns
    // of one run.
    if (last?.type === "reply" && last.past === past) last.turns.push(turn)
    // The id of the first turn stays while the run goes on.
    else
      rows.push({
        type: "reply",
        id: `reply-${item.id}`,
        turns: [turn],
        past,
        taken: [],
      })
  }
  return rows
}

/**
 * Moves the items that a receipt takes into the ended reply before them.
 * A live reply holds them back: its answer still grows, and it would push a
 * row under it down. They show in the receipt when the reply ends, under the
 * answer, so they never move. A reply that stopped with no answer keeps
 * them as rows.
 */
function withReceipts<I extends ChatItem>(
  rows: Row<I>[],
  receipt: Receipt<I> | undefined,
  state: (row: Extract<Row<I>, { type: "reply" }>) => "ended" | "live" | null,
): Row<I>[] {
  if (receipt === undefined) return rows
  const out: Row<I>[] = []
  let reply: Extract<Row<I>, { type: "reply" }> | null = null
  let holds = false
  for (const row of rows) {
    if (row.type === "reply") {
      const now = state(row)
      reply = now === "ended" ? { ...row, taken: [] } : null
      holds = now === "live"
      out.push(reply ?? row)
      continue
    }
    if ((reply !== null || holds) && receipt.takes(row.item)) {
      reply?.taken.push(row.item)
      continue
    }
    reply = null
    holds = false
    out.push(row)
  }
  return out
}

/**
 * One file of a sent message, or of a file that the agent showed. An image
 * that does not load shows as a file chip. Only the host knows that a file
 * was removed.
 */
export function SentAttachment({
  file,
  parts,
  href,
  detail,
}: {
  file: ChatFile
  parts: FileParts | undefined
  /** Where a click goes: the full image, or the download of a file. */
  href?: string
  /** The second line of a file chip. Unset: the extension of the name. */
  detail?: React.ReactNode
}) {
  const removed = file.removed === true
  const [failed, setFailed] = React.useState(false)
  const url = file.preview ?? parts?.url?.(file) ?? null
  const image = file.kind === "image" && !removed && !failed && url !== null
  return (
    <MessageAttachment
      data={{
        type: "file",
        url: image ? url : null,
        mediaType: image ? "image/*" : "",
        filename: file.name,
      }}
      onImageError={() => setFailed(true)}
      {...(href === undefined || removed ? {} : { href })}
      {...(detail === undefined ? {} : { detail })}
      note={
        removed
          ? "Removed"
          : failed
            ? "The image could not load."
            : parts?.note?.(file)
      }
    />
  )
}

/**
 * A message of the user. Its images and files show above the text, and a
 * skill call shows as a chip.
 */
function UserMessage({
  text,
  note,
  files,
  fileParts,
  skills,
  failure,
}: {
  text: string
  note?: string
  files?: ChatFile[]
  fileParts: FileParts | undefined
  skills: ReadonlySet<string>
  /** Why the message did not go, with its retry. */
  failure?: React.ReactNode
}) {
  const call = skillCall(text, skills)
  const body = call === null ? text : call.rest
  return (
    <Message from="user">
      {files !== undefined && (
        <MessageAttachments>
          {files.map((file) => (
            <SentAttachment key={file.id} file={file} parts={fileParts} />
          ))}
        </MessageAttachments>
      )}
      {(call !== null || body.trim() !== "") && (
        <MessageContent className="whitespace-pre-wrap">
          {call !== null ? (
            <span>
              <SkillChip
                name={call.name}
                className="mr-1.5 -ml-1.5 h-6 bg-background align-middle dark:bg-background"
              />
              {body}
            </span>
          ) : (
            body
          )}
        </MessageContent>
      )}
      {note !== undefined && (
        <p className="text-xs text-muted-foreground">{note}</p>
      )}
      {failure}
    </Message>
  )
}

/**
 * A message that the host does not have yet, or that it refused. It shows
 * where the host will show it, in the same shape.
 */
export type Outgoing = {
  /** Unique in the list, as the id of the draft. */
  id: string
  text: string
  /** The skill that the text calls, from the composer. */
  skill: string | null
  files: ChatFile[]
  /** Why the send failed, with a retry. Null while it is on its way. */
  failure: React.ReactNode | null
}

/**
 * Holds the height of the messages when an approval card goes, until new
 * content fills the space. A card at the end of a scrolled view made the
 * view shorter when it went: the browser clamped the scroll, and every row
 * above moved down in one frame.
 *
 * The floor follows the content while a card shows, so it already holds in
 * the frame that the card goes. Then it goes only when:
 * - the content is as tall again,
 * - the owner scrolls so far up that the space under the messages is out
 *   of view, or to the top: the browser then has no scroll to clamp.
 * Content that gets shorter later (a row that ends, a call that closes its
 * details) or a view that changes its size keeps the floor. To let it go
 * then clamped the scroll as well: at phone width the rows jumped 79px down
 * 1.4s after the card went.
 */
function useCardFloor(
  content: React.RefObject<HTMLDivElement | null>,
  viewport: React.RefObject<HTMLDivElement | null>,
  card: boolean,
): void {
  const track = React.useRef(card)
  React.useLayoutEffect(() => {
    track.current = card
  }, [card])
  React.useLayoutEffect(() => {
    const node = content.current
    const view = viewport.current
    if (node === null || view === null) return
    // The padding under the last message, read once: it is a class.
    const pad = Number.parseFloat(getComputedStyle(node).paddingBottom) || 0
    let floor = 0
    // The height of the messages with no floor.
    let natural = 0
    // The bottom of the messages and the height of the view, in the scroll
    // space of the view. The scroll handler reads only these.
    let bottom = 0
    let viewHeight = view.clientHeight
    const set = (px: number) => {
      floor = px
      node.style.minHeight = px === 0 ? "" : `max(100%, ${px}px)`
    }
    const measure = () => {
      // The lowest edge of the messages. The scroller keeps a spacer after
      // them, and gives it a height when it anchors a message to the top, so
      // the last child is not always the last message.
      const top = node.getBoundingClientRect().top
      let end = top
      for (const child of node.children) {
        if (child.hasAttribute("data-message-scroller-spacer")) continue
        end = Math.max(end, child.getBoundingClientRect().bottom)
      }
      natural = Math.ceil(end - top + pad)
      bottom = top - view.getBoundingClientRect().top + view.scrollTop + natural
    }
    const check = () => {
      viewHeight = view.clientHeight
      // With no card and no floor, nothing reads the rows.
      if (!track.current && floor === 0) return
      measure()
      if (track.current) {
        if (natural !== floor) set(natural)
        return
      }
      if (natural >= floor) set(0)
    }
    // Runs after layout and before paint, so a new floor holds from the
    // frame in which the content changed.
    const observer = new ResizeObserver(check)
    const watch = (element: Element) => observer.observe(element)
    watch(node)
    watch(view)
    for (const child of node.children) watch(child)
    // A message that comes or goes. The floor holds the size of the
    // content, so a message that goes resizes nothing: check it here.
    const children = new MutationObserver((records) => {
      for (const record of records) {
        for (const added of record.addedNodes) {
          if (added instanceof Element) watch(added)
        }
        for (const removed of record.removedNodes) {
          if (removed instanceof Element) observer.unobserve(removed)
        }
      }
      check()
    })
    children.observe(node, { childList: true })
    const onScroll = () => {
      if (track.current || floor === 0) return
      const inside = bottom >= view.scrollTop + viewHeight
      if (inside || view.scrollTop === 0) set(0)
    }
    view.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      observer.disconnect()
      children.disconnect()
      view.removeEventListener("scroll", onScroll)
      set(0)
    }
  }, [content, viewport])
}

/**
 * AI Elements: Conversation, on Message Scroller. The scroller follows the
 * newest reply while the view is at the end, and stops when the owner
 * scrolls up.
 */
export function Transcript<I extends ChatItem>({
  items,
  renderers,
  skills = NO_SKILLS,
  files,
  cards = NO_CARDS,
  failure = null,
  thinking,
  thinkingSince,
  active,
  now = null,
  registerAnchor,
  receipt,
  actions,
  tail,
  outgoing,
  label = "Transcript",
  className,
}: {
  items: readonly I[]
  /** A part for each kind of item that the host adds, by its `type`. */
  renderers?: Renderers<I>
  /** The skill names, for the chips of the sent messages. */
  skills?: ReadonlySet<string>
  /** How the files of a message show. Unset: as file chips with no note. */
  files?: FileParts
  /** The calls of a waiting session that show an approval card, by step. */
  cards?: ReadonlyMap<number, ApprovalCardState>
  /** What shows at the failed step. Null for a session that did not fail. */
  failure?: TurnFailure | null
  /** True while the model works on its next turn. */
  thinking: boolean
  /** When the model began to work on its next turn, on the runner clock. */
  thinkingSince: number | null
  /** The session is live: running, or waiting for an answer. */
  active: boolean
  /**
   * The ticking clock of the page, on the runner clock, when the page shows a
   * clock of its own. The live reply then reads it, so its time and the
   * clock of the page change in the same draw. Unset: the reply ticks alone.
   */
  now?: number | null
  /** Receives the buttons of each item that has some, for a pinned bar. */
  registerAnchor?: RegisterAnchor
  /** What shows under an ended reply, from the items after it. */
  receipt?: Receipt<I>
  /** More buttons beside the copy button of the last reply, once it ends. */
  actions?: React.ReactNode
  /**
   * What shows after the turns, as the hold of a queued run. A failure of a
   * run is an item of the host, with its renderer, so it keeps its place
   * when more items come after it.
   */
  tail?: React.ReactNode
  /** The messages on their way, in order, after everything else. */
  outgoing?: readonly Outgoing[]
  /** The name of the transcript for a screen reader. */
  label?: string
  className?: string
}) {
  const content = React.useRef<HTMLDivElement>(null)
  const viewport = React.useRef<HTMLDivElement>(null)
  useCardFloor(content, viewport, cards.size > 0)
  useEndInFrame(content, viewport)
  const grouped = rowsOf(items)
  // The next turn joins the last reply of this run, even when the pull
  // request card of the run sits after it. A message of the owner after
  // that reply starts a new one.
  const at = grouped.findLastIndex(
    (row) =>
      (row.type === "reply" && !row.past) ||
      (row.type === "item" && row.item.type === "user"),
  )
  const lastRow = grouped[at]
  const last = lastRow?.type === "reply" ? lastRow : undefined
  const thinkingAlone = thinking && last === undefined
  const rows = withReceipts(grouped, receipt, (row) => {
    if (row.past) return replyEnded(row.turns, false, false) ? "ended" : null
    const thinks = thinking && row.id === last?.id
    if (replyEnded(row.turns, thinks, active)) return "ended"
    return thinks || active || row.turns.some((t) => t.turn.live)
      ? "live"
      : null
  })
  const receiptOf = (row: Extract<Row<I>, { type: "reply" }>) =>
    receipt !== undefined && row.taken.length > 0
      ? receipt.render({ turns: row.turns, items: row.taken })
      : undefined
  return (
    <LiveNowContext value={now}>
      <Conversation className={cn("@container/tr", className)}>
        <ConversationContent ref={content} viewportRef={viewport} label={label}>
          {rows.map((row) => (
            <ConversationItem key={row.id} id={row.id}>
              {row.type === "item" ? (
                <ItemPart
                  item={row.item}
                  renderers={renderers}
                  skills={skills}
                  files={files}
                  registerAnchor={registerAnchor}
                />
              ) : row.past ? (
                // An earlier run of the chat: history. Its calls open in a
                // sheet of their own, and the pinned bar never points at it.
                <CallSheetProvider turns={row.turns.map((t) => t.turn)}>
                  <AgentMessage
                    turns={row.turns}
                    cards={NO_CARDS}
                    failure={null}
                    thinking={false}
                    active={false}
                    registerAnchor={NO_ANCHOR}
                    receipt={receiptOf(row)}
                  />
                </CallSheetProvider>
              ) : (
                <AgentMessage
                  turns={row.turns}
                  cards={cards}
                  failure={failure}
                  thinking={thinking && row.id === last?.id}
                  thinkingSince={thinkingSince}
                  active={active}
                  registerAnchor={registerAnchor}
                  receipt={receiptOf(row)}
                  actions={row.id === last?.id ? actions : undefined}
                />
              )}
            </ConversationItem>
          ))}
          {tail && <ConversationItem id="tail">{tail}</ConversationItem>}
          {outgoing?.map((message) => (
            <ConversationItem key={message.id} id={`outgoing-${message.id}`}>
              <UserMessage
                text={message.text}
                {...(message.files.length > 0 ? { files: message.files } : {})}
                fileParts={files}
                skills={
                  message.skill === null
                    ? skills
                    : new Set([...skills, message.skill])
                }
                failure={message.failure}
              />
            </ConversationItem>
          ))}
          {thinkingAlone && (
            // The reply before its first turn, in the shape it keeps when that
            // turn comes, so "Thinking" stays in one place.
            <ConversationItem id="thinking">
              <AgentMessage
                turns={[]}
                cards={cards}
                failure={failure}
                thinking
                thinkingSince={thinkingSince}
                active={active}
                registerAnchor={registerAnchor}
              />
            </ConversationItem>
          )}
        </ConversationContent>
      </Conversation>
    </LiveNowContext>
  )
}

type AnyRenderer = React.ComponentType<RendererProps<ChatItem>>

/**
 * One item that is not a turn: the renderer of the host for its kind, else
 * the default part of a marker or a message. A kind with neither shows
 * nothing.
 */
function ItemPart<I extends ChatItem>({
  item,
  renderers,
  skills,
  files,
  registerAnchor,
}: {
  item: I
  renderers: Renderers<I> | undefined
  skills: ReadonlySet<string>
  files: FileParts | undefined
  registerAnchor: RegisterAnchor | undefined
}) {
  // A mapped type cannot be read with the open `type` of a generic item.
  const byType = renderers as Partial<Record<string, AnyRenderer>> | undefined
  const Renderer =
    byType !== undefined && Object.hasOwn(byType, item.type)
      ? byType[item.type]
      : undefined
  if (Renderer !== undefined) {
    return <Renderer item={item} registerAnchor={registerAnchor} />
  }
  const core = item as ChatItem as CoreItem
  if (core.type === "marker") return <MarkerRow>{core.text}</MarkerRow>
  if (core.type === "user") {
    return (
      <UserMessage
        text={core.text}
        note={core.note}
        files={core.files}
        fileParts={files}
        skills={skills}
      />
    )
  }
  return null
}
