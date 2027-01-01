// The diff of an Edit or a Write step of a thread, under its row (notes
// issue 05, the owner's option A). A press on the row opens the diff below
// it, sized to its content. The expand control of the diff opens the diffs
// of the turn in a dialog (`diff-surface`).
import { type StepDiffData } from "@shared/thread/step-diff"
import * as React from "react"

import { DiffCard, useStepFile } from "./diff-card"
import { DiffSurface } from "./diff-surface"
import { DiffCounts } from "@/components/chat/diff-block"
import { QuietLabelRow, quietButton } from "@/components/thread/quiet-row"

import type { StreamStep } from "@jrnxf/tiller/chat/client"
import type { LucideIcon } from "lucide-react"

/** The row of a step that wrote a file, and its diff when it is open. */
export function StepDiff({
  step,
  diff,
  row: { slot, icon, at },
  words,
}: {
  step: StreamStep
  diff: StepDiffData
  row: { slot: string; icon: LucideIcon; at: number | null }
  /** What the row says: "Edit sort.ts". */
  words: string
}) {
  const [open, setOpen] = React.useState(false)
  const id = React.useId()
  return (
    <>
      <button
        type="button"
        data-slot={slot}
        className={quietButton}
        aria-expanded={open}
        // The region of the diff exists only while it is open.
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        <QuietLabelRow
          icon={icon}
          at={at}
          end={
            <span className="meta-size num">
              <DiffCounts view={diff.view} />
            </span>
          }
        >
          {words}
        </QuietLabelRow>
      </button>
      {open && (
        <div id={id} data-slot="step-diff" className="pt-1 pb-1.5">
          <OpenDiff step={step} diff={diff} />
        </div>
      )}
    </>
  )
}

function OpenDiff({ step, diff }: { step: StreamStep; diff: StepDiffData }) {
  const { file, place } = useStepFile(step, diff.view.path)
  return (
    <DiffCard
      view={diff.view}
      text={diff.text}
      file={file}
      place={place}
      expand={<DiffSurface step={step} />}
    />
  )
}
