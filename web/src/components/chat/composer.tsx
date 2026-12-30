// The composer shell: one field for every message to the agent, with its
// files, its send button and its cancel button. The host owns what a message
// does. A missing function hides its control, and a control that the
// session cannot use now is off.
import { ArrowUpIcon, PaperclipIcon, PlusIcon, SquareIcon } from "lucide-react"
import * as React from "react"

import {
  PromptInput,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuItem,
  PromptInputActionMenuTrigger,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ai/prompt-input"
import { InputGroupButton } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

type TextareaProps = React.ComponentProps<typeof PromptInputTextarea>

/** The plain text field: the shell draws it, and the host owns its value. */
type PlainField = {
  value: string
  onChange: NonNullable<TextareaProps["onChange"]>
  /** The props of the field that the shell does not set. */
  textarea?: Omit<
    TextareaProps,
    "value" | "onChange" | "placeholder" | "aria-label" | "disabled"
  >
  field?: never
}

/**
 * A field of the host in place of the text field, as a rich editor. It gets
 * the submit of the shell for its Enter key, which sends only while Send is
 * on, and whether the field is off. It shows the placeholder and the label
 * itself, and it takes no pasted files from the shell.
 */
type HostField = {
  field(props: { submit(): void; disabled: boolean }): React.ReactNode
  value?: never
  onChange?: never
  textarea?: never
}

export type ComposerShellProps = (PlainField | HostField) & {
  /**
   * Sends the message. The shell calls it only when Send is on and no
   * `send.first` is set.
   */
  onSubmit(): void
  placeholder: string
  /** The name of the field, for a screen reader. */
  label: string
  /** The field has nothing to send. */
  empty: boolean
  send: {
    /** A send is on its way: the button shows a spinner. */
    pending: boolean
    /** False while the message cannot go yet, as while a file uploads. */
    ready: boolean
    /** The name of the button. Unset: "Send". */
    label?: string
    /**
     * What the message needs before it can go, as a folder. Send and Enter
     * then run this, also with an empty field, and `label` names it.
     */
    first?: () => void
  }
  /**
   * Cancels the turn. It takes the place of Send while the field is empty.
   * Unset: no cancel button.
   */
  cancel?: {
    run(): void
    /** False while the session has no turn to cancel. */
    can: boolean
    pending: boolean
    /** The name of the button. */
    label?: string
  }
  /**
   * Draws the Send button, which is the cancel button too, in a tooltip of
   * the host. It keeps the same parts around both, so the button keeps its
   * focus. Unset: the button has a title.
   */
  renderSend?: (button: React.ReactElement, cancels: boolean) => React.ReactNode
  /** Takes the files of a pick, a drop or a paste. Unset: no files. */
  files?: {
    add(files: File[]): void
    /** False while the session takes no files now. */
    can?: boolean
  }
  /**
   * A row above the files, as the note tray (notes spec 5.7). It wraps,
   * where the row of files scrolls sideways on a phone. Shows when set.
   */
  tray?: React.ReactNode
  /** The row above the field, as the files to send. Shows when set. */
  attachments?: React.ReactNode
  /** More items for the menu of the plus button. */
  menuItems?: React.ReactNode
  /**
   * The phone layout: the plus button opens the file picker with no menu, and
   * the foot is one row, where the names of the options give way.
   */
  phone?: boolean
  /** More buttons after the plus button. */
  tools?: React.ReactNode
  /**
   * Other ways to send, as "Queue": they show only with a message to send, and
   * stand before the options. On a phone under 390px they take a row of their
   * own over the foot, so an option keeps its place and its name when the
   * owner types, and no button that sends comes under a tap on it.
   */
  sends?: React.ReactNode
  /** The options before Send, as a model menu. */
  options?: React.ReactNode
  /** What shows over the field, as the queue and a menu. */
  above?: React.ReactNode
  /** Why the last action failed, under the field. */
  error?: React.ReactNode
  /** A line under the field, as a plan limit that is close. */
  note?: React.ReactNode
  /**
   * Why the session takes no message now. The field is off with it. An
   * empty string turns the field off with no line under it.
   */
  disabled?: string
  /** More classes for the form around the field, as a smaller radius. */
  className?: string
}

/**
 * AI Elements: Prompt Input. The field, the plus menu with the files, the
 * options and the send or cancel button.
 */
export function ComposerShell({
  value,
  onChange,
  onSubmit,
  placeholder,
  label,
  empty,
  send,
  cancel,
  renderSend,
  files,
  tray,
  attachments,
  menuItems,
  phone = false,
  tools,
  sends,
  options,
  above,
  error,
  note,
  disabled,
  textarea,
  field,
  className,
}: ComposerShellProps) {
  const fileInput = React.useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = React.useState(false)
  const takesFiles =
    files !== undefined && files.can !== false && disabled === undefined
  // A sent message clears the field, so the button stays Send until the
  // send is in. A second tap must not cancel the turn.
  const stop = cancel !== undefined && empty && !send.pending
  // An off field turns off Send only: a turn that runs can still stop.
  const idle = stop
    ? cancel.pending || !cancel.can
    : disabled !== undefined ||
      send.pending ||
      (send.first === undefined && (!send.ready || empty))
  const hasPlus = files !== undefined || Boolean(menuItems)
  const stopLabel = cancel?.label ?? "Cancel the run"
  const sendLabel = send.label ?? "Send"

  const sendButton = (
    <InputGroupButton
      type={stop ? "button" : "submit"}
      size="icon-round"
      variant="default"
      // Not `disabled`: Input Group fades as a whole around a
      // disabled control, and the field must stay clear to read.
      // aria-disabled keeps the button in the tab order, so a key
      // press on it must not send the form.
      aria-disabled={idle}
      onClick={
        stop
          ? idle
            ? undefined
            : () => cancel.run()
          : idle
            ? (event) => event.preventDefault()
            : undefined
      }
      aria-label={stop ? stopLabel : sendLabel}
      title={stop ? (renderSend ? undefined : stopLabel) : sendLabel}
      // A touch screen gives it a larger area, with no change to its look: 8px
      // on three sides. The left side ends where the option before it does,
      // 6px away, so a tap on the edge of that option never sends or stops.
      // The offsets count from inside the 1px border, so each is 1px more.
      className="relative ml-1 aria-disabled:pointer-events-none aria-disabled:opacity-30 pointer-coarse:after:absolute pointer-coarse:after:-inset-2.25 pointer-coarse:after:-left-1.75"
    >
      {stop ? (
        <SquareIcon className="size-3 fill-current" />
      ) : send.pending ? (
        <Spinner />
      ) : (
        <ArrowUpIcon />
      )}
    </InputGroupButton>
  )

  function submit() {
    if (stop || idle) return
    if (send.first !== undefined) send.first()
    else onSubmit()
  }

  return (
    <div data-slot="composer" className="relative flex flex-col gap-1.5">
      <div className="relative">
        {above}
        <PromptInput
          onSubmit={submit}
          data-dragging={dragging || undefined}
          className={cn(
            "data-dragging:*:data-[slot=input-group]:border-foreground/30 data-dragging:*:data-[slot=input-group]:bg-muted/40",
            // Input Group fades as a whole around a disabled field. An off
            // field fades alone here: Stop and the picks still work.
            disabled !== undefined &&
              "*:data-[slot=input-group]:opacity-100! [&_textarea]:opacity-50",
            className,
          )}
          onDragOver={(event) => {
            if (!takesFiles) return
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node)) {
              return
            }
            setDragging(false)
          }}
          onDrop={(event) => {
            if (!takesFiles || event.dataTransfer.files.length === 0) return
            event.preventDefault()
            setDragging(false)
            files.add(Array.from(event.dataTransfer.files))
          }}
        >
          {tray && <PromptInputHeader>{tray}</PromptInputHeader>}
          {attachments && (
            <PromptInputHeader
              // One row that scrolls on a phone, so three files do not take
              // a third of the screen.
              className={cn(
                "*:shrink-0 max-sm:no-scrollbar max-sm:scroll-fade-x max-sm:flex-nowrap max-sm:overflow-x-auto",
                // The gap of the row, under a tray.
                Boolean(tray) && "pt-2",
              )}
            >
              {attachments}
            </PromptInputHeader>
          )}
          {field !== undefined ? (
            field({ submit, disabled: disabled !== undefined })
          ) : (
            <PromptInputTextarea
              {...textarea}
              value={value}
              onChange={onChange}
              placeholder={placeholder}
              aria-label={label}
              disabled={disabled !== undefined}
              onPaste={(event) => {
                textarea?.onPaste?.(event)
                if (!takesFiles) return
                const pasted = Array.from(event.clipboardData.files)
                if (pasted.length === 0) return
                event.preventDefault()
                files.add(pasted)
              }}
            />
          )}
          {/* The foot keeps 32px with the 28px buttons alone, so a 32px menu
              that shows later (the model of a run) moves nothing. When the
              two groups do not fit in one row (a phone), the options and
              Send wrap to a second row and keep to the right. The plus
              button sits at the start of the first row of the tools, and a
              tool that wraps takes the full width below it. So the plus
              never sits alone on a row above its tools, and a label that
              never shrinks ("No repository") still fits on its own row. */}
          <PromptInputFooter
            className={cn(
              "flex-wrap",
              // The gap over the foot is the touch area of its buttons.
              phone && "gap-x-0.5 gap-y-2 min-[390px]:flex-nowrap",
            )}
          >
            <PromptInputTools
              className={cn("relative min-h-8", phone && "shrink-0")}
            >
              {files !== undefined && (
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  onChange={(event) => {
                    files.add(Array.from(event.target.files ?? []))
                    event.target.value = ""
                  }}
                />
              )}
              {hasPlus && (
                <span
                  className={cn(
                    "flex h-8 shrink-0 items-center",
                    Boolean(tools) && "absolute top-0 left-0",
                  )}
                >
                  {phone ? (
                    <PromptInputButton
                      aria-label="Add files"
                      size="icon-md"
                      disabled={!takesFiles}
                      data-slot="composer-plus"
                      // On a touch screen it takes taps in a 44px area, with
                      // no change to its look: 8px over and under it, up to
                      // the field, 2px on the right, up to the next button,
                      // and more on the left, which is free.
                      className="relative pointer-coarse:after:absolute pointer-coarse:after:-inset-y-2.25 pointer-coarse:after:-right-0.75 pointer-coarse:after:-left-3.75"
                      onClick={() => fileInput.current?.click()}
                    >
                      <PlusIcon />
                    </PromptInputButton>
                  ) : (
                    <PromptInputActionMenu>
                      <PromptInputActionMenuTrigger
                        aria-label="Add files and more"
                        size="icon-md"
                      />
                      <PromptInputActionMenuContent>
                        {files !== undefined && (
                          <PromptInputActionMenuItem
                            disabled={!takesFiles}
                            onClick={() => fileInput.current?.click()}
                          >
                            <PaperclipIcon />
                            Add files
                            <span className="ml-auto text-xs text-muted-foreground">
                              or drop, paste
                            </span>
                          </PromptInputActionMenuItem>
                        )}
                        {menuItems}
                      </PromptInputActionMenuContent>
                    </PromptInputActionMenu>
                  )}
                </span>
              )}
              {tools && (
                <div
                  className={cn(
                    "flex min-h-8 min-w-0 flex-wrap items-center gap-1",
                    // The first tool starts after the 28px plus and its gap.
                    // A row of tools that shows nothing still holds the plus.
                    hasPlus && "min-w-7 [&>:first-child]:ml-8",
                  )}
                >
                  {tools}
                </div>
              )}
            </PromptInputTools>
            {phone && sends && (
              <div className="flex shrink-0 items-center gap-0.5 max-[389px]:order-first max-[389px]:basis-full min-[390px]:ml-auto">
                {sends}
              </div>
            )}
            <PromptInputTools
              className={cn(
                "ml-auto min-h-8 flex-wrap justify-end-safe",
                phone && "min-w-0 flex-nowrap gap-0.5 max-[389px]:flex-1",
                phone && Boolean(sends) && "min-[390px]:ml-0",
              )}
            >
              {!phone && sends}
              {options}
              {renderSend?.(sendButton, stop) ?? sendButton}
            </PromptInputTools>
          </PromptInputFooter>
        </PromptInput>
      </div>
      {disabled !== undefined && disabled !== "" && (
        <p className="px-3 text-xs text-muted-foreground">{disabled}</p>
      )}
      {note}
      {error != null && error !== false && (
        <p
          role="alert"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 text-xs text-destructive"
        >
          {error}
        </p>
      )}
    </div>
  )
}
