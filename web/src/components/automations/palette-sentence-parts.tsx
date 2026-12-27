// The parts of the sentence row that the palette draws before the chunk of
// the row is there (`palette-sentence.tsx`): its skeleton and its foot.
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { keyLabel } from "@/lib/keys"
import { cn } from "@/lib/utils"

/** The column of lines beside the tile. */
export const SENTENCE_LINES = "flex min-w-0 flex-1 flex-col text-ui leading-5"

export type SentenceFoot = {
  /** What Enter does, in words. */
  enter: string
  /** Enter opens the form, so ⌘Enter does nothing else. */
  opensForm: boolean
  /** The read runs, or its pause. */
  busy: boolean
  creating: boolean
  /** What a screen reader hears. */
  status: string
}

export const READING: SentenceFoot = {
  enter: "Create",
  opensForm: false,
  busy: true,
  creating: false,
  status: "Reading the sentence",
}

/** The row of a sentence with a task, a time and one line to check. */
export function SentenceSkeleton() {
  return (
    <>
      <Skeleton render={<span />} tone="row" className="size-7 shrink-0" />
      <span aria-hidden className={SENTENCE_LINES}>
        <Line className="w-1/3" />
        <Line className="w-3/5" />
        <Line className="w-2/3" />
        <Line className="h-4.5 w-1/2" />
        <Line className="h-4.5 w-3/4" />
      </span>
    </>
  )
}

function Line({ className }: { className: string }) {
  return (
    <span className={cn("flex h-5 items-center", className)}>
      <Skeleton render={<span />} tone="row" className="h-2.5 w-full" />
    </span>
  )
}

/** The keys of the row, or its two buttons where a thumb presses them. */
export function SentenceKeys({
  foot,
  onEnter,
  onCustomize,
}: {
  foot: SentenceFoot
  onEnter: () => void
  onCustomize: () => void
}) {
  const { enter, opensForm, busy, creating, status } = foot
  return (
    <div data-slot="palette-sentence-foot" className="shrink-0 border-t">
      <p role="status" className="sr-only">
        {status}
      </p>
      <div
        aria-hidden
        className="flex h-9 items-center justify-end gap-4 px-3.5 text-xs text-muted-foreground max-md:hidden pointer-coarse:hidden"
      >
        <span className="flex items-center gap-1.5">
          <Kbd size="sm">↵</Kbd>
          {enter}
        </span>
        {!opensForm && (
          <span className="flex items-center gap-1.5">
            <Kbd size="sm">{keyLabel({ key: "enter", mod: true })}</Kbd>
            Customize
          </span>
        )}
      </div>
      <div className="flex justify-end gap-2 p-2.5 md:pointer-fine:hidden">
        {!opensForm && (
          <Button
            size="touch"
            variant="outline"
            data-command="automation-fields"
            onClick={onCustomize}
          >
            Customize
          </Button>
        )}
        <Button
          size="touch"
          data-command={opensForm ? "automation-fields" : "create-automation"}
          disabled={busy || creating}
          focusableWhenDisabled
          onClick={onEnter}
        >
          {enter}
        </Button>
      </div>
    </div>
  )
}
