// The sentence at the top of the automation form (automations spec 5.15).
import * as React from "react"

import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

/** The text cut at the words that tiller did not read. */
function cutAt(
  text: string,
  words: readonly string[],
): { text: string; unread: boolean }[] {
  let parts = [{ text, unread: false }]
  for (const said of words) {
    parts = parts.flatMap((part) => {
      const at = part.unread
        ? -1
        : part.text.toLowerCase().indexOf(said.toLowerCase())
      if (at === -1 || said === "") return [part]
      return [
        { text: part.text.slice(0, at), unread: false },
        { text: part.text.slice(at, at + said.length), unread: true },
        { text: part.text.slice(at + said.length), unread: false },
      ]
    })
  }
  return parts
}

const TEXT =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- 17px, the sentence of the phone mock, between two steps of the scale
  "col-start-1 row-start-1 min-h-16 w-full px-4 pt-3.5 pb-1.5 text-base/6.5 wrap-break-word whitespace-pre-wrap max-md:text-[17px]/6.5"

export function SentenceField({
  ref,
  text,
  unread,
  reading,
  message,
  edit,
  onText,
  onEnter,
}: {
  ref: React.Ref<HTMLTextAreaElement>
  text: string
  /** The words of the text that were not read. */
  unread: readonly string[]
  reading: boolean
  /** Why no draft came, or null. */
  message: string | null
  edit: boolean
  onText: (text: string) => void
  onEnter: () => void
}) {
  const id = React.useId()
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-ui leading-5 font-medium">
        {edit ? "Say what to change" : "Say what to do and when"}
      </label>
      <div className="rounded-xl border border-input bg-card shadow-sm transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <div className="grid">
          {/* The same text under the field, to draw a line under its words. */}
          <div aria-hidden className={cn(TEXT, "text-transparent")}>
            {cutAt(text, unread).map((part, index) => (
              <span
                // The parts keep their order.
                key={index}
                data-unread={part.unread || undefined}
                className={cn(
                  part.unread &&
                    "underline decoration-attn decoration-wavy decoration-1 underline-offset-4",
                )}
              >
                {part.text}
              </span>
            ))}
          </div>
          <textarea
            ref={ref}
            id={id}
            rows={1}
            value={text}
            data-slot="automation-sentence"
            aria-describedby={`${id}-foot`}
            placeholder={
              edit
                ? "For example: every weekday at 8, in one new thread"
                : "For example: every weekday at 9, write my standup"
            }
            className={cn(
              TEXT,
              "field-sizing-content resize-none bg-transparent outline-none placeholder:text-muted-foreground",
            )}
            onChange={(event) => onText(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.nativeEvent.isComposing
              ) {
                return
              }
              event.preventDefault()
              onEnter()
            }}
          />
        </div>
        <p
          id={`${id}-foot`}
          role={message === null ? undefined : "status"}
          className="flex items-center gap-1.5 px-4 pt-1 pb-3 text-xs/4 text-muted-foreground"
        >
          {reading && <Spinner aria-hidden className="size-3" />}
          {message ?? "tiller reads it when you stop typing."}
        </p>
      </div>
    </div>
  )
}
