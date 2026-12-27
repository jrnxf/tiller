// The form that makes or changes an automation (automations spec 5.15), with
// the stable ids `new-automation` and `edit-automation`. This file loads what
// the form needs, and says why when it cannot.
import { titleOf } from "@jrnxf/tiller/chat/client"
import { ownerModeOf } from "@platform/automations/modes"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import * as React from "react"

import { baseOfLive, type FormBase } from "@/api/automation-form"
import { formRound } from "@/api/automation-form-drafts"
import {
  defaultModel,
  modelWords,
  placeOptions,
  providerOptions,
  runnerOptions,
} from "@/api/automation-options"
import {
  automationQuery,
  automationRunnersQuery,
  automationSettingsQuery,
  NEEDS_HUB,
} from "@/api/automations"
import { ApiRequestError } from "@/api/client"
import { appSettings } from "@/api/new-thread-ports"
import {
  hasProtocolSource,
  hubBase,
  protocolInfoQuery,
  protocolProvidersQuery,
  protocolRepositoriesQuery,
} from "@/api/protocol-source"
import { ownZone } from "@/api/receipt-view"
import { remoteMachinesQuery } from "@/api/remote-machines"
import { useThreadListSnapshot } from "@/app/thread-list"
import {
  AutomationForm,
  type FormData,
} from "@/components/automations/form/automation-form"
import { FormSkeleton } from "@/components/automations/form/form-skeleton"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useIsPhone } from "@/hooks/use-media-query"
import { shell } from "@/lib/shell"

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

/** "Runs on" says which Mac is online. */
const RUNNERS_POLL_MS = 15_000

export function AutomationFormScreen({
  id,
  start,
}: {
  /** The automation to change. Null: a new one. */
  id: string | null
  /** What the screen before it hands over. Null: a link, or a blank form. */
  start: AutomationFormStart | null
}) {
  const hub = useQuery({
    queryKey: ["automations", "hub"],
    queryFn: async () => (await hubBase()) !== null,
  })
  const on = hub.data === true
  const settings = useQuery({
    ...automationSettingsQuery,
    enabled: on,
    retry: 1,
  })
  const runners = useQuery({
    ...automationRunnersQuery,
    enabled: on,
    refetchInterval: RUNNERS_POLL_MS,
  })
  const live = useQuery({
    ...automationQuery(id ?? ""),
    enabled: on && id !== null,
  })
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
  const machines = useQuery({
    ...remoteMachinesQuery,
    enabled: shell !== undefined,
    retry: false,
  })
  const threads = useThreadListSnapshot()
  const missing = useFailure(live)
  const failures = [
    useFailure(hub),
    useFailure(settings),
    useFailure(runners),
    missing,
  ]

  if (hub.data === false || live.data === null)
    return <Message id={id}>{NEEDS_HUB}</Message>
  const failure = failures.find((error) => error !== null)
  if (failure !== undefined) {
    const gone = failure === missing && isGone(missing)
    return (
      <Message
        id={id}
        gone={gone}
        onRetry={
          gone
            ? undefined
            : () =>
                Promise.all(
                  [hub, settings, runners, live]
                    .filter((_, at) => failures[at] !== null)
                    .map((read) => read.refetch()),
                )
        }
      >
        {gone
          ? "No automation has this id, or it was deleted more than 30 days ago."
          : "The hub did not answer."}
      </Message>
    )
  }
  // The runner of this Mac can be down: the form shows with what is known.
  const waits = [
    ...(here ? [info, providers, rows] : []),
    ...(shell === undefined ? [] : [machines]),
  ].some(({ isPending }) => isPending)
  if (
    waits ||
    !threads.loaded ||
    settings.data === undefined ||
    runners.data === undefined ||
    (id !== null && live.data === undefined)
  ) {
    return <FormSkeleton edit={id !== null} />
  }
  return (
    <Loaded
      id={id}
      start={start}
      live={live.data ?? null}
      settings={settings.data}
      runners={runners.data}
      machines={machines.data ?? []}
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
  settings,
  runners,
  machines,
  ownRunner,
  providers,
  repositories,
}: {
  id: string | null
  start: AutomationFormStart | null
  live: FormData["live"]
  settings: FormData["settings"]
  runners: Parameters<typeof runnerOptions>[0]["runners"]
  machines: Parameters<typeof runnerOptions>[0]["machines"]
  ownRunner: string | null
  providers: Parameters<typeof providerOptions>[1]
  repositories: Parameters<typeof placeOptions>[1]
}) {
  const { all } = useThreadListSnapshot()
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
    runner === ownRunner
      ? "This Mac"
      : (runners.find((one) => one.id === runner)?.name ??
        all.find(({ summary }) => summary.runner === runner)?.summary.owner
          ?.name ??
        "Another Mac")

  // The Mac and the model of a new automation, as they were when the form
  // opened: a Mac that goes to sleep must not change them under the owner.
  const [picked] = React.useState(() => {
    const options = runnerOptions({
      runners,
      machines: [],
      own: ownRunner,
      current: null,
      nameOf,
    })
    // A Mac that is away reads no sentence, so one that is online goes first.
    const online = options.filter(({ state }) => state === "online")
    const from = online.length > 0 ? online : options
    const last = all
      .map(({ summary }) => summary)
      .filter(({ runner }) => from.some((one) => one.id === runner))
      .toSorted((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))[0]
    const runner =
      options.find(({ own }) => own)?.id ?? last?.runner ?? from[0]?.id ?? null
    return {
      runner,
      model: defaultModel(
        threadsOf(runner),
        runner === ownRunner ? providers : null,
        appSettings.read(),
      ),
    }
  })
  const defaults: FormBase = {
    kind: "run",
    name: "",
    prompt: "",
    trigger: null,
    timeZone: device,
    place: null,
    runner: picked.runner,
    model: picked.model,
    result: settings.defaults.result,
    quiet: settings.defaults.quiet,
    mode: ownerModeOf(settings, picked.model.provider),
    cap: settings.limits.runsPerDay,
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
        settings,
        device,
        ownRunner,
        reader: picked.runner,
        runners: runnerOptions({
          runners,
          machines,
          own: ownRunner,
          current: base.runner,
          nameOf,
        }),
        names: {
          runner: nameOf,
          model: (provider, model) =>
            modelWords(providersOf(base.runner), provider, model),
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
