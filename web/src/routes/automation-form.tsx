// The form that makes or changes an automation (automations spec 5.15), with
// the stable ids `new-automation` and `edit-automation`. This file loads what
// the form needs, and says why when it cannot.
import { CLAUDE_PROVIDER, titleOf } from "@jrnxf/tiller/chat/client"
import { ownerModeOf } from "@shared/automations/modes"
import { useQueries, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import * as React from "react"

import { newAutomationDefaults, runnerFacts } from "@/api/automation-defaults"
import { baseOfLive, type FormBase } from "@/api/automation-form"
import { formRound } from "@/api/automation-form-drafts"
import {
  automationMachines,
  useAutomationMachines,
  type AutomationMachine,
} from "@/api/automation-machines"
import {
  placeOptions,
  providerOptions,
  runnerOptions,
} from "@/api/automation-options"
import {
  automationQuery,
  automationSettingsQuery,
  NO_MACHINE,
} from "@/api/automations"
import { ApiRequestError } from "@/api/client"
import { appSettings } from "@/api/new-thread-ports"
import {
  hasProtocolSource,
  protocolInfoQuery,
  protocolProvidersQuery,
  protocolRepositoriesQuery,
} from "@/api/protocol-source"
import { ownZone } from "@/api/receipt-view"
import { useThreadListSnapshot } from "@/app/thread-list"
import {
  AutomationForm,
  type FormData,
} from "@/components/automations/form/automation-form"
import { FormSkeleton } from "@/components/automations/form/form-skeleton"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useIsPhone } from "@/hooks/use-media-query"

import type { AutomationSettings } from "@jrnxf/tiller/chat/protocol"

import type { AutomationFormStart } from "@/api/automation-form-start"

const isGone = (error: unknown) =>
  error instanceof ApiRequestError && error.status === 404

/**
 * Why a read has no data. A next try clears the error of the query, so it
 * stays here. Without it, the skeleton would come back at each try.
 */
function useFailure({
  data,
  error,
}: {
  data: unknown
  error: Error | null
}): Error | null {
  const [last, setLast] = React.useState<Error | null>(null)
  if (error !== null && error !== last) setLast(error)
  return data === undefined ? (error ?? last) : null
}

export function AutomationFormScreen({
  id,
  start,
}: {
  /** The automation to change. Null: a new one. */
  id: string | null
  /** What the screen before it hands over. Null: a link, or a blank form. */
  start: AutomationFormStart | null
}) {
  const machines = useAutomationMachines()
  const settings = useQueries({
    queries: machines.map(({ key }) => ({
      ...automationSettingsQuery(key),
      retry: 1,
    })),
  })
  const live = useQuery({ ...automationQuery(id ?? ""), enabled: id !== null })
  const here = hasProtocolSource()
  const info = useQuery({ ...protocolInfoQuery, enabled: here, retry: 1 })
  const providers = useQuery({
    ...protocolProvidersQuery,
    enabled: here,
    retry: 1,
  })
  const rows = useQuery({
    ...protocolRepositoriesQuery,
    enabled: here,
    retry: 1,
  })
  const threads = useThreadListSnapshot()
  const missing = useFailure(live)
  // An edit needs the settings of its machine. A new one needs those of any.
  const home = id === null ? null : automationMachines.homeOf(id)
  const needed = settings.filter(
    (_, at) => home === null || machines[at]?.key === home,
  )
  const limits = needed.some(({ data }) => data !== undefined)
  // `isError` falls back while the next try runs, and this one stays.
  const noLimits =
    !limits && needed.every(({ errorUpdatedAt }) => errorUpdatedAt > 0)

  if (machines.length === 0) return <Message id={id}>{NO_MACHINE}</Message>
  if (missing !== null || noLimits) {
    const gone = isGone(missing)
    return (
      <Message
        id={id}
        gone={gone}
        onRetry={
          gone
            ? undefined
            : () =>
                Promise.all([
                  ...(missing === null ? [] : [live.refetch()]),
                  ...(noLimits ? needed.map((read) => read.refetch()) : []),
                ])
        }
      >
        {gone
          ? "No automation has this id, or it was deleted more than 30 days ago."
          : "The machine did not answer."}
      </Message>
    )
  }
  // The runner of this Mac can be down: the form shows with what is known.
  const waits =
    (here && [info, providers, rows].some(({ isPending }) => isPending)) ||
    // The settings of the machine that the owner picks must be there.
    settings.some(
      ({ data, errorUpdatedAt }) => data === undefined && errorUpdatedAt === 0,
    )
  if (
    waits ||
    !limits ||
    !threads.loaded ||
    (id !== null && live.data === undefined)
  ) {
    return <FormSkeleton edit={id !== null} />
  }
  return (
    <Loaded
      id={id}
      start={start}
      live={live.data ?? null}
      machines={machines}
      settings={settings.map(({ data }) => data)}
      ownRunner={info.data?.id ?? null}
      providers={providers.data ?? null}
      repositories={rows.data ?? null}
    />
  )
}

