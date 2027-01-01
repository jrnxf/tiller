// The larger surface of a diff (notes issue 05, the owner's option A): the
// expand control of a diff block opens a dialog with each diff of the turn,
// a rail of its files, and the notes of the draft. Notes work there as in
// the chat. On a phone the dialog takes the whole screen.
//
// The choice of the surface lives here alone, so a change to another
// surface (a side panel) changes this file and not the diff block.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import {
  notePlace,
  removeDraftNote,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"
import { stepDiff } from "@shared/thread/step-diff"
import { FileDiffIcon, Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react"
import * as React from "react"

import { DiffCard, DiffLayoutToggle, useStepFile } from "./diff-card"
import { NoteTray, useDraftNotes } from "./note-tray"
import { placeFile } from "./step-file"
import { appDrafts } from "@/api/thread-drafts"
import { useThreadActions } from "@/components/thread/thread-actions"
import { useThreadView } from "@/components/thread/thread-view"
import { Button } from "@/components/ui/button"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

import type { DiffView } from "@jrnxf/tiller/chat/client"

/** The expand control of a diff block, and the dialog that it opens. */
export function DiffSurface({ step }: { step: StreamStep }) {
  const [open, setOpen] = React.useState(false)
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Trigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Expand the diff"
            title="Expand the diff"
            // oxlint-disable-next-line shadcn/no-restyle -- muted as the wrap toggle and the copy button beside it
            className="text-muted-foreground hover:text-foreground"
          />
        }
      >
        <Maximize2Icon />
      </DialogPrimitive.Trigger>
      {/* The portal holds the dialog while it shows and while it closes,
          so the exit animation runs. */}
      <DialogPrimitive.Portal>
        <DiffDialog step={step} onClose={() => setOpen(false)} />
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

type TurnDiff = { key: string; step: StreamStep; view: DiffView; text: string }

/** The diffs of the turn of `step`, in order. The step alone when no turn holds it. */
function useTurnDiffs(step: StreamStep): readonly TurnDiff[] {
  const { turns } = useThreadView()
  return React.useMemo(() => {
    const same = (one: StreamStep) =>
      step.toolUseId === null
        ? one.step === step.step
        : one.toolUseId === step.toolUseId
    const turn = turns.find((one) => one.steps.some((each) => same(each.step)))
    const steps = turn?.steps.map((each) => each.step) ?? [step]
    return steps.flatMap((one) => {
      const diff = stepDiff(one)
      if (diff === null) return []
      return [
        { key: String(one.step), step: one, view: diff.view, text: diff.text },
      ]
    })
  }, [turns, step])
}

function Stats({
  added,
  removed,
}: {
  added: number | null
  removed: number | null
}) {
  return (
    <span className="inline-flex gap-1 font-mono meta-size num">
      {added !== null && added > 0 && (
        <span className="text-pass">+{added}</span>
      )}
      {removed !== null && removed > 0 && (
        <span className="text-destructive">−{removed}</span>
      )}
    </span>
  )
}

function DiffDialog({
  step,
  onClose,
}: {
  step: StreamStep
  onClose: () => void
}) {
  const phone = useIsPhone()
  const actions = useThreadActions()
  const { log, turns } = useThreadView()
  const diffs = useTurnDiffs(step)
  const [current, setCurrent] = React.useState(String(step.step))
  const main = React.useRef<HTMLDivElement>(null)
  const blocks = React.useRef(new Map<string, HTMLElement>())
  const threadId = actions?.threadId ?? ""
  const notes = useDraftNotes(threadId)
  const total = diffs.reduce(
    (sum, diff) => ({
      added: sum.added + (diff.view.added ?? 0),
      removed: sum.removed + (diff.view.removed ?? 0),
    }),
    { added: 0, removed: 0 },
  )

  function scrollTo(key: string) {
    const block = blocks.current.get(key)
    const view = main.current
    if (block !== undefined && view !== null) {
      view.scrollTop = block.offsetTop - 12
    }
  }

  function show(key: string) {
    setCurrent(key)
    scrollTo(key)
  }

  // The dialog opens at the diff of the block that opened it. The blocks
  // attach before the view that holds them, so the view finds the block.
  const opened = React.useRef(false)
  const mainRef = (element: HTMLDivElement | null) => {
    main.current = element
    if (element === null || opened.current) return
    opened.current = true
    scrollTo(String(step.step))
  }

  function afterAdd(send: boolean) {
    if (!send) return
    // The message goes from the composer, so the dialog closes first.
    onClose()
    actions?.field.current?.closest("form")?.requestSubmit()
  }

  const count =
    notes.length === 0
      ? "No notes yet. A note goes to the next message."
      : notes.length === 1
        ? "1 note for the next message"
        : `${notes.length} notes for the next message`

  return (
    <>
      <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/38 duration-100 dark:bg-black/62 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
      <DialogPrimitive.Popup
        data-slot="diff-dialog"
        className={cn(
          "fixed z-50 flex flex-col overflow-hidden bg-background text-foreground outline-none data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          phone
            ? "inset-0"
            : "inset-x-5 top-5 max-h-[calc(100dvh-2.5rem)] rounded-xl shadow-float ring-1 ring-fg10",
        )}
      >
        <div
          className={cn(
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- the head of the dialog of the design sets this size, as the fold of a turn
            "flex shrink-0 items-center gap-2 border-b pr-2 pl-4 text-[12.5px]",
            phone ? "h-12" : "h-11",
          )}
        >
          <FileDiffIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <DialogPrimitive.Title className="font-medium">
            Changes
          </DialogPrimitive.Title>
          <span className="min-w-0 truncate font-mono meta-size text-foreground/80">
            {diffs.length === 1 ? "1 file" : `${diffs.length} files`}
          </span>
          <Stats added={total.added} removed={total.removed} />
          <div className="ml-auto flex items-center gap-1">
            {!phone && <DiffLayoutToggle />}
            <DialogPrimitive.Close
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Back to the chat"
                  title="Back to the chat (Esc)"
                />
              }
            >
              {phone ? <XIcon /> : <Minimize2Icon />}
            </DialogPrimitive.Close>
          </div>
        </div>
        <div className={cn("flex min-h-0", phone ? "flex-1" : "shrink")}>
          {!phone && (
            <nav
              aria-label="Files of this turn"
              className="flex w-55 shrink-0 flex-col gap-0.5 border-r bg-sidebar px-2 py-2.5"
            >
              <div className="px-2 pt-0.5 pb-1.5 meta-size font-medium text-muted-foreground">
                Files of this turn
              </div>
              {diffs.map((diff) => (
                <button
                  key={diff.key}
                  type="button"
                  aria-current={current === diff.key}
                  onClick={() => show(diff.key)}
                  className="flex h-7 items-center gap-2 rounded-md px-2 text-left text-xs text-soft-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-sidebar-accent aria-[current=true]:text-foreground"
                >
                  <span className="min-w-0 flex-1 truncate font-mono meta-size">
                    {placeFile(log.entries, diff.view.path)}
                  </span>
                  <Stats added={diff.view.added} removed={diff.view.removed} />
                </button>
              ))}
            </nav>
          )}
          <div
            ref={mainRef}
            className="relative flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-3"
          >
            {diffs.map((diff) => (
              <div
                key={diff.key}
                ref={(element) => {
                  if (element === null) blocks.current.delete(diff.key)
                  else blocks.current.set(diff.key, element)
                }}
              >
                <DialogDiff diff={diff} afterAdd={afterAdd} />
              </div>
            ))}
          </div>
        </div>
        <div
          className={cn(
            "flex min-h-12 shrink-0 items-center gap-2.5 border-t py-2 pr-3 pl-4 text-xs text-muted-foreground",
            phone && "flex-wrap pb-3",
          )}
        >
          <NoteTray
            notes={notes}
            placeOf={(note) => notePlace(note, { entries: log.entries, turns })}
            onRemove={(note) => removeDraftNote(appDrafts, threadId, note.id)}
            className={cn(
              "max-h-13.5 min-w-0",
              phone ? "basis-full" : "flex-1 basis-auto",
            )}
          />
          <span
            // On a phone the tray takes a line of its own, so Done goes to
            // the end of the line of the count.
            className={cn(
              "whitespace-nowrap",
              (notes.length === 0 || phone) && "flex-1",
            )}
          >
            {count}
          </span>
          <DialogPrimitive.Close
            render={<Button size={phone ? "touch" : "sm"} />}
          >
            Done
          </DialogPrimitive.Close>
        </div>
      </DialogPrimitive.Popup>
    </>
  )
}

/** One diff of the dialog: the whole diff, with no cap on its height. */
function DialogDiff({
  diff,
  afterAdd,
}: {
  diff: TurnDiff
  afterAdd: (send: boolean) => void
}) {
  const { file, place } = useStepFile(diff.step, diff.view.path)
  return (
    <DiffCard
      view={diff.view}
      text={diff.text}
      file={file}
      place={place}
      toggle={false}
      capped={false}
      afterAdd={afterAdd}
    />
  )
}
