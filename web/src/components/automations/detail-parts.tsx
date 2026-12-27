// The small parts that the head, the settings and the history of the detail
// view share (automations spec 5.15).
import { Link } from "@tanstack/react-router"
import { ArrowUpRightIcon } from "lucide-react"
import * as React from "react"

import { lineParts } from "@/api/automation-view"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * One line of an agent. It is plain text: a code span keeps its look, and
 * each other mark of markdown goes.
 */
export function AgentLine({ text }: { text: string }) {
  return lineParts(text).map((part, index) =>
    part.code ? (
      <code
        // The parts of one text never change their places.
        key={index}
        className="rounded-sm bg-fg7 px-1 py-px font-mono text-xs font-medium"
      >
        {part.text}
      </code>
    ) : (
      <React.Fragment key={index}>{part.text}</React.Fragment>
    ),
  )
}

/** A thread that a sentence or a setting names. */
export function ThreadLink({ id, title }: { id: string; title: string }) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: id }}
      className="rounded-sm font-medium text-foreground underline decoration-border-strong underline-offset-3 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {title}
      <ArrowUpRightIcon
        aria-hidden
        className="ml-1 inline size-3 align-baseline text-muted-foreground"
      />
    </Link>
  )
}

/** An act of the owner that the view draws as a button. */
export type DetailButton = {
  /** The stable id of the command. */
  command: string
  /** Why the button is off, or false. The words are its title. */
  off: string | false
  busy: boolean
  /** The act before removed the button that had the focus: take it. */
  takesFocus: boolean
  onFocused: () => void
  onPress: () => void
}

/**
 * One act of the owner. It keeps the focus while it is off, so a press with
 * the keyboard does not lose its place.
 */
export function ActButton({
  act: { command, off, busy, takesFocus, onFocused, onPress },
  phone = false,
  className,
  ...props
}: {
  act: DetailButton
  /** 44px, for a thumb. */
  phone?: boolean
} & Omit<
  React.ComponentProps<typeof Button>,
  "size" | "disabled" | "onClick"
>) {
  const ref = React.useRef<HTMLButtonElement>(null)
  React.useLayoutEffect(() => {
    if (!takesFocus) return
    if (
      document.activeElement === null ||
      document.activeElement === document.body
    ) {
      ref.current?.focus({ preventScroll: true })
    }
    onFocused()
  }, [takesFocus, onFocused])
  return (
    <Button
      ref={ref}
      size={phone ? "touch" : "sm"}
      data-command={command}
      disabled={off !== false}
      focusableWhenDisabled
      title={off === false ? undefined : off}
      aria-busy={busy || undefined}
      onClick={onPress}
      className={cn(phone && "h-11", className)}
      {...props}
    />
  )
}
