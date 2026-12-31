// The message of a new branch on its way to the composer of the branch (edit
// and branch spec 6). The owner can be in the branch before the message comes,
// so it never takes the place of words, notes or files that stand there.
import { uniqueNotes, type ThreadTurn } from "@jrnxf/tiller/chat/client"

import { storedText } from "./draft-files"
import { appDrafts } from "@/api/thread-drafts"

type OwnMessage = Pick<
  ThreadTurn["messages"][number],
  "text" | "notes" | "attachments"
>

/** `inDraft`: the draft of the branch had the words and the notes already. */
export type HandedMessage = { message: OwnMessage; inDraft: boolean }

/** The messages that no composer took yet. */
const handed = new Map<string, HandedMessage>()
/** The open composers, by thread. */
const takers = new Map<string, () => void>()

const CHANNEL = "tiller-branch-message"
/** A post comes to each other channel of its own window too. */
const WINDOW = crypto.randomUUID()
type Told = { from: string; threadId: string; message: OwnMessage }

/**
 * What stands after the message in a text, with the blank line, or null for a
 * text that does not start with the message.
 */
export function afterMessage(text: string, message: string): string | null {
  if (text === message) return ""
  return text.startsWith(`${message}\n\n`) ? text.slice(message.length) : null
}

/** The message first, then the words of the owner after a blank line. */
export function withMessage(text: string, message: string): string {
  if (text.trim() === "") return message
  if (message === "" || afterMessage(text, message) !== null) return text
  return `${message}\n\n${text}`
}

/** Gives the message to the composer of this window. False: none is open. */
function give(threadId: string, message: OwnMessage): boolean {
  const take = takers.get(threadId)
  if (take === undefined) return false
  handed.set(threadId, { message, inDraft: false })
  take()
  return true
}

/**
 * Hands the message to the branch. True: its composer is open here, and has
 * the message. Else the draft of the branch has it for the next composer, and
 * its files wait here, as no draft keeps a file.
 */
export function handOffMessage(
  threadId: string,
  { text, notes, attachments }: OwnMessage,
): boolean {
  const message = { text, notes, attachments }
  const taken = give(threadId, message)
  if (!taken) {
    const draft = appDrafts.read(threadId)
    // The draft first: the words are safe also when this page closes now.
    appDrafts.write(threadId, {
      text: withMessage(draft.text, storedText(text)),
      notes: uniqueNotes([...(notes ?? []), ...draft.notes]),
    })
    handed.set(threadId, { message, inDraft: true })
  }
  // The field of another window writes its own text over the draft.
  const channel = new BroadcastChannel(CHANNEL)
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no origin
  channel.postMessage({ from: WINDOW, threadId, message } satisfies Told)
  channel.close()
  return taken
}

/** The message that waits for the composer of a branch, or null. */
export function handedMessageOf(threadId: string): HandedMessage | null {
  return handed.get(threadId) ?? null
}

/** Drops the message once the composer holds it. */
export function dropHandedMessage(threadId: string) {
  handed.delete(threadId)
}

/** `take` runs for each message that comes while this composer is open. */
export function onHandedMessage(
  threadId: string,
  take: () => void,
): () => void {
  takers.set(threadId, take)
  const channel = new BroadcastChannel(CHANNEL)
  channel.addEventListener("message", ({ data }: MessageEvent<Told>) => {
    if (data.from !== WINDOW && data.threadId === threadId) {
      give(threadId, data.message)
    }
  })
  return () => {
    channel.close()
    if (takers.get(threadId) === take) takers.delete(threadId)
  }
}
