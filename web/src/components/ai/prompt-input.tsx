import {
  ArrowUpIcon,
  FileIcon,
  PlusIcon,
  SquareIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

/** The chat states of the `ai` package, kept local. */
export type ChatStatus = "ready" | "submitted" | "streaming" | "error"

/** The card you type in. A form, so Enter sends it. */
export function PromptInput({
  className,
  onSubmit,
  children,
  ...props
}: Omit<React.ComponentProps<"form">, "onSubmit"> & { onSubmit: () => void }) {
  return (
    <form
      className={cn("relative w-full", className)}
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
      {...props}
    >
      <InputGroup className="h-auto rounded-3xl border-foreground/10 bg-card shadow-none transition-[border-color] hover:border-foreground/15 has-[[data-slot=input-group-control]:focus-visible]:border-foreground/20 has-[[data-slot=input-group-control]:focus-visible]:ring-0 dark:border-foreground/10 dark:bg-card">
        {children}
      </InputGroup>
    </form>
  )
}

export function PromptInputHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <InputGroupAddon
      align="block-start"
      className={cn("flex-wrap gap-2 px-3 pt-3 pb-0", className)}
      {...props}
    />
  )
}

export function PromptInputTextarea({
  className,
  onKeyDown,
  ...props
}: React.ComponentProps<typeof InputGroupTextarea>) {
  return (
    <InputGroupTextarea
      name="message"
      rows={1}
      className={cn(
        // The base field is 16px, and 14px from md. A touch screen keeps
        // 16px at every width: iOS zooms the page when a field under 16px
        // takes the focus, and the zoom stays after the keyboard goes.
        "field-sizing-content max-h-48 min-h-12 px-4 pt-3.5 pb-1 leading-6 placeholder:text-muted-foreground/80 md:text-base pointer-fine:md:text-sm",
        className,
      )}
      onKeyDown={(e) => {
        onKeyDown?.(e)
        if (e.defaultPrevented) return
        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
        e.preventDefault()
        const form = e.currentTarget.form
        const submit = form?.querySelector<HTMLButtonElement>(
          'button[type="submit"]',
        )
        if (
          submit?.getAttribute("aria-disabled") === "true" ||
          submit?.disabled
        )
          return
        form?.requestSubmit()
      }}
      {...props}
    />
  )
}

export function PromptInputFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <InputGroupAddon
      align="block-end"
      className={cn("justify-between gap-1 px-2.5 pt-1.5 pb-2.5", className)}
      {...props}
    />
  )
}

export function PromptInputTools({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex min-w-0 items-center gap-1", className)}
      {...props}
    />
  )
}

export function PromptInputButton({
  className,
  size,
  ...props
}: React.ComponentProps<typeof InputGroupButton>) {
  const one = React.Children.count(props.children) <= 1
  return (
    <InputGroupButton
      type="button"
      variant="ghost"
      size={size ?? (one ? "icon-sm" : "xs")}
      className={cn(
        one && !size && "rounded-lg",
        !one && !size && "h-8 gap-1.5 rounded-lg px-2.5 text-[0.8125rem]",
        "text-muted-foreground hover:text-foreground [&_svg:not([class*='size-'])]:size-[1.125rem]",
        className,
      )}
      {...props}
    />
  )
}

export function PromptInputActionMenu(
  props: React.ComponentProps<typeof DropdownMenu>,
) {
  return <DropdownMenu {...props} />
}

export function PromptInputActionMenuTrigger({
  children,
  ...props
}: React.ComponentProps<typeof PromptInputButton>) {
  return (
    <DropdownMenuTrigger render={<PromptInputButton {...props} />}>
      {children ?? <PlusIcon />}
    </DropdownMenuTrigger>
  )
}

export function PromptInputActionMenuContent({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      side="top"
      align="start"
      className={cn("w-64", className)}
      {...props}
    />
  )
}

export function PromptInputActionMenuItem(
  props: React.ComponentProps<typeof DropdownMenuItem>,
) {
  return <DropdownMenuItem {...props} />
}

/**
 * The round send button. While the agent works with nothing typed, it is
 * the stop button.
 */
export function PromptInputSubmit({
  status = "ready",
  disabled,
  onStop,
  className,
  children,
}: {
  status?: ChatStatus
  disabled?: boolean
  onStop?: () => void
  className?: string
  children?: React.ReactNode
}) {
  const stop = status === "streaming" && onStop
  return (
    <InputGroupButton
      type={stop ? "button" : "submit"}
      variant="default"
      size="icon-sm"
      aria-label={stop ? "Stop" : "Send"}
      aria-disabled={!stop && disabled}
      // aria-disabled keeps the button in the tab order, so a key press
      // on it must not send the form.
      onClick={
        stop ? onStop : disabled ? (event) => event.preventDefault() : undefined
      }
      className={cn(
        "size-8 rounded-full aria-disabled:pointer-events-none aria-disabled:opacity-30",
        className,
      )}
    >
      {children ??
        (stop ? (
          <SquareIcon className="size-3 fill-current" />
        ) : status === "submitted" ? (
          <Spinner aria-label="Sending" className="size-4" />
        ) : status === "error" ? (
          <XIcon className="size-4" />
        ) : (
          <ArrowUpIcon className="size-4" />
        ))}
    </InputGroupButton>
  )
}

/** One file before send: a thumbnail or an icon, and its upload bar. */
export function PromptInputAttachment({
  name,
  url,
  progress,
  note,
  onRemove,
}: {
  name: string
  url: string | null
  /** From 0 to 1. 1 is uploaded. */
  progress: number
  note: React.ReactNode
  onRemove: () => void
}) {
  const uploading = progress < 1
  return (
    <div className="group/att relative flex h-14 max-w-60 items-center gap-2.5 rounded-xl border bg-background pr-8 pl-1.5">
      {url ? (
        <img src={url} alt="" className="size-11 rounded-lg object-cover" />
      ) : (
        <span className="flex size-11 items-center justify-center rounded-lg bg-muted">
          <FileIcon className="size-4 text-muted-foreground" />
        </span>
      )}
      <span className="flex min-w-0 flex-col gap-1 text-left">
        <span className="truncate text-xs font-medium text-foreground">
          {name}
        </span>
        {uploading ? (
          <span
            className="block h-1 w-20 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label={`Upload of ${name}`}
            aria-valuenow={Math.round(progress * 100)}
          >
            <span
              className="block h-full rounded-full bg-foreground/60 transition-[width] duration-300"
              style={{ width: `${progress * 100}%` }}
            />
          </span>
        ) : (
          <span className="truncate text-[0.6875rem] font-normal text-muted-foreground num">
            {note}
          </span>
        )}
      </span>
      <InputGroupButton
        size="icon-xs"
        aria-label={`Remove ${name}`}
        onClick={onRemove}
        className="absolute top-1 right-1 rounded-full text-muted-foreground"
      >
        <XIcon />
      </InputGroupButton>
    </div>
  )
}
