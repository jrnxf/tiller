// The state of the runner of this Mac (desktop shell spec 5.5): the line or
// the banner over the thread list, and the notice of a thread that cannot
// load while the runner is down. Both read `runnerViewOf` of the shared
// core, so they never disagree. A page from the door of a runner shows them
// too. A browser on a hub shows none of them (spec 5.4): it has no runner of
// its own.
import {
  mutesRunnerRows,
  nextRunnerChange,
  RUNNER_OK,
  runnerViewOf,
  type ListThread,
  type RunnerView,
} from "@jrnxf/tiller/chat/client"
import { Link } from "@tanstack/react-router"
import * as React from "react"

import { useReadPlanLimitsWhenRunnerReturns } from "@/api/limits"
import { HOME, useOtherMachines } from "@/api/other-machines"
import { useOwnMachine } from "@/api/own-machine"
import { useMachineKey } from "@/app/machine"
import { useThreadListSnapshot } from "@/app/thread-list"
import { Button } from "@/components/ui/button"
import { atDoor, shell } from "@/lib/shell"

/** The page reads a runner that can go away. */
const readsRunner = shell !== undefined || atDoor

/** The view of a machine that does not answer a page from its door. */
const AWAY: RunnerView = { state: "restarting", reconnecting: true }

/** The machine of this page is away: more than a short break. */
export function isAway(view: RunnerView): boolean {
  return atDoor && view.state === "restarting" && view.reconnecting
}

/**
 * The view of the runner of a machine, or `ok` in a browser on a hub: the
 * machine of this part of the page, or the one that the caller names.
 */
export function useRunnerView(machine?: string): RunnerView {
  const here = useMachineKey()
  return useRunnerViews().get(machine ?? here) ?? RUNNER_OK
}

/**
 * The view of each runner that the page follows, by the key of its source. It
 * draws again when "Reconnecting…" is due, with no new event.
 */
