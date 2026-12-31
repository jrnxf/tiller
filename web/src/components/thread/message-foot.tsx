// The line under a message: copy, reply to and the time. It shows on hover
// and on keyboard focus, and it always holds its space, so nothing moves. A
// touch screen has no hover, so it always shows there.
import { addDraftNote, type ThreadEntry } from "@jrnxf/tiller/chat/client"
import { PencilIcon, ReplyIcon } from "lucide-react"
import { flushSync } from "react-dom"

import { MessageMenu, type MessageMenuOf } from "./branch-message"
import { TimeText } from "./quiet-row"
import { useThreadActions } from "./thread-actions"
import { appDrafts } from "@/api/thread-drafts"
import { CopyAction } from "@/components/chat/copy-action"
import { textAnchorOf } from "@/components/notes/text-anchor"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

// On a touch screen each button takes taps in a 44px area, with no change to
// its look. The area goes only over room that is free. Under a message of the
// owner the next row starts after 6px, and under an answer after 10px. Copy
// and Reply share the gap between them: Copy grows to the edge of the screen,
// and Reply over the time.
const touchArea = "relative pointer-coarse:after:absolute"
const ownArea =
  "pointer-coarse:after:-inset-x-2.75 pointer-coarse:after:-top-3.75 pointer-coarse:after:-bottom-1.75"
const answerArea = "pointer-coarse:after:-inset-y-2.75"
const copyArea = "pointer-coarse:after:-left-5 pointer-coarse:after:-right-0.5"
const replyArea = "pointer-coarse:after:-left-0.5 pointer-coarse:after:-right-5"
// Copy and Edit of the owner stand further apart on a touch screen: the edge
// of the screen is 11px after the last button.
const ownCopyArea =
  "pointer-coarse:after:-left-5 pointer-coarse:after:-right-0.25 pointer-coarse:after:-top-3.75 pointer-coarse:after:-bottom-1.75"
const editArea =
  "pointer-coarse:ml-2 pointer-coarse:after:-left-2.25 pointer-coarse:after:-right-2.75 pointer-coarse:after:-top-3.75 pointer-coarse:after:-bottom-1.75"

/**
 * For the text over the line: the touch areas reach its last line, and a link
 * there keeps its own taps. The box of the message needs `isolate`.
 */
export const LINKS_OVER_AREAS =
  "pointer-coarse:[&_:is(a,button):not(.absolute)]:relative pointer-coarse:[&_:is(a,button):not(.absolute)]:z-1"

/** The stored text that "Reply to" quotes. */
export type ReplySource = { seq: ThreadEntry["seq"]; text: string }

export function MessageFoot({
  text,
  at,
  reply = null,
  own = false,
  edit,
  menu,
  hidden = false,
}: {
  /** What "Copy" copies. Empty for a message of files alone. */
  text: string
  at: number | null
  reply?: ReplySource | null
  /** The message is of the owner: the line is at the right. */
  own?: boolean
  /** Puts the message of the owner back in the field. Unset: no pencil. */
  edit?: (() => void) | undefined
  /** The menu of a message of the owner. Unset: none. */
  menu?: MessageMenuOf | undefined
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
        "mt-0.5 flex h-6 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 has-aria-busy:opacity-100 has-aria-expanded:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100",
        own ? "-mr-1.25 self-end" : "-ml-1.25",
      )}
    >
      {!hidden && (
        <>
          {own && time}
          {text !== "" && (
            <CopyAction
              text={text}
              label="Copy message"
              variant="quiet"
              className={cn(
                touchArea,
                own
                  ? edit === undefined && menu === undefined
                    ? ownArea
                    : ownCopyArea
                  : cn(answerArea, copyArea),
              )}
            />
          )}
          {edit !== undefined && (
            <Button
              variant="quiet"
              size="icon-xs"
              className={cn(touchArea, text === "" ? ownArea : editArea)}
              aria-label="Edit the message"
              title="Put the message back in the field"
              data-command="edit-message"
              onClick={edit}
            >
              <PencilIcon />
            </Button>
          )}
          {menu !== undefined && (
            <MessageMenu
              {...menu}
              text={text}
              className={cn(
                touchArea,
                text === "" && edit === undefined ? ownArea : editArea,
                // After Edit, or the two areas would share the gap.
                edit !== undefined && "pointer-coarse:ml-4.5",
              )}
            />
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
      className={cn(touchArea, answerArea, replyArea)}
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
