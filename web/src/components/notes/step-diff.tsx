// The diff of an Edit or a Write step of a thread, under its row (notes
// issue 05, the owner's option A). A press on the row opens the diff below
// it, sized to its content. The expand control of the diff opens the diffs
// of the turn in a dialog (`diff-surface`).
import * as React from "react"

import { DiffCard, useStepFile } from "./diff-card"
import { DiffSurface } from "./diff-surface"
import { type StepDiffData } from "./step-file"
import { DiffCounts } from "@/components/chat/diff-block"

import type { StreamStep } from "@jrnxf/tiller/chat/client"

/** What the row of the step needs to open and close its diff. */
export type StepToggle = {
  open: boolean
  onToggle: () => void
  /** The id of the region that holds the diff. */
  controls: string
  /** "+1 −1", before the time of the row. */
  counts: React.ReactNode
}

/** The row of a step that wrote a file, and its diff when it is open. */
export function StepDiff({
  step,
  diff,
  row,
}: {
  step: StreamStep
  diff: StepDiffData
  row: (toggle: StepToggle) => React.ReactElement
}) {
  const [open, setOpen] = React.useState(false)
  const id = React.useId()
  return (
    <>
      {row({
        open,
        onToggle: () => setOpen((was) => !was),
        controls: id,
        counts: <DiffCounts view={diff.view} />,
      })}
      {open && (
        <div id={id} data-slot="step-diff" className="pt-1 pb-2 pl-7">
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
