// The chats of a parent thread with its child threads (tools for threads
// spec 5.6): which turns of the parent show as one item, and what each child
// and the parent said to each other in them. The runner writes the end of a
// child turn into the parent as a notice, which starts a turn of the parent.
// So three updates of a child were three turns, each with a wall of text.
import { parseChildNotice, type ChildEnd } from "../protocol"
import {
  isThreadSend,
  type ThreadNotice,
  type ThreadStep,
  type ThreadTurn,
} from "./thread-turns"

/** One message of a chat. */
export type ChildChatMessage = {
  /** Stable while the log grows. */
  key: string
  by: "child" | "parent"
  /** Markdown, as its agent wrote it. */
  text: string
  /** How the turn of the child ended. Null for a message that ended none. */
  end: ChildEnd | null
  at: number | null
}

/** The chat with one child, in the turns of one item. */
export type ChildChat = {
  thread: string
  /** The title of the child when it last ended a turn. Null when none did. */
  title: string | null
  messages: ChildChatMessage[]
  /** No later item of the thread has a chat with this child. */
  newest: boolean
}

/** Turns of the parent that show as one item: the chats, then `last`. */
export type ChildChats = {
  /** One chat for each child, in the order of their first messages. */
  chats: ChildChat[]
  /** The turns before `last`. Each one only read its notice, or answered it. */
  earlier: ThreadTurn[]
}

/** An item of the conversation: one turn, or the turns of a child chat. */
export type ThreadItem = {
  /**
   * The id of one of its turns. It stays the same when a turn joins at the
   * end, and when a page of earlier turns lands before it.
   */
  id: string
  /** The turn that shows as a turn does: the last one of the item. */
  turn: ThreadTurn
  child: ChildChats | null
}

/** The items of the last call, so an item that did not change keeps its object. */
export type ThreadItemsCache = Map<string, ThreadItem>

export function createThreadItemsCache(): ThreadItemsCache {
  return new Map()
}

/**
 * Whether a turn did nothing that has its own place in the conversation: it
 * only wrote text, thought, or wrote to a thread. A turn that did more keeps
 * its place, so the next message of a child starts a new item after it.
 */
function isQuiet(turn: ThreadTurn): boolean {
  return (
    !turn.running &&
    turn.messages.length === 0 &&
    turn.steers.length === 0 &&
    turn.cut === null &&
    turn.failed === null &&
    turn.startLines.length === 0 &&
    turn.lines.length === 0 &&
    turn.pullRequests.length === 0 &&
    turn.reminders.length === 0 &&
    turn.receipts.length === 0 &&
    turn.answers.length === 0 &&
    turn.steps.every(
      ({ step }) => step.kind === "thinking" || isThreadSend(step),
    )
  )
}

/** The message that a step sent to a thread, or null when it sent none. */
function sentBy({
  step,
}: ThreadStep): { thread: string; text: string; at: number | null } | null {
  if (!isThreadSend(step) || step.status !== "done" || step.isError) return null
  const thread = step.input?.["thread"]
  const text = step.input?.["text"]
  if (typeof thread !== "string" || typeof text !== "string") return null
  return { thread, text, at: step.resultAt ?? step.startedAt }
}

function threadOf(notice: ThreadNotice): string | null {
  return notice.from.kind === "thread" ? notice.from.thread : null
}

function chatsOf(turns: readonly ThreadTurn[]): Omit<ChildChat, "newest">[] {
  const chats = new Map<string, Omit<ChildChat, "newest">>()
  for (const turn of turns) {
    for (const [index, notice] of turn.notices.entries()) {
      const thread = threadOf(notice)
      if (thread === null) continue
      const said = parseChildNotice(notice.text)
      const chat = chats.get(thread) ?? { thread, title: null, messages: [] }
      chat.title = said?.title ?? chat.title
      chat.messages.push({
        key: `${turn.id}:notice:${index}`,
        by: "child",
        text: said?.text ?? notice.text,
        end: said?.end ?? null,
        at: notice.at,
      })
      chats.set(thread, chat)
    }
    for (const step of turn.steps) {
      const sent = sentBy(step)
      // A message to a thread that has no chat here stays a step of the fold.
      if (sent === null) continue
      chats.get(sent.thread)?.messages.push({
        key: `${turn.id}:step:${step.step.step}`,
        by: "parent",
        text: sent.text,
        end: null,
        at: sent.at,
      })
    }
  }
  return [...chats.values()]
}

/** The turns of an item, oldest first. */
function turnsOf(item: ThreadItem): ThreadTurn[] {
  return [...(item.child?.earlier ?? []), item.turn]
}

function sameItem(a: ThreadItem, b: ThreadItem): boolean {
  const own = turnsOf(a)
  const other = turnsOf(b)
  return (
    (a.child === null) === (b.child === null) &&
    own.length === other.length &&
    own.every((turn, index) => turn === other[index]) &&
    (a.child?.chats ?? []).every(
      (chat, index) => chat.newest === b.child?.chats[index]?.newest,
    )
  )
}

/**
 * The turns as the conversation shows them. A turn that the messages of
 * child threads started is a child chat, and the next such turn joins it
 * while the turns of the chat are quiet. `children` holds the child threads
 * that the list knows. A thread is a child too when the runner wrote a
 * notice of its end here, so the items are right before the list loads. A
 * message of any other thread stays in its turn.
 */
export function threadItems(
  turns: readonly ThreadTurn[],
  children: ReadonlySet<string>,
  cache?: ThreadItemsCache,
): ThreadItem[] {
  const known = new Set(children)
  for (const notice of turns.flatMap((turn) => turn.notices)) {
    const thread = threadOf(notice)
    if (thread !== null && parseChildNotice(notice.text) !== null) {
      known.add(thread)
    }
  }
  const groups: { turns: ThreadTurn[]; child: boolean }[] = []
  for (const turn of turns) {
    const child =
      turn.notices.length > 0 &&
      turn.notices.every((notice) => known.has(threadOf(notice) ?? ""))
    const group = groups.at(-1)
    if (child && group?.child === true && group.turns.every(isQuiet)) {
      group.turns.push(turn)
    } else {
      groups.push({ turns: [turn], child })
    }
  }
  // From the end, so the first chat of a child is its newest one.
  const seen = new Set<string>()
  const items = groups
    .toReversed()
    .flatMap(({ turns: own, child }): ThreadItem[] => {
      const turn = own.at(-1)
      const first = own[0]
      if (turn === undefined || first === undefined) return []
      const id = (own.find((one) => cache?.has(one.id)) ?? first).id
      if (!child) return [{ id, turn, child: null }]
      const chats = chatsOf(own).map((chat) => ({
        ...chat,
        newest: !seen.has(chat.thread),
      }))
      for (const chat of chats) seen.add(chat.thread)
      return [{ id, turn, child: { chats, earlier: own.slice(0, -1) } }]
    })
    .toReversed()
    .map((item) => {
      const old = cache?.get(item.id)
      return old !== undefined && sameItem(old, item) ? old : item
    })
  if (cache !== undefined) {
    cache.clear()
    for (const item of items) cache.set(item.id, item)
  }
  return items
}

/** The item of each turn, by turn id: a jump to a turn goes to its item. */
export function itemIds(items: readonly ThreadItem[]): Map<string, string> {
  return new Map(
    items.flatMap((item) =>
      turnsOf(item).map((turn): [string, string] => [turn.id, item.id]),
    ),
  )
}
