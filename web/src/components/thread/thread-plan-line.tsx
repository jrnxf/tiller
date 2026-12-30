// The agent's plan (thread screens spec 5.5, issue 08): the todo list of the
// agent, pinned above the composer as one folded line, "Agent's plan · 3 of
// 7" with the item that runs now. A click opens the list in place, each item
// with its state. The line hides when the thread has no plan, and when each
// item is done and the turn ended (`threadPlan` of `chat/client`). A plan
// that Codex or ACP wrote can hold a cancelled item, which shows struck out,
// and a note of the agent, which shows under the title.
import { threadPlan, type PlanItem } from "@jrnxf/tiller/chat/client"
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  CircleXIcon,
  ListTodoIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadViewLog } from "./thread-log-context"
import { useThreadView } from "./thread-view"
import { panelMotion } from "@/components/ai/panel-motion"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

const stateLabel: Record<PlanItem["status"], string> = {
  completed: "Done",
  in_progress: "Running",
  pending: "Waiting",
  cancelled: "Cancelled",
}

/**
 * The mark of the state of an item: a check, a turning ring, a ring. The
 * ring of the item in progress turns only while the turn runs.
 */
function ItemMark({
  status,
  running,
}: {
  status: PlanItem["status"]
  running: boolean
}) {
  if (status === "completed") {
    return (
      <CircleCheckIcon
        aria-hidden
        className="size-3.5 justify-self-center text-muted-foreground"
      />
    )
  }
  if (status === "cancelled") {
    return (
      <CircleXIcon
        aria-hidden
        className="size-3.5 justify-self-center text-muted-foreground/60"
      />
    )
  }
  if (status === "in_progress") {
    return (
      <span
        aria-hidden
        className={cn(
          "size-3 justify-self-center rounded-full border border-dashed",
          running
            ? "animate-spin-slow border-live motion-reduce:animate-none"
            : "border-muted-foreground/60",
        )}
      />
    )
  }
  return (
    <CircleIcon
      aria-hidden
      className="size-3.5 justify-self-center text-muted-foreground/60"
    />
  )
}

// The turns rebuild on each tick of the clock, so a row takes plain values
// and renders again only when its own item changes.
const PlanRow = React.memo(function PlanRow({
  subject,
  status,
  running,
}: PlanItem & { running: boolean }) {
  return (
    <li
      data-slot="thread-plan-item"
      data-status={status}
      className="grid min-h-7 grid-cols-[20px_minmax(0,1fr)] items-center gap-2 px-2 py-1 text-ui leading-5"
    >
      <ItemMark status={status} running={running} />
      <span
        className={cn(
          "min-w-0 wrap-break-word",
          status === "completed" && "text-muted-foreground line-through",
          status === "cancelled" &&
            "text-muted-foreground/70 line-through decoration-muted-foreground/60",
          status === "in_progress" && "font-medium text-foreground",
          status === "pending" && "text-foreground/80",
        )}
      >
        <span className="sr-only">{stateLabel[status]}: </span>
        {subject}
      </span>
    </li>
  )
})

/** The plan line slot of the thread view. */
export function ThreadPlanLine() {
  const { turns } = useThreadView()
  const entries = useThreadViewLog()?.entries
  const plan = React.useMemo(() => threadPlan(turns, entries), [turns, entries])
  const running = turns.at(-1)?.running ?? false
  if (plan === null) return null
  const total = plan.items.length
  return (
    <div
      data-slot="thread-plan"
      // The queue of the composer lies over the end of the transcript, and
      // sets --conversation-overlay to the room it takes there. The plan line
      // moves up by that room, so it sits above the queue, not under it.
      className="relative shrink-0 -translate-y-[var(--conversation-overlay,0px)] px-4 md:px-5"
    >
      <div className="mx-auto w-full max-w-(--chat-width) pb-2">
        <div className="rounded-lg border bg-card">
          <Collapsible className="flex flex-col">
            <CollapsibleTrigger
              data-slot="thread-plan-line"
              render={
                // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
                <button
                  type="button"
                  className="group/plan flex h-9 min-w-0 items-center gap-2 rounded-md px-3 text-left text-ui transition-colors outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
                />
              }
            >
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-120 ease-out group-data-[panel-open]/plan:rotate-90 motion-reduce:transition-none"
              />
              <ListTodoIcon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              {/* On a narrow column the label gives way, so the count
                  stays inside the line. */}
              <span className="min-w-0 truncate font-medium text-foreground">
                Agent's plan
              </span>
              <span
                aria-hidden
                className="size-[3px] shrink-0 rounded-full bg-muted-foreground/50"
              />
              <span className="shrink-0 text-muted-foreground num">
                {plan.done} of {total}
              </span>
              {plan.current !== null && (
                <>
                  <span
                    aria-hidden
                    className="size-[3px] shrink-0 rounded-full bg-muted-foreground/50"
                  />
                  <span
                    data-slot="thread-plan-current"
                    // The step gives way first: the label shrinks only
                    // when the step has no room left.
                    className="min-w-0 shrink-100 truncate text-foreground/80"
                  >
                    {plan.current.subject}
                  </span>
                </>
              )}
            </CollapsibleTrigger>
            <CollapsibleContent render={<div className={panelMotion} />}>
              {plan.note !== undefined && (
                <p
                  data-slot="thread-plan-note"
                  className="border-t px-3 pt-2 pb-0.5 text-ui leading-5 wrap-break-word text-muted-foreground"
                >
                  {plan.note}
                </p>
              )}
              <ol
                className={cn(
                  "flex max-h-[40vh] flex-col overflow-y-auto px-1 py-1.5",
                  plan.note === undefined && "border-t",
                )}
              >
                {plan.items.map((item, index) => (
                  // An item has no id of its own in a TodoWrite list.
                  <PlanRow
                    key={index}
                    subject={item.subject}
                    status={item.status}
                    running={running}
                  />
                ))}
              </ol>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </div>
    </div>
  )
}
