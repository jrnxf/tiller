// What makes the review read its diffs again (review screen spec 3.5): a new
// list, the end of a tool step or of a turn, and the focus of the window. No
// timer runs. `staleFiles` says which files each event can have changed.
import * as React from "react"

import type { ChangedFile, RunView } from "@jrnxf/tiller/chat/client"

import type { ReviewEvent } from "@/api/review"

export type Turns = ReadonlyMap<string, RunView>

/** What ended between two looks at the turns, oldest first. */
function endsOf(before: Turns, after: Turns): ReviewEvent[] {
  const events: ReviewEvent[] = []
  const last = [...after.keys()].at(-1)
  for (const [id, run] of after) {
    const old = before.get(id)
    // A page of older turns changes no file now. Only the last turn can be
    // new.
    if (old === run || (old === undefined && id !== last)) continue
    for (const [at, step] of run.steps.entries()) {
      if (step.status === "running" || old?.steps[at] === step) continue
      const was = old?.steps.find((one) => one.step === step.step)
      if (was === undefined || was.status === "running")
        events.push({ kind: "step", step })
    }
    if (run.result !== null && (old?.result ?? null) === null)
      events.push({ kind: "turn_end" })
  }
  return events
}

export function useLiveReads({
  scope,
  files,
  turns,
  changed,
}: {
  /** The thread and the view: another one starts again. */
  scope: string
  files: readonly ChangedFile[]
  /** The turns of the thread. Undefined before the thread is here. */
  turns: Turns | undefined
  changed: (event: ReviewEvent) => void
}): void {
  const list = React.useRef({ scope, files })
  React.useEffect(() => {
    const before = list.current
    list.current = { scope, files }
    if (before.scope === scope && before.files !== files)
      changed({ kind: "list", before: before.files, after: files })
  }, [scope, files, changed])

  const seen = React.useRef(turns)
  React.useEffect(() => {
    const before = seen.current
    seen.current = turns
    if (before === undefined || turns === undefined || before === turns) return
    for (const event of endsOf(before, turns)) changed(event)
  }, [turns, changed])

  React.useEffect(() => {
    // A phone gives no `focus` when its browser comes back to the front, and
    // a desktop gives both events for one return.
    let wait: ReturnType<typeof setTimeout> | undefined
    const back = () => {
      if (document.visibilityState === "hidden") return
      clearTimeout(wait)
      wait = setTimeout(() => changed({ kind: "focus" }), 50)
    }
    window.addEventListener("focus", back)
    document.addEventListener("visibilitychange", back)
    return () => {
      clearTimeout(wait)
      window.removeEventListener("focus", back)
      document.removeEventListener("visibilitychange", back)
    }
  }, [changed])
}
