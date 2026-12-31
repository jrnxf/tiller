// The message of a new branch on its way to the composer of the branch (edit
// and branch spec 6). The draft of the branch has its words and notes too.
// This has its files, which no draft keeps.
import type { ThreadTurn } from "@jrnxf/tiller/chat/client"

type OwnMessage = ThreadTurn["messages"][number]

const handed = new Map<string, OwnMessage>()

/** Hands the message to the composer of the branch with this id. */
export function handOffMessage(threadId: string, message: OwnMessage) {
  handed.set(threadId, message)
}

/** The message that a new branch opens with, or null. */
export function handedMessageOf(threadId: string): OwnMessage | null {
  return handed.get(threadId) ?? null
}

/** Drops the message once the composer holds it. */
export function dropHandedMessage(threadId: string) {
  handed.delete(threadId)
}
