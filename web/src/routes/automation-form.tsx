// The form that makes or changes an automation (automations spec 5.15), with
// the stable ids `new-automation` and `edit-automation`. This file loads what
// the form needs, and says why when it cannot.
import { CLAUDE_PROVIDER, providerIn, titleOf } from "@jrnxf/tiller/chat/client"
import { ownerModeOf } from "@shared/automations/modes"
import { useQueries, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import * as React from "react"

import { newAutomationDefaults, runnerFacts } from "@/api/automation-defaults"
import { baseOfLive, type FormBase } from "@/api/automation-form"
import { formRound, keptForm } from "@/api/automation-form-drafts"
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
import { machineFactsQuery } from "@/api/new-thread-facts"
import { appSettings } from "@/api/new-thread-ports"
import {
  hasProtocolSource,
  protocolInfoQuery,
  protocolProvidersQuery,
  protocolRepositoriesQuery,
} from "@/api/protocol-source"
import { ownZone } from "@/api/receipt-view"
import { usePlaceName, useThreadListSnapshot } from "@/app/thread-list"
import {
  AutomationForm,
  type FormData,
} from "@/components/automations/form/automation-form"
import { FormSkeleton } from "@/components/automations/form/form-skeleton"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useLate } from "@/hooks/use-late"
import { useIsPhone } from "@/hooks/use-media-query"

import type {
  AutomationSettings,
  NewThreadFacts,
} from "@jrnxf/tiller/chat/protocol"

import type { AutomationFormStart } from "@/api/automation-form-start"

/**
 * The runner of the page can take long to name its providers, and another
 * machine to give its threads.
 */
const OWN_WAIT_MS = 3000

/** What a new automation takes, as it was when the form opened. */
type Picked = ReturnType<typeof newAutomationDefaults>["defaults"]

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
  // What each other machine has. Its threads tell it while it does not answer.
  const facts = useQueries({
    queries: machines.map(({ key, own, open }) => ({
      ...machineFactsQuery(key),
      enabled: !own && open,
    })),
  })
  const threads = useThreadListSnapshot()
  const missing = useFailure(live)
  const late = useLate(OWN_WAIT_MS)
  const [frozen, setFrozen] = React.useState<{ picked: Picked } | null>(null)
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
  const answered = settings.map(
    ({ data, errorUpdatedAt }) => data !== undefined || errorUpdatedAt > 0,
  )
  const ownRunner =
    info.data?.id ?? (here ? machines.find(({ own }) => own)?.runner : null)
  const defaultsNow = (): Picked =>
    newAutomationDefaults({
      own: ownRunner ?? null,
      ownName: machines.find(({ own }) => own)?.name ?? "",
      // A machine whose settings did not come can not take a new one.
      runners: runnerFacts(
        machines.filter(
          (_, at) => !answered[at] || settings[at]?.data !== undefined,
        ),
      ),
      providers: providers.data ?? null,
      threads: threads.all.map(({ summary }) => summary),
      settings: appSettings.read(),
    }).defaults
  // The runner of this Mac can be down: the form shows with what is known.
  const ownWaits =
    here &&
    !late &&
    machines.find(({ own }) => own)?.lost !== true &&
    [info, providers, rows].some(({ isPending }) => isPending)
  let shown = frozen
  if (shown === null && !ownWaits && limits && (threads.loaded || late)) {
    const picked = defaultsNow()
    // The work that comes back, or the screen before, can name a machine.
    const kept = id === null ? keptForm(id) : null
    const runner =
      start?.defaults?.runner ??
      kept?.hand.runner ??
      kept?.picked?.runner ??
      picked?.runner
    const at = machines.findIndex(
      (one) => one.runner !== null && one.runner === runner,
    )
    // Only the machine of the form must answer. The others are off until then.
    if (id !== null || at === -1 || answered[at]) {
      // A machine that goes to sleep must not change it under the owner.
      shown = { picked }
      setFrozen(shown)
    }
  }
  if (shown === null || !limits || (id !== null && live.data === undefined)) {
    return <FormSkeleton edit={id !== null} />
  }
  return (
    <Loaded
      id={id}
      start={start}
      live={live.data ?? null}
      machines={machines}
      settings={settings.map(({ data }) => data)}
      facts={facts.map(({ data }) => data ?? null)}
      ownRunner={ownRunner ?? null}
      picked={shown.picked}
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
  facts,
  ownRunner,
  picked,
  providers,
  repositories,
}: {
  id: string | null
  start: AutomationFormStart | null
  live: FormData["live"]
  machines: readonly AutomationMachine[]
  /** The settings of each machine, in the same order. One is there. */
  settings: readonly (AutomationSettings | undefined)[]
  /** What each other machine has, in the same order, once it said it. */
  facts: readonly (NewThreadFacts | null)[]
  ownRunner: string | null
  picked: Picked
  providers: Parameters<typeof providerOptions>[1]
  repositories: Parameters<typeof placeOptions>[1]
}) {
  const { all } = useThreadListSnapshot()
  const placeName = usePlaceName()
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
    machines.find((one) => one.runner === runner)?.name ?? "Another machine"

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
  /** What a machine says of itself, or null for one that said nothing. */
  const saidOf = (runner: string | null) =>
    runner === null
      ? null
      : runner === ownRunner
        ? { providers, repositories }
        : (facts[machines.findIndex((one) => one.runner === runner)] ?? null)
  const providersOf: FormData["providersOf"] = (runner, place) => {
    const said = saidOf(runner)
    return providerOptions(threadsOf(runner), said?.providers ?? null).map(
      (one) => providerIn(one, place, said?.repositories),
    )
  }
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
          // Its limits and its defaults come with its settings.
          isSilent: (runner) => {
            const at = machines.findIndex((one) => one.runner === runner)
            return settings[at] === undefined
          },
          keeps: (runner) =>
            machines.find((one) => one.runner === runner)?.keeps === true,
        }),
        names: {
          runner: nameOf,
          place: placeName,
          thread:
            live === null || live.thread === null
              ? null
              : thread === undefined
                ? "its thread"
                : `the thread “${titleOf(thread.summary)}”`,
        },
        placesOf: (runner) =>
          placeOptions(threadsOf(runner), saidOf(runner)?.repositories ?? null),
        providersOf,
        knowsProviders: (runner) => Boolean(saidOf(runner)?.providers),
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
