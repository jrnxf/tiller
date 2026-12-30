// The line under a message: copy, reply to and the time. It shows on hover
// and on keyboard focus, and it always holds its space, so nothing moves. A
// touch screen has no hover, so it always shows there.
import { addDraftNote, type ThreadEntry } from "@jrnxf/tiller/chat/client"
import { ReplyIcon } from "lucide-react"
import { flushSync } from "react-dom"

import { TimeText } from "./quiet-row"
import { useThreadActions } from "./thread-actions"
import { appDrafts } from "@/api/thread-drafts"
import { CopyAction } from "@/components/chat/copy-action"
import { textAnchorOf } from "@/components/notes/text-anchor"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** The stored text that "Reply to" quotes. */
export type ReplySource = { seq: ThreadEntry["seq"]; text: string }

export function MessageFoot({
  text,
  at,
  reply = null,
  own = false,
  hidden = false,
}: {
  /** What "Copy" copies. Empty for a message of files alone. */
  text: string
  at: number | null
  reply?: ReplySource | null
  /** The message is of the owner: the line is at the right. */
  own?: boolean
  /** The message is not complete: the line only holds its space. */
  hidden?: boolean
}) {
  const time =
    at === null ? null : <TimeText at={at} className="px-1.25 leading-4.5" />
  return (
    <div
      data-slot="message-foot"
      className={cn(
        // The icons, not their buttons, line up with the edge of the text.
        "mt-0.5 flex h-6 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100",
        own ? "-mr-1.25 self-end" : "-ml-1.25",
      )}
    >
      {!hidden && (
        <>
          {own && time}
          {text !== "" && (
            <CopyAction text={text} label="Copy message" variant="quiet" />
          )}
          {reply !== null && <ReplyAction source={reply} />}
          {!own && time}
        </>
      )}
    </div>
  )
}

/** Puts the message in the tray of the composer, and the caret in its field. */
function ReplyAction({ source: { seq, text } }: { source: ReplySource }) {
  const actions = useThreadActions()
  if (actions === null) return null
  const { field, threadId } = actions
  return (
    <Button
      variant="quiet"
      size="icon-xs"
      aria-label="Reply to this message"
      onClick={() => {
        // The composer shows the quote before its field takes the focus.
        flushSync(() =>
          addDraftNote(appDrafts, threadId, {
            text: "",
            on: textAnchorOf({
              seq,
              source: text,
              start: 0,
              end: text.length,
              quote: text,
            }),
          }),
        )
        field.current?.focus()
      }}
    >
      <ReplyIcon />
    </Button>
  )
}
