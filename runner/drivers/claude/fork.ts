// The copy of a Claude session up to the point before one message, for a
// branch of a thread (edit and branch spec 5). `forkSession` copies the file
// of the session with new message ids. It starts no process, makes no model
// call and does not change the first session.
import {
  deleteSession,
  forkSession,
  getSessionMessages,
} from "@anthropic-ai/claude-agent-sdk"

import { type ForkPoint, ForkRefused } from "../../queue/types"

/**
 * Gives the id of the new session, or "" when nothing stands before the
 * message.
 *
 * The point of `forkSession` is inclusive, so it needs the entry before the
 * message. `getSessionMessages` gives nothing from before a compaction, but a
 * copy that ends at the message has no later compaction. So a first copy ends
 * at the message, its list names the entry before it, and the second copy ends
 * there. The first one goes away again.
 *
 * No call names a project folder, so the SDK looks in all of them. The copy
 * stands beside the first session. A thread with no folder has a folder of its
 * own, so its branch resumes from another one than that of the copy. Claude
 * Code finds a session by its id from there.
 */
export async function forkBefore(
  { session, turn }: ForkPoint,
  title: string,
): Promise<string> {
  const upTo = await forkSession(session, { upToMessageId: turn }).catch(
    (error: unknown) => {
      throw refusalOf(error)
    },
  )
  try {
    const before = (await getSessionMessages(upTo.sessionId)).at(-2)
    if (before === undefined) return ""
    const fork = await forkSession(upTo.sessionId, {
      upToMessageId: before.uuid,
      title,
    })
    return fork.sessionId
  } finally {
    await deleteSession(upTo.sessionId).catch(() => undefined)
  }
}

/** Removes a copy that no thread uses. It never rejects. */
export async function dropCopy(session: string): Promise<void> {
  if (session === "") return
  await deleteSession(session).catch((error: unknown) => {
    const why = error instanceof Error ? error.message : "no reason"
    console.error(`The copy of a Claude session stays: ${why}`)
  })
}

/** The texts are those of the SDK 0.3.353. They name a path of the owner. */
function refusalOf(error: unknown): unknown {
  const text = error instanceof Error ? error.message : ""
  if (/^Message .+ not found/.test(text)) {
    return new ForkRefused(
      "Claude Code did not keep this message, so no thread can branch from it.",
    )
  }
  if (/^Session .+ (not found|has no messages)/.test(text)) {
    return new ForkRefused(
      "Claude Code no longer has the session of this message, so no thread can branch from it.",
    )
  }
  return error
}
