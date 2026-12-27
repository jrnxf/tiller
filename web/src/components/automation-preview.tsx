// The preview of a sentence (automations spec 5.13): what the runner read,
// before Enter creates it. The Automations page, the form and the palette
// show it under their field, with the state of `useSentenceDraft`.
//
// The first draw loads the words of the schedules (cronstrue), so a screen
// loads this file with its own chunk and not with the shell.
import { BellIcon, CalendarClockIcon, CornerDownLeftIcon } from "lucide-react"
import * as React from "react"

import { EVENT_ICONS } from "@/components/automations/trigger-icon"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

import type { AutomationDraftField } from "@jrnxf/tiller/chat/protocol"

import type { DraftNote, DraftPreview } from "@/api/automation-draft-view"
import type { SentenceField } from "@/api/use-sentence-draft"

/** 44px where a thumb presses it. */
const TOUCH = "max-md:h-11 pointer-coarse:h-11"

export function AutomationPreview({
  field,
  onChange,
  still = false,
  className,
}: {
  field: Pick<SentenceField, "state" | "preview" | "submit">
  /** Opens the form at a field. Null: at its top. */
  onChange: (field: AutomationDraftField | null) => void
  /** No motion, for the palette. */
  still?: boolean
  className?: string
}) {
  const { state, preview, submit } = field
  if (state.phase === "idle") return null
  const appear = cn(
    !still &&
      "animate-in duration-200 ease-out-strong fade-in-0 slide-in-from-bottom-1 motion-reduce:slide-in-from-bottom-0",
    className,
  )
  if (state.phase === "none") {
    return (
      <div key="none" className={appear}>
        <Card size="sm" role="status" data-panel="automation-preview">
          <CardContent>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p className="min-w-0 text-ui leading-5">{state.message}</p>
              <Button
                size="sm"
                data-command="automation-fields"
                className={cn("ml-auto", TOUCH)}
                onClick={() => onChange(null)}
              >
                Open the form
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }
  // The field that stops the create, for the primary button.
  const gap =
    preview === null || preview.refusal === null
      ? (preview?.gap ?? null)
      : "trigger"
  // One card for the skeleton and the result, so only its content fades.
  return (
    <div key="read" className={appear}>
      <Card
        size="sm"
        data-panel="automation-preview"
        aria-busy={state.phase === "reading"}
      >
        <p role="status" className="sr-only">
          {preview === null
            ? "Reading the sentence"
            : `Read: ${preview.name ?? "no name"}. ${preview.summary ?? "No time or event was read."}`}
        </p>
        {preview === null || state.phase !== "shown" ? (
          <PreviewSkeleton />
        ) : (
          <CardContent>
            <div
              className={cn(
                "flex flex-col gap-3",
                !still && "animate-in duration-150 fade-in-0",
              )}
            >
              <Summary preview={preview} />
              <Notes notes={preview.notes} onChange={onChange} />
              {(state.error ?? preview.refusal) !== null && (
                <p
                  role="alert"
                  className="text-ui leading-5 text-pretty text-destructive"
                >
                  {state.error ?? preview.refusal}
                </p>
              )}
              <div className="flex justify-end gap-2">
                {preview.create === null ? (
                  <Button
                    size="sm"
                    data-command="automation-fields"
                    className={TOUCH}
                    onClick={() => onChange(gap)}
                  >
                    {preview.refusal === null
                      ? "Fill in the fields"
                      : "Change the schedule"}
                  </Button>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      data-command="automation-fields"
                      className={TOUCH}
                      onClick={() => onChange(null)}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      data-command="create-automation"
                      className={TOUCH}
                      disabled={state.creating}
                      onClick={submit}
                    >
                      {preview.kind === "reminder"
                        ? "Create reminder"
                        : "Create automation"}
                      <CornerDownLeftIcon
                        aria-hidden
                        className="opacity-60 pointer-coarse:hidden"
                      />
                    </Button>
                  </>
                )}
              </div>
            </div>
          </CardContent>
        )}
      </Card>
    </div>
  )
}

function Summary({ preview }: { preview: DraftPreview }) {
  const { kind, trigger } = preview
  const Icon =
    kind === "reminder"
      ? BellIcon
      : trigger?.kind === "event"
        ? EVENT_ICONS[trigger.event]
        : CalendarClockIcon
  return (
    <div className="flex gap-2.5">
      <Icon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <p className="text-sm leading-5 font-medium text-pretty wrap-break-word">
            {preview.name ?? "No name yet"}
          </p>
          {preview.summary !== null && (
            <p className="text-ui leading-5 text-pretty wrap-break-word">
              {preview.summary}
            </p>
          )}
          {preview.prompt !== null && preview.prompt !== preview.name && (
            <Prompt key={preview.prompt} text={preview.prompt} />
          )}
        </div>
        {preview.next.length > 0 && (
          <ol
            aria-label={preview.next.length === 1 ? "Next time" : "Next times"}
            className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs leading-5 text-muted-foreground num"
          >
            {preview.next.map(({ at, text }, index) => (
              <li
                key={at}
                className={cn(index === 0 && "font-medium text-foreground")}
              >
                <time dateTime={new Date(at).toISOString()}>{text}</time>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

/**
 * What the agent does. Three lines of it, and a toggle when there are more:
 * the prompt of a suggestion can remove things, so the owner can read all of
 * it before Enter.
 */
function Prompt({ text }: { text: string }) {
  const id = React.useId()
  const ref = React.useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = React.useState(false)
  const [folds, setFolds] = React.useState(false)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (element === null || open) return
    const measure = () =>
      setFolds(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [open])
  return (
    <>
      <p
        ref={ref}
        id={id}
        className={cn(
          "text-ui leading-5 wrap-break-word text-muted-foreground",
          open ? "whitespace-pre-line" : "line-clamp-3 text-pretty",
        )}
      >
        {text}
      </p>
      {(folds || open) && (
        <Button
          size="xs"
          variant="link"
          data-command="show-prompt"
          aria-controls={id}
          aria-expanded={open}
          // The text starts at the edge of the prompt.
          className={cn("-ml-2 self-start", TOUCH)}
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show all"}
        </Button>
      )}
    </>
  )
}

function Notes({
  notes,
  onChange,
}: {
  notes: readonly DraftNote[]
  onChange: (field: AutomationDraftField | null) => void
}) {
  if (notes.length === 0) return null
  return (
    <ul className="flex flex-col border-t">
      {notes.map((note) => (
        <li
          key={note.key}
          data-note={note.kind}
          className="flex min-h-9 items-center justify-between gap-3 border-b py-1 max-md:min-h-11 max-md:py-0 pointer-coarse:min-h-11 pointer-coarse:py-0"
        >
          <span className="min-w-0 py-1 text-ui leading-5 text-pretty wrap-break-word text-muted-foreground">
            {note.text}
          </span>
          <Button
            size="xs"
            variant="link"
            data-command={`change-${note.field ?? "fields"}`}
            aria-label={`Change: ${note.text}`}
            // The text ends at the edge of the buttons below it.
            className={cn("-mr-2", TOUCH)}
            onClick={() => onChange(note.field)}
          >
            Change
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** The shape of a preview with one line to change, as most sentences give. */
function PreviewSkeleton() {
  return (
    <CardContent aria-hidden>
      <div className="flex flex-col gap-3">
        <div className="flex gap-2.5">
          <Skeleton className="mt-0.5 size-4 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-col gap-0.5">
              <SkeletonLine className="w-36" />
              <SkeletonLine className="w-4/5" />
              {/* The summary takes two lines on a phone. */}
              <SkeletonLine className="w-2/5 md:hidden" />
              <SkeletonLine className="w-3/5" />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-0.5">
              <SkeletonLine className="w-32" />
              <SkeletonLine className="w-32" />
              <SkeletonLine className="w-32" />
            </div>
          </div>
        </div>
        <div className="flex min-h-9.5 items-center justify-between gap-3 border-y py-1 max-md:min-h-12.5">
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-3 w-11" />
        </div>
        <div className="flex justify-end gap-2">
          <Skeleton className={cn("h-7 w-12", TOUCH)} />
          <Skeleton className={cn("h-7 w-36", TOUCH)} />
        </div>
      </div>
    </CardContent>
  )
}

/** One line of text of the preview: a bar in a 20px line. */
function SkeletonLine({ className }: { className: string }) {
  return (
    <div className={cn("flex h-5 items-center", className)}>
      <Skeleton className="h-3 w-full" />
    </div>
  )
}