export function useRunnerViews(): ReadonlyMap<string, RunnerView> {
  const snapshot = useThreadListSnapshot()
  // The time of the last timer, or of the snapshot when it is newer.
  const [tick, setNow] = React.useState(() => Date.now())
  const now = Math.max(tick, snapshot.now)
  const due = readsRunner ? nextRunnerChange(snapshot, now) : null
  React.useEffect(() => {
    if (due === null) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, due - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [due])
  if (!readsRunner) return new Map()
  return new Map(
    snapshot.sources.flatMap((source) => {
      if (source.config.kind !== "runner") return []
      const view = runnerViewOf(source, now)
      // A device at the door cannot see a runner start. A runner that never
      // answered it is away, as one that answered before.
      const shown = atDoor && view.state === "starting" ? AWAY : view
      return [[source.config.key, shown] as const]
    }),
  )
}

/** The words of a view: a line (no button) or a banner (one button). */
type Words =
  | { kind: "line"; text: string }
  | { kind: "banner"; text: string; button: string | null }

/** `machine`: the name of the machine, for a page from its door. */
function wordsOf(view: RunnerView, machine: string): Words | null {
  // The machine can be off for hours, so the words say what the owner sees.
  if (isAway(view)) return { kind: "line", text: `${machine} does not answer.` }
  switch (view.state) {
    case "ok":
      return null
    case "starting":
      return { kind: "line", text: "Starting the runner…" }
    case "restarting":
      return view.reconnecting ? { kind: "line", text: "Reconnecting…" } : null
    case "stopping":
      return { kind: "line", text: "Stopping the runner…" }
    case "updating":
      return { kind: "line", text: "Updating the runner…" }
    case "not-running":
      return {
        kind: "banner",
        text: "The runner is not running.",
        button: "Start the runner",
      }
    case "removed":
      return {
        kind: "banner",
        text: "The runner is removed from this Mac.",
        button: "Install the runner",
      }
    case "version":
      return {
        kind: "banner",
        text:
          view.update === "app"
            ? "Update the app to read this runner."
            : "Update the runner.",
        button: null,
      }
  }
}

function startRunner() {
  void shell?.startRunner()
}

/**
 * The line or the banner of each runner, over the thread list. A machine has
 * its own line, so one that is off says nothing about the others.
 */
export function RunnerBanner() {
  const others = useOtherMachines()
  return (
    <>
      <MachineBanner machine={HOME} />
      {others.map(({ key, name, signedOut, replaced }) =>
        signedOut || replaced ? (
          <LostMachine key={key} name={name} replaced={replaced} />
        ) : (
          <MachineBanner key={key} machine={key} />
        ),
      )}
    </>
  )
}

/** A machine that gives this device nothing, until the owner acts. */
function LostMachine({ name, replaced }: { name: string; replaced: boolean }) {
  return (
    <p
      data-slot="machine-lost"
      data-state={replaced ? "replaced" : "signed-out"}
      role="status"
      className="mt-2 shrink-0 px-4 text-xs text-muted-foreground"
    >
      {replaced
        ? `Another machine answers at the address of ${name}.`
        : `${name} does not know this device.`}{" "}
      <Link
        to="."
        search={(search) => ({ ...search, settings: "machines" })}
        className="font-medium whitespace-nowrap text-foreground underline-offset-2 hover:underline"
      >
        Open Machines
      </Link>
    </p>
  )
}

function MachineBanner({ machine: key }: { machine: string }) {
  const view = useRunnerView(key)
  const machine = useOwnMachine(key)
  const words = wordsOf(view, machine.label)
  if (words === null) return null
  if (words.kind === "line") {
    return (
      <p
        data-slot="runner-line"
        data-state={view.state}
        role="status"
        className="mt-2 flex h-5 shrink-0 items-center gap-1.5 px-4 text-xs text-muted-foreground"
      >
        <span
          aria-hidden
          className="size-2.5 shrink-0 animate-spin-slow status-ring motion-reduce:animate-none"
        />
        <span className="min-w-0 truncate">{words.text}</span>
      </p>
    )
  }
  return (
    <div
      data-slot="runner-banner"
      data-state={view.state}
      role="status"
      className="mx-2 mt-2 flex shrink-0 flex-col items-start gap-2 rounded-md border bg-background p-2.5 text-xs"
    >
      <p className="text-foreground">{words.text}</p>
      {words.button !== null && (
        <Button variant="outline" size="xs" onClick={startRunner}>
          {words.button}
        </Button>
      )}
    </div>
  )
}

/**
 * Whether a thread that has nothing to show yet shows the state of the
 * runner, in place of a skeleton that never ends. Not while the runner
 * starts or restarts: then the skeleton is right.
 */
export function blocksThread(view: RunnerView): boolean {
  return (
    view.state !== "ok" &&
    view.state !== "starting" &&
    view.state !== "restarting"
  )
}

/** The state of the runner, in place of a thread that cannot load. */
export function RunnerDownNotice({
  view,
  machine: key,
}: {
  view: RunnerView
  machine: string
}) {
  const machine = useOwnMachine(key)
  const words = wordsOf(view, machine.label)
  if (words === null) return null
  return (
    <div
      data-slot="runner-down"
      data-state={view.state}
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="text-sm text-foreground">{words.text}</p>
      {view.state !== "version" && (
        <p className="max-w-80 text-xs text-muted-foreground">
          The thread shows again when {atDoor ? "it" : "the runner"} answers.
        </p>
      )}
      {words.kind === "banner" && words.button !== null && (
        <Button variant="outline" size="sm" onClick={startRunner}>
          {words.button}
        </Button>
      )}
    </div>
  )
}

/**
 * The slots of the thin sidebar for the runner states: the line or the
 * banner, the muted mark of the Mac rows, and no empty line while the
 * runner is down. The shell calls it once on every page, so it also reads
 * the plan limits again when the runner comes back, for each reader.
 */
export function useRunnerSlots(): {
  banner: React.ReactNode
  muted: (thread: ListThread) => boolean
  quiet: boolean
} {
  const views = useRunnerViews()
  useReadPlanLimitsWhenRunnerReturns((views.get(HOME) ?? RUNNER_OK).state)
  const mutes = [...views]
    .flatMap(([key, view]) => (mutesRunnerRows(view) ? [key] : []))
    .join(" ")
  const muted = React.useCallback(
    (thread: ListThread) => mutes.split(" ").includes(thread.source),
    [mutes],
  )
  return {
    banner: <RunnerBanner />,
    muted,
    quiet: [...views.values()].some(({ state }) => state !== "ok"),
  }
}
