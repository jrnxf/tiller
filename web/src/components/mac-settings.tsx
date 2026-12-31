// The This Mac group of Settings (desktop shell spec 5.14, issue 10): the
// rows of the runner itself (its state, its removal, its update and its
// log), which show whenever the shell runs, and the two runner settings,
// which show only while the runner answers. The browser app hides the group.
import {
  DEFAULT_RUNNER_SETTINGS,
  type RunnerView,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { readsMacRunner, useRunnerSettings } from "@/api/runner-settings"
import { useRunnerView } from "@/components/runner-state"
import {
  ChoiceControl,
  ChoiceSkeleton,
  SettingRow,
  SettingsGroup,
  SwitchSkeleton,
  type Choice,
} from "@/components/settings-row"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { shell } from "@/lib/shell"

import type { KeepAwake } from "@jrnxf/tiller/chat/protocol"

import type { RunnerUpdateState, ShellApi } from "../../../desktop/contract"

/** The line under a runner setting that the runner does not keep. */
export const NEEDS_NEWER_RUNNER = "Needs a newer runner."

const keepAwakeChoices: readonly Choice<KeepAwake>[] = [
  { value: "off", label: "Off" },
  { value: "power", label: "On power only" },
  { value: "battery", label: "Also on battery" },
]

/** Off, or the days of the runner: 7 while it is off. */
function settleChoices(
  days: number | null | undefined,
): readonly Choice<"off" | "on">[] {
  return [
    { value: "off", label: "Off" },
    {
      value: "on",
      label: `${days ?? DEFAULT_RUNNER_SETTINGS.settleAfterDays}d`,
    },
  ]
}

/** Runs a call of the main process, and shows a toast when it fails. */
function callMain(call: () => Promise<unknown>, failed: string): void {
  call().catch((error: unknown) => {
    console.warn(`[runner] ${failed} ${String(error)}`)
    toast.add({ title: failed, description: "Try again.", timeout: 8_000 })
  })
}

/**
 * The settings of a runner, with a toast when it does not save a change. No
 * `machine`: the runner of the app.
 */
export function useSavedRunnerSettings(machine?: string) {
  const settings = useRunnerSettings(machine)
  const { change } = settings
  const save = React.useCallback(
    (patch: Parameters<typeof change>[0]) => {
      change(patch).catch(() => {
        toast.add({
          title: "The runner did not save the setting.",
          description: "Try again.",
          timeout: 8_000,
        })
      })
    },
    [change],
  )
  return { ...settings, change: save }
}

/** The state of the runner, as the row names it (spec 5.5). */
function stateWords(view: RunnerView): string {
  switch (view.state) {
    case "ok":
      return "Running."
    case "starting":
      return "Starting…"
    case "restarting":
      return "Reconnecting…"
    case "stopping":
      return "Stopping…"
    case "updating":
      return "Updating…"
    case "not-running":
      return "Not running."
    case "removed":
      return "Removed from this Mac."
    case "version":
      return view.update === "app"
        ? "Running. Update the app to read it."
        : "Running. It needs an update."
  }
}

/** The button of the runner row: what it says and what it calls. */
function runnerAction(view: RunnerView): {
  label: string
  call: "startRunner" | "stopRunner"
  busy: boolean
} {
  switch (view.state) {
    case "not-running":
      return { label: "Start the runner", call: "startRunner", busy: false }
    case "removed":
      return { label: "Install the runner", call: "startRunner", busy: false }
    case "stopping":
      return { label: "Start the runner", call: "startRunner", busy: true }
    case "starting":
    case "updating":
      return { label: "Stop the runner", call: "stopRunner", busy: true }
    case "ok":
    case "restarting":
    case "version":
      return { label: "Stop the runner", call: "stopRunner", busy: false }
  }
}

function RunnerRow({ api, view }: { api: ShellApi; view: RunnerView }) {
  const action = runnerAction(view)
  // The click waits for the main process, so a second click sends nothing.
  const [sent, setSent] = React.useState(false)
  return (
    <SettingRow
      data-slot="runner-row"
      data-state={view.state}
      title="The runner"
      description={stateWords(view)}
    >
      <Button
        variant="outline"
        size="sm"
        disabled={action.busy || sent}
        onClick={() => {
          setSent(true)
          api[action.call]()
            .catch((error: unknown) => {
              console.warn(`[runner] ${action.call} failed: ${String(error)}`)
            })
            .finally(() => setSent(false))
        }}
      >
        {action.label}
      </Button>
    </SettingRow>
  )
}

function RemoveRow({ api }: { api: ShellApi }) {
  const [confirming, setConfirming] = React.useState(false)
  return (
    <SettingRow
      data-slot="runner-remove"
      title="Remove the runner"
      description="It stops and does not start at login."
    >
      <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
        Remove…
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-slot="runner-remove-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the runner?</AlertDialogTitle>
            <AlertDialogDescription>
              The threads stay on this Mac.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                callMain(
                  () => api.removeRunner(),
                  "The runner was not removed.",
                )
              }}
            >
              Remove the runner
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingRow>
  )
}

