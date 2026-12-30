// The title in the top bar of a thread. A click on it edits the name in its
// place. Enter and a press outside save, Esc cancels. The row menu keeps its
// Rename.
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"
import { readName, storedNameOf, useRowActions } from "@/components/row-menu"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { isTextTarget } from "@/lib/shortcut"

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
  const helpId = React.useId()
  const button = React.useRef<HTMLButtonElement>(null)
  // The thread of the click. A rename goes to it, also when the page shows
  // another thread by then. `refused` is the name that the runner did not
  // take: the field opens again with it, so no typed word is lost.
  const [editing, setEditing] = React.useState<{
    thread: ListThread
    refused?: string
  } | null>(null)
  // The new name shows until the runner answers, so the old one does not
  // come back for a moment.
  const [sent, setSent] = React.useState<string | null>(null)
  /** The count of the names sent: only the last one opens the field again. */
  const sends = React.useRef(0)
  // A key ended the edit, so the title takes the focus back.
  const refocus = React.useRef(false)
  React.useLayoutEffect(() => {
    if (editing !== null || !refocus.current) return
    refocus.current = false
    button.current?.focus()
  }, [editing])

  if (editing !== null) {
    const { thread: named, refused } = editing
    const name = storedNameOf(named.summary)
    return (
      <TitleField
        name={name}
        refused={refused}
        onEnd={(next, byKey) => {
          setEditing(null)
          refocus.current = byKey
          if (next === null || next === name) return
          setSent(next)
          const send = ++sends.current
          void actions.rename(named, next).then((renamed) => {
            if (send !== sends.current) return
            setSent(null)
            // An edit that is open by now keeps its own words.
            if (renamed) return
            setEditing((open) => open ?? { thread: named, refused: next })
          })
        }}
      />
    )
  }
  if (thread === undefined) {
    return <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
  }
  return (
    <>
      {/* The padding of the button is outside the line, so the title stands
          where the plain one of the skeleton stood. */}
      <h1 className="-mx-2 flex min-w-0 text-sm font-semibold">
        <button
          ref={button}
          type="button"
          data-slot="thread-title"
          aria-describedby={helpId}
          className="min-w-0 cursor-text truncate rounded-md px-2 py-1 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => setEditing({ thread })}
        >
          {sent ?? title}
        </button>
      </h1>
      {/* Outside the heading, so its text is the title alone. */}
      <span id={helpId} hidden>
        Rename
      </span>
    </>
  )
}

function TitleField({
  name,
  refused,
  onEnd,
}: {
  /** The stored name, with its marks. */
  name: string
  /** The name that the runner did not take, to try again or to change. */
  refused?: string
  /** The end of the edit: the name to save, or null for a cancel. */
  onEnd: (next: string | null, byKey: boolean) => void
}) {
  const helpId = React.useId()
  const [text, setText] = React.useState(refused ?? name)
  const { next, valid, trouble } = readName(text)
  const ended = React.useRef(false)
  const end = (to: string | null, byKey: boolean) => {
    // The field loses the focus as it goes: that is no second end.
    if (ended.current) return
    ended.current = true
    onEnd(to, byKey)
  }
  const field = React.useRef<HTMLInputElement>(null)
  // Only Enter sends a refused name again. A press outside does not, so the
  // owner does not get the same refusal for each press.
  const again = refused !== undefined && next === refused
  const leave = React.useEffectEvent(() => {
    // The line under the field went with the page, so a toast says it.
    if (trouble !== null && !ended.current) {
      toast.add({
        title: "The name was not saved",
        description: trouble,
        timeout: 8_000,
      })
    }
    end(valid && !again ? next : null, false)
  })
  const start = React.useEffectEvent((input: HTMLInputElement) => {
    if (refused === undefined) {
      input.focus()
      input.select()
      // The owner can write in another field when the refusal comes.
    } else if (!isTextTarget(document.activeElement)) {
      input.focus()
      input.setSelectionRange(refused.length, refused.length)
    }
  })
  React.useLayoutEffect(() => {
    const input = field.current
    if (input !== null) start(input)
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
          // So does a refused name.
          if (trouble !== null || again) return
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
