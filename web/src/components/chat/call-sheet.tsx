import {
  callArgument,
  toolResultLine,
  type CallGroup,
  type StreamStep,
  type Turn,
} from "@jrnxf/tiller/chat/client"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { CallDetail, callDiff, callDuration, inTerminal } from "./call-detail"
import { CopyAction } from "./copy-action"
import { inputText, showsError } from "./steps"
import { Button } from "@/components/ui/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { cn } from "@/lib/utils"

/** One call of the run, in the order of the run. */
export type SheetCall = {
  step: StreamStep
  turn: number
  durationMs: number | null
}

/**
 * True when a phone opens the calls of the group in the sheet. A call that
 * stays apart holds a card or runs now, and an Agent call opens in place to
 * the steps of its subagent.
 */
export function opensInSheet(group: CallGroup): boolean {
  return !group.apart && group.toolName !== "Agent"
}

/** The calls that a phone opens in the sheet, one by one. */
export function sheetCalls(turns: readonly Turn[]): SheetCall[] {
  const calls: SheetCall[] = []
  for (const turn of turns) {
    for (const group of turn.calls) {
      if (!opensInSheet(group)) continue
      for (const one of group.each.length > 0 ? group.each : [group]) {
        const [step] = one.steps
        if (step !== undefined) {
          calls.push({ step, turn: turn.index, durationMs: one.durationMs })
        }
      }
    }
  }
  return calls
}

const OpenCallContext = React.createContext<(step: number) => void>(() => {})

/** Opens the sheet at the call of a step. */
export function useOpenCall(): (step: number) => void {
  return React.useContext(OpenCallContext)
}

type Pane = "output" | "input"

/** A call whose output shows as a terminal or a diff, also in the sheet. */
function hasBlock(step: StreamStep): boolean {
  if (step.format === "terminal") return inTerminal(step)
  return callDiff(step)?.text != null
}

/** What one call got, or what it sent, as text to read and copy. */
function paneText(step: StreamStep, pane: Pane): string {
  if (pane === "input") return inputText(step) ?? ""
  return step.output ?? step.liveOutput ?? ""
}

/**
 * The calls of the run in a bottom sheet, for a phone. It opens at the call
 * that the owner tapped, and steps through every call of the run.
 */
export function CallSheetProvider({
  turns,
  children,
}: {
  turns: readonly Turn[]
  children: React.ReactNode
}) {
  const calls = React.useMemo(() => sheetCalls(turns), [turns])
  const [at, setAt] = React.useState<number | null>(null)
  const [pane, setPane] = React.useState<Pane>("output")
  const index = at === null ? -1 : calls.findIndex((c) => c.step.step === at)
  const call = calls[index]
  const prev = calls[index - 1]
  const next = calls[index + 1]
  const open = React.useCallback((step: number) => {
    setPane("output")
    setAt(step)
  }, [])
  const text = call ? paneText(call.step, pane) : ""
  return (
    <OpenCallContext.Provider value={open}>
      {children}
      <Sheet
        open={call !== undefined}
        onOpenChange={(o) => {
          if (!o) setAt(null)
        }}
      >
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] gap-3 rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          {call && (
            <>
              <SheetHeader className="gap-0.5 px-4 pt-4 pb-0">
                <SheetTitle className="pr-8 font-mono text-sm">
                  {call.step.toolName}
                  <span className="block truncate font-normal text-muted-foreground">
                    {callArgument(call.step)}
                  </span>
                </SheetTitle>
                <SheetDescription className="text-xs num">
                  Turn {call.turn}
                  {call.durationMs !== null &&
                    ` · ${callDuration(call.durationMs)}`}
                </SheetDescription>
              </SheetHeader>
              <div className="px-4">
                <SegmentedControl size="sm" aria-label="Show">
                  {(["output", "input"] as const).map((p) => (
                    <SegmentedControlItem
                      key={p}
                      aria-pressed={pane === p}
                      data-pressed={pane === p ? "" : undefined}
                      onClick={() => setPane(p)}
                    >
                      {p === "output" ? "Output" : "Input"}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              {pane === "output" && hasBlock(call.step) ? (
                <div data-pane={pane} className="mx-4 min-h-24 overflow-auto">
                  <CallDetail step={call.step} />
                </div>
              ) : (
                <pre
                  data-pane={pane}
                  className={cn(
                    "mx-4 min-h-24 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5 wrap-break-word whitespace-pre-wrap",
                    pane === "output" &&
                      showsError(call.step) &&
                      "text-destructive",
                  )}
                >
                  {text || (
                    <span className="text-muted-foreground">
                      {pane === "output"
                        ? toolResultLine(call.step.output) || "No output yet."
                        : "No input."}
                    </span>
                  )}
                </pre>
              )}
              <SheetFooter className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 pt-0">
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-start font-mono text-xs"
                  disabled={prev === undefined}
                  onClick={() => prev && open(prev.step.step)}
                >
                  <ChevronLeftIcon />
                  <span className="truncate">{prev?.step.toolName}</span>
                </Button>
                <CopyAction
                  text={text}
                  label={pane === "output" ? "Copy output" : "Copy input"}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-end font-mono text-xs"
                  disabled={next === undefined}
                  onClick={() => next && open(next.step.step)}
                >
                  <span className="truncate">{next?.step.toolName}</span>
                  <ChevronRightIcon />
                </Button>
              </SheetFooter>
            </>
          )}
        </SheetContent>
      </Sheet>
    </OpenCallContext.Provider>
  )
}