/** The runner update state of the main process, as it changes. */
function useRunnerUpdate(api: ShellApi): RunnerUpdateState {
  const [state, setState] = React.useState<RunnerUpdateState>({
    state: "none",
  })
  React.useEffect(() => {
    let live = true
    const stop = api.onRunnerUpdate((next) => setState(next))
    api
      .getRunnerUpdate()
      .then((next) => {
        if (live) setState(next)
      })
      .catch(() => undefined)
    return () => {
      live = false
      stop()
    }
  }, [api])
  return state
}

function UpdateRow({ api }: { api: ShellApi }) {
  const update = useRunnerUpdate(api)
  // Nothing shows when no update waits (issue 10, item 4).
  if (update.state !== "waiting-for-turns") return null
  return (
    <SettingRow
      data-slot="runner-update"
      title="Runner update"
      description="A runner update waits for the running turns to end."
    >
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          callMain(
            () => api.updateRunnerNow(),
            "The runner did not start its update.",
          )
        }
      >
        Update now
      </Button>
    </SettingRow>
  )
}

function LogRow({ api }: { api: ShellApi }) {
  return (
    <SettingRow data-slot="runner-log" title="Runner log">
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          callMain(() => api.showRunnerLog(), "The runner log did not open.")
        }
      >
        Show in Finder
      </Button>
    </SettingRow>
  )
}

/**
 * The row in place of the runner settings when their read failed, so the
 * rows do not keep a skeleton that never ends.
 */
export function RunnerSettingsFailed({ retry }: { retry: () => void }) {
  return (
    <SettingRow
      data-slot="runner-settings-failed"
      title="The runner did not give its settings"
      description={
        <span role="alert" className="text-destructive">
          The read failed. The runner log may say why.
        </span>
      }
    >
      <Button variant="outline" size="sm" onClick={retry}>
        Try again
      </Button>
    </SettingRow>
  )
}

/**
 * Keep-awake, "Resume a cut turn", auto-fix and settling: only while the runner
 * answers. A row whose field the runner leaves out, or a runner with no
 * settings path, shows the default, off, and says why (rule 7).
 */
