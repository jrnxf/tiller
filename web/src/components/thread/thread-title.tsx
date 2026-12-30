// The title in the top bar of a thread. A click on it edits the name in its
// place. Enter and a press outside save, Esc cancels. The row menu keeps its
// Rename.
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"
import { readName, storedNameOf, useRowActions } from "@/components/row-menu"
import { Input } from "@/components/ui/input"

import type { ListThread } from "@jrnxf/tiller/chat/client"

export function ThreadTitle({
  threadId,
  title,
}: {
  /** The thread to rename, or undefined while the view loads. */
  threadId: string | undefined
  title: string
}) {
  const snapshot = useThreadListSnapshot()
  const thread =
    threadId === undefined
      ? undefined
      : [...snapshot.all, ...snapshot.archived].find(
          (row) => row.summary.id === threadId,
        )
  const actions = useRowActions()
  const button = React.useRef<HTMLButtonElement>(null)
  // The thread of the click. A rename goes to it, also when the page shows
  // another thread by then.
  const [editing, setEditing] = React.useState<ListThread | null>(null)
  // The new name shows until the runner answers, so the old one does not
  // come back for a moment.
  const [sent, setSent] = React.useState<string | null>(null)
  // A key ended the edit, so the title takes the focus back.
  const refocus = React.useRef(false)
  React.useLayoutEffect(() => {
    if (editing !== null || !refocus.current) return
    refocus.current = false
    button.current?.focus()
  }, [editing])

  if (editing !== null) {
    const name = storedNameOf(editing.summary)
    return (
      <TitleField
        name={name}
        onEnd={(next, byKey) => {
          setEditing(null)
          refocus.current = byKey
          if (next === null || next === name) return
          setSent(next)
          void actions.rename(editing, next).then(() => setSent(null))
        }}
      />
    )
  }
  if (thread === undefined) {
    return <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
  }
  return (
    // The padding of the button is outside the line, so the title stands
    // where the plain one of the skeleton stood.
    <h1 className="-mx-2 flex min-w-0 text-sm font-semibold">
      <button
        ref={button}
        type="button"
        data-slot="thread-title"
        className="min-w-0 cursor-text truncate rounded-md px-2 py-1 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={() => setEditing(thread)}
      >
        {sent ?? title}
      </button>
    </h1>
  )
}

function TitleField({
  name,
  onEnd,
}: {
  /** The stored name, with its marks. */
  name: string
  /** The end of the edit: the name to save, or null for a cancel. */
  onEnd: (next: string | null, byKey: boolean) => void
}) {
  const helpId = React.useId()
  const [text, setText] = React.useState(name)
  const { next, valid, trouble } = readName(text)
  const ended = React.useRef(false)
  const end = (to: string | null, byKey: boolean) => {
    // The field loses the focus as it goes: that is no second end.
    if (ended.current) return
    ended.current = true
    onEnd(to, byKey)
  }
  const field = React.useRef<HTMLInputElement>(null)
  const leave = React.useEffectEvent(() => end(valid ? next : null, false))
  React.useLayoutEffect(() => {
    const input = field.current
    input?.focus()
    input?.select()
    return () => {
      // A key can open another thread with the edit open. That is a press
      // outside, so the name is saved. The browser sends no blur for a field
      // that goes with its page. The field stays when React only runs the
      // effect again (strict mode).
      queueMicrotask(() => {
        if (input?.isConnected === false) leave()
      })
    }
  }, [])
  return (
    <div className="relative -ml-2 min-w-0 flex-1">
      <Input
        ref={field}
        data-slot="thread-title-field"
        aria-label="Name of the thread"
        aria-invalid={trouble !== null || undefined}
        aria-describedby={trouble === null ? undefined : helpId}
        variant="title"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          // The window lost the focus, not the field.
          if (!document.hasFocus()) return
          // A name that is too long stays, with its words: nothing is lost.
          if (trouble !== null) return
          end(valid ? next : null, false)
        }}
        onKeyDown={(event) => {
          // Enter and Esc of an input method pick or drop its word.
          if (event.nativeEvent.isComposing) return
          if (event.key === "Escape") {
            // This Esc is for the name only, not for the view around it.
            event.preventDefault()
            event.stopPropagation()
            end(null, true)
          } else if (event.key === "Enter") {
            event.preventDefault()
            event.stopPropagation()
            if (trouble === null) end(valid ? next : null, true)
          }
        }}
      />
      <p
        id={helpId}
        role="status"
        className="absolute top-full left-0 z-10 mt-1 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md empty:hidden"
      >
        {trouble}
      </p>
    </div>
  )
}
