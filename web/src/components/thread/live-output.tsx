// The live row of a thread turn: "Run `bun test` 18s". The row of a command
// with live output opens its last lines in a terminal. An open row stays
// where it is when the command ends, now with the final output, until the
// owner closes it or the turn ends. The fold of the turn holds the output
// then: under the final reply it would stand out of the order of time. A
// command with no live output has a plain row, as one of Claude Code in its
// first 3s: it never opens an empty block.
import {
  formatLiveDuration,
  type LiveRow,
  type ThreadStep,
} from "@jrnxf/tiller/chat/client"
import { ChevronDownIcon } from "lucide-react"
import * as React from "react"

import { ThreadCallDetail } from "./whole-text"
import { Shimmer } from "@/components/ai/shimmer"
import { cn } from "@/lib/utils"

// The last column is for the chevron. It is there without one too, so the
// clock stays in place when the first output comes.
const row =
  "grid h-[22px] w-full grid-cols-[minmax(0,1fr)_auto_0.75rem] items-center gap-2 text-ui text-muted-foreground"

/** What a row that opens needs. */
type Opens = {
  open: boolean
  onToggle: () => void
  /** True once, for the row that stands in for the one just clicked. */
  takeFocus: () => boolean
}

/**
 * The row of the step that runs now: the verb shimmers, as the Thinking
 * label of the run page. It has the height of a line of text, so the first
 * line of a reply takes its place and nothing under it moves.
 */
export function LiveStepRow({
  verb,
  argument,
  ms,
  quiet,
  clock = !quiet,
  opens,
  tone,
}: {
  verb: string
  argument: string
  ms: number
  /** The step ended: no shimmer. */
  quiet: boolean
  /** The time shows. Unset for a step that runs. */
  clock?: boolean
  /** Unset for a row with nothing to open. */
  opens?: Opens
  /** The color of the words. Unset for the color of the row. */
  tone?: string
}) {
  const button = React.useRef<HTMLButtonElement>(null)
  const takeFocus = opens?.takeFocus
  React.useLayoutEffect(() => {
    if (takeFocus?.()) button.current?.focus({ preventScroll: true })
  }, [takeFocus])
  const content = (
    <>
      <span className={cn("min-w-0 truncate text-left", tone)}>
        {quiet ? (
          verb
        ) : (
          <Shimmer duration={1.5} strong className="text-muted-foreground">
            {verb}
          </Shimmer>
        )}
        {/* A space, so the name of the row reads "Edit sort.ts". */}
        {argument !== "" && ` ${argument}`}
      </span>
      <span className="meta-size whitespace-nowrap num">
        {clock ? formatLiveDuration(ms) : null}
      </span>
    </>
  )
  if (opens === undefined) {
    return (
      <div data-slot="thread-step" data-live className={row}>
        {content}
      </div>
    )
  }
  return (
    <button
      ref={button}
      type="button"
      data-slot="thread-step"
      data-live
      aria-expanded={opens.open}
      onClick={opens.onToggle}
      className={cn(
        row,
        "group/live cursor-pointer rounded-sm transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset aria-expanded:text-foreground motion-reduce:transition-none",
      )}
    >
      {content}
      <ChevronDownIcon
        aria-hidden
        className="size-3 opacity-70 transition-transform group-aria-expanded/live:rotate-180 motion-reduce:transition-none"
      />
    </button>
  )
}

/**
 * Set in the commit where the end of a turn closes its open output. The view
 * reads it to keep the reply above in place, and unsets it.
 */
export const OutputClosedContext =
  React.createContext<React.RefObject<boolean> | null>(null)

/** True for a command that runs and has output to show. */
function hasOutput({ step }: ThreadStep): boolean {
  return (
    step.toolName === "Bash" &&
    step.status === "running" &&
    (step.liveOutput ?? "") !== ""
  )
}

/**
 * The rows that the owner opened, and what the live row of `shown` needs to
 * open. The live row is not drawn while its step is open: the open row
 * stands in its place.
 */
export function useOpenOutput(
  steps: readonly ThreadStep[],
  shown: LiveRow | null,
  /** The turn ended, and its last label left: no output is open. */
  over: boolean,
) {
  const [open, setOpen] = React.useState<readonly number[]>([])
  // Set by a click only: a row that mounts later must not take the focus
  // from the composer.
  const clicked = React.useRef(false)
  const takeFocus = React.useCallback(() => {
    const was = clicked.current
    clicked.current = false
    return was
  }, [])
  // The row keeps its chevron while its label holds after the command ends.
  const [able, setAble] = React.useState<number | null>(null)
  const step = steps.find((one) => one.step.step === shown?.step)
  if (step !== undefined && able !== step.step.step && hasOutput(step)) {
    setAble(step.step.step)
  }
  const close = (id: number) => {
    // The live row comes back only for the step that it shows.
    clicked.current = id === shown?.step
    setOpen((all) => all.filter((one) => one !== id))
  }
  const drawn = !over && open.length > 0
  const wasDrawn = React.useRef(false)
  const closedRef = React.use(OutputClosedContext)
  React.useLayoutEffect(() => {
    if (over && wasDrawn.current && closedRef !== null) closedRef.current = true
    wasDrawn.current = drawn
  }, [over, drawn, closedRef])
  const id = shown?.step ?? null
  const opens: Opens | undefined =
    id === null || able !== id
      ? undefined
      : {
          open: false,
          onToggle: () => {
            clicked.current = true
            setOpen((all) => [...all, id])
          },
          takeFocus,
        }
  return {
    opens,
    inOpenRow: id !== null && open.includes(id),
    rows: (over ? [] : open).flatMap((one) => {
      const found = steps.find((s) => s.step.step === one)
      return found === undefined
        ? []
        : [
            <OpenOutput
              key={one}
              step={found}
              onClose={() => close(one)}
              takeFocus={takeFocus}
            />,
          ]
    }),
  }
}

/** An open command: its row, and its terminal under it. */
function OpenOutput({
  step,
  onClose,
  takeFocus,
}: {
  step: ThreadStep
  onClose: () => void
  takeFocus: () => boolean
}) {
  return (
    <div data-slot="thread-live-output" className="flex flex-col gap-1">
      <LiveStepRow
        verb={step.verb}
        argument={step.argument}
        ms={step.ms}
        quiet={step.step.status !== "running"}
        clock
        opens={{ open: true, onToggle: onClose, takeFocus }}
      />
      <ThreadCallDetail step={step.step} />
    </div>
  )
}