function RunnerSettingRows() {
  const { values, failed, retry, change } = useSavedRunnerSettings()
  if (failed) return <RunnerSettingsFailed retry={retry} />
  const loading = values === undefined
  const keepAwake = values?.keepAwake
  const resume = values?.resumeCutTurn
  const autoFix = values?.autoFix
  const settleDays = values?.settleAfterDays
  const settleOnEnd = values?.settleOnPullRequestEnd
  const keepOpen = values?.keepOpenPullRequests
  return (
    <>
      <SettingRow
        data-slot="keep-awake"
        title="Keep the Mac awake while a turn runs"
        description={
          !loading && keepAwake === undefined
            ? NEEDS_NEWER_RUNNER
            : "A closed lid still sleeps."
        }
      >
        {loading ? (
          <ChoiceSkeleton className="w-67" />
        ) : (
          <ChoiceControl
            label="Keep the Mac awake while a turn runs"
            value={keepAwake ?? DEFAULT_RUNNER_SETTINGS.keepAwake}
            choices={keepAwakeChoices}
            disabled={keepAwake === undefined}
            onChange={(next) => change({ keepAwake: next })}
          />
        )}
      </SettingRow>
      <SettingRow
        data-slot="resume-cut-turn"
        title="Resume a cut turn after a restart"
        description={
          !loading && resume === undefined
            ? NEEDS_NEWER_RUNNER
            : "After a crash or an update, the turn goes on."
        }
      >
        {loading ? (
          <SwitchSkeleton />
        ) : (
          <Switch
            aria-label="Resume a cut turn after a restart"
            checked={resume ?? DEFAULT_RUNNER_SETTINGS.resumeCutTurn}
            disabled={resume === undefined}
            onCheckedChange={(next) => change({ resumeCutTurn: next })}
          />
        )}
      </SettingRow>
      <SettingRow
        data-slot="auto-fix"
        title="Fix failed checks of new pull requests"
        description={
          !loading && autoFix === undefined
            ? NEEDS_NEWER_RUNNER
            : "A failed check starts a fix turn, at most 3 tries in a row."
        }
      >
        {loading ? (
          <SwitchSkeleton />
        ) : (
          <Switch
            aria-label="Fix failed checks of new pull requests"
            checked={autoFix ?? DEFAULT_RUNNER_SETTINGS.autoFix}
            disabled={autoFix === undefined}
            onCheckedChange={(next) => change({ autoFix: next })}
          />
        )}
      </SettingRow>
      <SettingRow
        data-slot="settle-on-pull-request-end"
        title="Settle when the pull request ends"
        description={
          !loading && settleOnEnd === undefined
            ? NEEDS_NEWER_RUNNER
            : "A thread settles when each of its pull requests is merged or closed."
        }
      >
        {loading ? (
          <SwitchSkeleton />
        ) : (
          <Switch
            aria-label="Settle when the pull request ends"
            checked={
              settleOnEnd ?? DEFAULT_RUNNER_SETTINGS.settleOnPullRequestEnd
            }
            disabled={settleOnEnd === undefined}
            onCheckedChange={(next) => change({ settleOnPullRequestEnd: next })}
          />
        )}
      </SettingRow>
      <SettingRow
        data-slot="settle-after-no-activity"
        title="Settle after no activity"
        description={
          !loading && settleDays === undefined
            ? NEEDS_NEWER_RUNNER
            : "An automation run with no news settles when it ends."
        }
      >
        {loading ? (
          <ChoiceSkeleton className="w-18.5" />
        ) : (
          <ChoiceControl
            label="Settle after no activity"
            value={settleDays === null ? "off" : "on"}
            choices={settleChoices(settleDays)}
            disabled={settleDays === undefined}
            onChange={(next) =>
              change({
                settleAfterDays:
                  next === "off"
                    ? null
                    : DEFAULT_RUNNER_SETTINGS.settleAfterDays,
              })
            }
          />
        )}
      </SettingRow>
      <SettingRow
        data-slot="keep-open-pull-requests"
        title="Keep threads with an open pull request"
        description={
          !loading && keepOpen === undefined
            ? NEEDS_NEWER_RUNNER
            : "No activity does not settle them."
        }
      >
        {loading ? (
          <SwitchSkeleton />
        ) : (
          <Switch
            aria-label="Keep threads with an open pull request"
            checked={keepOpen ?? DEFAULT_RUNNER_SETTINGS.keepOpenPullRequests}
            disabled={keepOpen === undefined}
            onCheckedChange={(next) => change({ keepOpenPullRequests: next })}
          />
        )}
      </SettingRow>
    </>
  )
}

/** The This Mac group, or nothing in the browser app. */
export function MacSettings() {
  const view = useRunnerView()
  if (!readsMacRunner) return null
  return (
    <SettingsGroup label="This Mac" data-slot="this-mac">
      {shell && (
        <>
          <RunnerRow api={shell} view={view} />
          {view.state !== "removed" && <RemoveRow api={shell} />}
          <UpdateRow api={shell} />
          <LogRow api={shell} />
        </>
      )}
      {view.state === "ok" && <RunnerSettingRows />}
    </SettingsGroup>
  )
}