function Loaded({
  id,
  start,
  live,
  machines,
  settings,
  ownRunner,
  providers,
  repositories,
}: {
  id: string | null
  start: AutomationFormStart | null
  live: FormData["live"]
  machines: readonly AutomationMachine[]
  /** The settings of each machine, in the same order. One is there. */
  settings: readonly (AutomationSettings | undefined)[]
  ownRunner: string | null
  providers: Parameters<typeof providerOptions>[1]
  repositories: Parameters<typeof placeOptions>[1]
}) {
  const { all } = useThreadListSnapshot()
  // An automation never moves, so an edit knows only its own machine.
  const home = id === null ? null : automationMachines.homeOf(id)
  const homeRunner = machines.find(({ key }) => key === home)?.runner ?? null
  const runners = React.useMemo(() => runnerFacts(machines) ?? [], [machines])
  const offered =
    id === null ? runners : runners.filter((one) => one.id === homeRunner)
  const [any] = settings.filter((one) => one !== undefined)
  const settingsOf = (runner: string | null): AutomationSettings => {
    const at = machines.findIndex(
      (one) => one.runner !== null && one.runner === runner,
    )
    const found = settings[at] ?? any
    if (found === undefined) throw new Error("No machine gave its settings.")
    return found
  }
  const [device] = React.useState(ownZone)
  // Another sentence for the same page, or a form that came back after a
  // cancel, starts the form again. The settings dialog hands over nothing.
  const round = React.useSyncExternalStore(formRound.subscribe, formRound.get)
  const [handed, setHanded] = React.useState("")
  const next = start === null ? handed : JSON.stringify(start)
  if (next !== handed) setHanded(next)
  const threadsOf = (runner: string | null) =>
    all.flatMap(({ summary }) => (summary.runner === runner ? [summary] : []))
  const nameOf = (runner: string) =>
    machines.find((one) => one.runner === runner)?.name ??
    all.find(({ summary }) => summary.runner === runner)?.summary.owner?.name ??
    "Another machine"

  // What a new automation takes, as it was when the form opened: a machine that
  // goes to sleep must not change it under the owner.
  const [picked] = React.useState(
    () =>
      newAutomationDefaults({
        own: ownRunner,
        ownName: nameOf(ownRunner ?? ""),
        runners,
        providers,
        threads: all.map(({ summary }) => summary),
        settings: appSettings.read(),
      }).defaults,
  )
  const model = {
    provider: picked?.provider ?? CLAUDE_PROVIDER.id,
    model: picked?.model ?? "",
    effort: picked?.effort ?? null,
  }
  const runner = homeRunner ?? picked?.runner ?? null
  const taken = settingsOf(runner)
  const defaults: FormBase = {
    kind: "run",
    name: "",
    prompt: "",
    trigger: null,
    timeZone: device,
    place: picked?.place ?? null,
    runner,
    model,
    result: taken.defaults.result,
    quiet: taken.defaults.quiet,
    mode: ownerModeOf(taken, model.provider),
    cap: taken.limits.runsPerDay,
    line: false,
  }
  const base = live === null ? defaults : baseOfLive(live, defaults)
  const thread = all.find(({ summary }) => summary.id === live?.thread)
  const providersOf = (runner: string | null) =>
    providerOptions(
      threadsOf(runner),
      runner !== null && runner === ownRunner ? providers : null,
    )
  return (
    <AutomationForm
      key={`${round}:${handed}`}
      id={id}
      start={start}
      data={{
        base,
        live,
        settingsOf,
        device,
        reader: runner,
        runners: runnerOptions({
          runners: offered,
          own: ownRunner,
          current: base.runner,
          nameOf,
        }),
        names: {
          runner: nameOf,
          thread:
            live === null || live.thread === null
              ? null
              : thread === undefined
                ? "its thread"
                : `the thread “${titleOf(thread.summary)}”`,
        },
        placesOf: (runner) =>
          placeOptions(
            threadsOf(runner),
            runner !== null && runner === ownRunner ? repositories : null,
          ),
        providersOf,
        knowsProviders: (runner) => runner === ownRunner && providers !== null,
      }}
    />
  )
}

/** One line in place of the form. */
function Message({
  id,
  children,
  gone = false,
  onRetry,
}: {
  id: string | null
  children: React.ReactNode
  gone?: boolean
  onRetry?: (() => Promise<unknown>) | undefined
}) {
  const size = useIsPhone() ? "touch" : "sm"
  const [trying, setTrying] = React.useState(false)
  return (
    <div
      data-screen={id === null ? "new-automation" : "edit-automation"}
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title={id === null ? "New automation" : "Edit automation"} />
      <div className="flex flex-col items-start gap-3 px-6 py-5 text-ui leading-5 text-muted-foreground">
        <p role="status">{children}</p>
        {gone && (
          <Button
            size={size}
            variant="outline"
            nativeButton={false}
            data-command="open-automations"
            render={<Link to="/automations" />}
          >
            See the automations
          </Button>
        )}
        {onRetry !== undefined && (
          <Button
            size={size}
            variant="outline"
            data-command="retry-automation-form"
            disabled={trying}
            focusableWhenDisabled
            onClick={() => {
              setTrying(true)
              void onRetry().finally(() => setTrying(false))
            }}
          >
            Try again
          </Button>
        )}
      </div>
    </div>
  )
}
