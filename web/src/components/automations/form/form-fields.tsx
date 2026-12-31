import {
  modelLabelOf,
  modelNameIn,
  modelRows,
  modeName,
  placeOf,
  repositoryLabel,
} from "@jrnxf/tiller/chat/client"
import {
  effortOption,
  rankedModesOf,
  zoneWords,
} from "@jrnxf/tiller/chat/protocol"
// The fields of the automation form, by group (automations spec 5.15). One
// table serves both layouts: a wide form shows each control in its row, and a
// phone shows the value in the row and the control in a sheet.
import { LaptopIcon, ServerIcon, Settings2Icon, ShieldIcon } from "lucide-react"
import * as React from "react"

import { FormButton, FormInput, OptionCards } from "./form-parts"
import { useForm, type FormFacts, type FormView } from "./form-view"
import { StartControl } from "./start-control"
import { isTooWide } from "@/api/automation-form"
import {
  modelWords,
  type LostPlace,
  type RunnerOption,
} from "@/api/automation-options"
import { isOfSuggestion } from "@/api/automation-suggestions"
import { startWords } from "@/api/automation-summary"
import { gapWords, RESULTS } from "@/api/automation-view"
import { RepoMark } from "@/components/repo-mark"
import { ChoiceControl } from "@/components/settings-row"
import { clashHints } from "@/components/thread/new-thread-chips"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

import type { FormField } from "@/api/automation-form"

export type FieldDef = {
  field: FormField
  title: (view: FormView) => string
  /** The line that says what the field does. */
  hint?: (view: FormView) => string | null
  /** The value in few words, for the row of a phone. */
  value: (facts: FormFacts) => string
  Control: () => React.ReactNode
  /** The control takes the whole width, under its title. */
  wide?: boolean
  /** A control that fits in the row of a phone too. */
  inline?: boolean
  shows?: (view: FormView) => boolean
}

const isRun = ({ values }: FormView) => values.kind === "run"
const onEvent = ({ values }: FormView) => values.schedule.start === "event"

function KindControl() {
  const { values, change } = useForm()
  return (
    <div className="max-md:w-full max-md:*:w-full max-md:*:[&>button]:h-11 max-md:*:[&>button]:flex-1">
      <ChoiceControl
        label="Kind"
        value={values.kind}
        choices={[
          { value: "run", label: "Automation" },
          { value: "reminder", label: "Reminder" },
        ]}
        onChange={(kind) => change({ kind })}
      />
    </div>
  )
}

function NameControl() {
  const { values, change, problems } = useForm()
  return (
    <FormInput
      aria-label="Name"
      value={values.name}
      autoComplete="off"
      aria-invalid={problems.name !== undefined}
      onChange={(event) => change({ name: event.target.value })}
    />
  )
}

function PromptControl() {
  const { values, change, problems } = useForm()
  return (
    <Textarea
      aria-label={values.kind === "run" ? "Prompt" : "Text"}
      value={values.prompt}
      aria-invalid={problems.prompt !== undefined}
      onChange={(event) => change({ prompt: event.target.value })}
      className={cn(
        "max-md:max-h-[50dvh]",
        values.kind === "run" && "min-h-21 max-md:min-h-40",
      )}
    />
  )
}

let zones: string[] | null = null

/** Each zone that the browser knows, with the ones that the form holds. */
function zoneList(...held: string[]): string[] {
  zones ??= [...Intl.supportedValuesOf("timeZone"), "UTC"]
  return [...new Set([...held, ...zones])]
}

function ZoneControl() {
  const { values, change, device, base } = useForm()
  const { timeZone } = values
  const items = React.useMemo(
    () => zoneList(timeZone, device, base.timeZone),
    [timeZone, device, base.timeZone],
  )
  return (
    <div className="flex items-center gap-4 max-md:justify-between">
      <span className="text-ui text-muted-foreground">
        {zoneWords(timeZone)}
      </span>
      <Combobox<string>
        items={items}
        value={timeZone}
        onValueChange={(zone) => {
          if (zone !== null) change({ timeZone: zone })
        }}
        filter={(zone, query) =>
          zone
            .replaceAll("_", " ")
            .toLowerCase()
            .includes(query.trim().toLowerCase().replaceAll("_", " "))
        }
        autoHighlight
      >
        <ComboboxTrigger
          aria-label="Change the time zone"
          data-command="change-time-zone"
          render={<FormButton variant="outline" />}
        >
          Change
        </ComboboxTrigger>
        <ComboboxPopup align="end" className="w-72">
          <ComboboxSearch
            placeholder="Search time zones"
            aria-label="Search time zones"
          />
          <ComboboxEmpty>No time zone has this name.</ComboboxEmpty>
          <ComboboxList>
            {(zone: string) => (
              <ComboboxItem
                key={zone}
                value={zone}
                className="max-md:min-h-11 pointer-coarse:min-h-11"
              >
                {zone.replaceAll("_", " ")}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </div>
  )
}

const PICK =
  "w-50 data-[size=sm]:max-md:h-11 data-[size=sm]:pointer-coarse:h-11 max-md:w-full"
const ITEM = "max-md:min-h-11 pointer-coarse:min-h-11"

/** The value of "No repository" in the list: no folder has this path. */
const NO_PLACE = ""

function PlaceControl() {
  const { values, change, places } = useForm()
  const { place } = values
  const folder = place?.folder ?? NO_PLACE
  const label = repositoryLabel(place ?? undefined)
  const hints = React.useMemo(() => clashHints(places), [places])
  const listed = places.some((one) => one.folder === folder)
  return (
    <Select
      value={folder}
      onValueChange={(next) => {
        const picked = places.find((one) => one.folder === next)
        if (picked !== undefined) change({ place: placeOf(picked) })
        else if (next === NO_PLACE) change({ place: null })
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label="Repository or folder"
        className={PICK}
      >
        <SelectValue>
          {label === null ? (
            "No repository"
          ) : (
            <>
              <RepoMark label={label} repository={place?.repository} />
              <span className="truncate">{label}</span>
            </>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" width="content" alignItemWithTrigger={false}>
        <SelectItem value={NO_PLACE} className={ITEM}>
          No repository
        </SelectItem>
        {!listed && label !== null && (
          <SelectItem value={folder} className={ITEM}>
            <RepoMark label={label} repository={place?.repository} />
            {label}
          </SelectItem>
        )}
        {places.map((one) => (
          <SelectItem
            key={one.folder}
            value={one.folder}
            title={one.folder}
            disabled={!one.trusted}
            className={ITEM}
          >
            <RepoMark label={one.label} repository={one.repository} />
            <span>{one.label}</span>
            {(hints.has(one.folder) || !one.trusted) && (
              <span className="text-muted-foreground">
                {one.trusted
                  ? hints.get(one.folder)
                  : "Trust it in a new thread first"}
              </span>
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const lostWords = ({ label, why }: LostPlace, runner: string) =>
  why === "folder"
    ? `The folder ${label} is on another machine`
    : why === "untrusted"
      ? `${runner} does not trust ${label} yet`
      : `${runner} has no ${label} that tiller knows`

const RUNNER_LINES: Record<RunnerOption["state"], string> = {
  online: "Online",
  silent: "No answer yet",
  offline: "Offline",
  removed: "Not connected to this app",
}

/** What the machine does for this automation. */
const placeTitle = ({ kind, schedule }: FormView["values"]) =>
  kind === "run"
    ? "Runs on"
    : schedule.start === "event"
      ? "Checks GitHub on"
      : "Sent from"

function RunnerControl() {
  const { values, runners, pickRunner } = useForm()
  return (
    <OptionCards
      label={placeTitle(values)}
      row
      value={values.runner}
      options={runners.map(({ id, name, own, state, takes }) => ({
        value: id,
        title: name,
        line:
          state === "offline" && takes
            ? "Offline, so the save waits"
            : RUNNER_LINES[state],
        icon: own ? <LaptopIcon /> : <ServerIcon />,
        disabled: !takes,
      }))}
      onChange={pickRunner}
    />
  )
}

/** A provider and a model as one value of the list. */
const modelKey = (provider: string, model: string) =>
  JSON.stringify([provider, model])

function ModelControl() {
  const { values, change, providers } = useForm()
  const { provider, model, effort } = values.model
  const info = providers.find(({ id }) => id === provider)
  const listed = info?.models.find(({ value }) => value === model)
  const efforts = effortOption(listed, effort ?? undefined)
  const value = modelKey(provider, model)
  return (
    <div className="flex flex-wrap items-center gap-2 max-md:w-full">
      <Select
        value={value}
        onValueChange={(next) => {
          for (const each of providers) {
            const picked = each.models.find(
              (one) => modelKey(each.id, one.value) === next,
            )
            if (picked === undefined) continue
            // An effort that the next model does not have goes.
            const kept = effort !== null && picked.efforts.includes(effort)
            change({
              model: {
                provider: each.id,
                model: picked.value,
                effort: kept ? effort : null,
              },
            })
            return
          }
        }}
      >
        <SelectTrigger size="sm" aria-label="Model" className={PICK}>
          <SelectValue>
            <span className="truncate">
              {shortModel(values.model, providers)}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent align="end" alignItemWithTrigger={false} width="content">
          {listed === undefined && (
            <SelectItem value={value} className={ITEM}>
              {shortModel(values.model, providers)}
            </SelectItem>
          )}
          {providers.map((each) => (
            <SelectGroup key={each.id}>
              <SelectLabel>
                {each.ready
                  ? each.label
                  : `${each.label}. ${each.reason ?? "It is not ready."}`}
              </SelectLabel>
              {modelRows(each.models, provider === each.id ? model : "").map(
                (one) => (
                  <SelectItem
                    key={one.value}
                    value={modelKey(each.id, one.value)}
                    disabled={!each.ready}
                    className={ITEM}
                  >
                    {one.label}
                    {/* The mark of the model menu of the composer. */}
                    {one.value === "" && one.label !== "Default" && (
                      <span className="ml-auto self-center pl-2 text-xs text-muted-foreground">
                        default
                      </span>
                    )}
                  </SelectItem>
                ),
              )}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {efforts !== undefined && (
        <Select
          items={efforts.choices}
          value={efforts.value}
          onValueChange={(next) => {
            if (next !== null) {
              change({
                model: { provider, model, effort: next === "" ? null : next },
              })
            }
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label="Effort"
            className="max-md:w-full data-[size=sm]:max-md:h-11 data-[size=sm]:pointer-coarse:h-11"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            align="end"
            width="content"
            alignItemWithTrigger={false}
          >
            {efforts.choices.map((choice) => (
              <SelectItem
                key={choice.value}
                value={choice.value}
                className={ITEM}
              >
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

function shortModel(
  { provider, model }: FormView["values"]["model"],
  providers: FormView["providers"],
): string {
  const words = modelWords(providers, provider, model)
  if (model !== "") return words
  // The list names the default when the runner knows it, so the pick does too.
  const rows = providers.find(({ id }) => id === provider)?.models ?? []
  const name = modelNameIn(rows, "")
  return name === modelLabelOf("") ? words.replace(/^the d/, "D") : name
}

function ResultControl() {
  const { values, change } = useForm()
  return (
    <OptionCards
      label="Result"
      value={values.result}
      options={RESULTS}
      onChange={(result) => change({ result })}
    />
  )
}

function QuietControl() {
  const { values, change } = useForm()
  return (
    <Switch
      aria-label="Stay quiet when a run has nothing to report"
      checked={values.quiet}
      onCheckedChange={(quiet) => change({ quiet })}
    />
  )
}

function ModeControl() {
  const { values, change, settings } = useForm()
  const { mode } = values
  const { provider } = values.model
  const ranked = rankedModesOf(provider)
  if (ranked === null) {
    return (
      <span className="text-ui text-muted-foreground">
        {mode === "" ? "The default of the agent" : modeName(mode)}
      </span>
    )
  }
  const modes = ranked.includes(mode) ? ranked : [mode, ...ranked]
  return (
    <Select
      value={mode}
      onValueChange={(next) => {
        if (next !== null) change({ mode: next })
      }}
    >
      <SelectTrigger size="sm" aria-label="Permission mode" className={PICK}>
        <SelectValue>
          <ShieldIcon aria-hidden />
          {modeName(mode)}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" width="content" alignItemWithTrigger={false}>
        {modes.map((one) => {
          const wide = isTooWide(provider, one, settings)
          return (
            <SelectItem key={one} value={one} disabled={wide} className={ITEM}>
              <span>{modeName(one)}</span>
              {wide && (
                <span className="text-muted-foreground">
                  Wider than your default mode
                </span>
              )}
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
  )
}

/** The names of the modes that the default of the owner refuses. */
function wideHint({ values, settings }: FormView): string | null {
  const { provider } = values.model
  const wide = (rankedModesOf(provider) ?? [])
    .filter((mode) => isTooWide(provider, mode, settings))
    .map((mode) => modeName(mode))
  if (wide.length === 0) return null
  const [last] = wide.slice(-1)
  const names =
    wide.length === 1 ? last : `${wide.slice(0, -1).join(", ")} and ${last}`
  return wide.length === 1
    ? `${names} is wider than your default mode, so it is off.`
    : `${names} are wider than your default mode, so they are off.`
}

function CapControl() {
  const { values, change, problems, settings, capText } = useForm()
  return (
    <div
      className={cn(
        "flex h-8 w-26 items-center gap-2 rounded-lg border border-input px-2.5 text-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
        "max-md:h-11 max-md:w-full pointer-coarse:h-11",
        problems.cap !== undefined && "border-destructive",
      )}
    >
      <input
        aria-label="Runs a day, at most"
        inputMode="numeric"
        value={capText ?? (values.cap === null ? "" : String(values.cap))}
        aria-invalid={problems.cap !== undefined}
        onChange={(event) => change({ cap: event.target.value })}
        className="w-11 min-w-0 flex-1 bg-transparent num outline-none"
      />
      <span className="shrink-0 text-muted-foreground num">
        of {settings.limits.runsPerDay}
      </span>
    </div>
  )
}

function LimitControl() {
  const { openSettings } = useForm()
  return (
    <FormButton
      variant="ghost"
      data-command="change-limits"
      className="-mr-2.5"
      onClick={openSettings}
    >
      <Settings2Icon aria-hidden />
      From Settings
    </FormButton>
  )
}

export type GroupDef = { id: string; label: string; fields: FieldDef[] }

export const GROUPS: readonly GroupDef[] = [
  {
    id: "what",
    label: "Automation",
    fields: [
      {
        field: "kind",
        title: () => "Kind",
        hint: () => "A reminder tells you something. No model runs.",
        value: ({ values }) =>
          values.kind === "run" ? "Automation" : "Reminder",
        Control: KindControl,
        inline: true,
        // The kind of one that exists never changes.
        shows: ({ edit }) => !edit,
      },
      {
        field: "name",
        title: () => "Name",
        value: ({ values }) => values.name || "Not set",
        Control: NameControl,
        wide: true,
      },
      {
        field: "prompt",
        title: ({ values }) => (values.kind === "run" ? "Prompt" : "Text"),
        hint: ({ mark, values }) =>
          mark("prompt") !== "sentence" && mark("prompt") !== "guess"
            ? null
            : isOfSuggestion(values)
              ? "This comes from the suggestion. Change it as you like."
              : "tiller wrote this from your sentence. Change it as you like.",
        value: ({ values }) => values.prompt || "Not set",
        Control: PromptControl,
        wide: true,
      },
    ],
  },
  {
    id: "schedule",
    label: "When",
    fields: [
      {
        field: "schedule",
        title: () => "Starts",
        value: ({ values }) => startWords(values) ?? "Not set",
        Control: StartControl,
        wide: true,
      },
      {
        field: "timeZone",
        title: () => "Time zone",
        hint: ({ values, device }) =>
          values.timeZone === device
            ? `${values.timeZone}, as on this device.`
            : `${values.timeZone}. This device is on ${zoneWords(device)}.`,
        value: ({ values }) => zoneWords(values.timeZone),
        Control: ZoneControl,
        // An event has no zone.
        shows: (view) => !onEvent(view),
      },
    ],
  },
  {
    id: "place",
    label: "Where it works",
    fields: [
      {
        field: "place",
        title: () => "Repository or folder",
        hint: ({ values, lostPlace, names }) =>
          values.place === null
            ? lostPlace === null || values.runner === null
              ? "The run works in no repository."
              : `${lostWords(lostPlace, names.runner(values.runner))}, so the run works in no repository.`
            : "The run opens this folder on the run place.",
        value: ({ values }) =>
          repositoryLabel(values.place ?? undefined) ?? "No repository",
        Control: PlaceControl,
        shows: isRun,
      },
      {
        field: "runner",
        title: ({ values }) => placeTitle(values),
        hint: (view) =>
          isRun(view)
            ? "A run waits while its machine sleeps, and starts late."
            : onEvent(view)
              ? "It reads GitHub with its own gh sign-in. No model runs."
              : "An alert waits while its machine sleeps, and comes late.",
        value: ({ values, names }) =>
          values.runner === null ? "Not set" : names.runner(values.runner),
        Control: RunnerControl,
        wide: true,
        // A reminder of a thread has the runner of that thread. Another one
        // at a time asks only when there is a choice.
        shows: (view) =>
          isRun(view) ||
          (!view.base.line &&
            (onEvent(view) || (!view.edit && view.runners.length > 1))),
      },
      {
        field: "model",
        title: () => "Model",
        // Another machine tells only what its threads used.
        hint: ({ values, runners }) =>
          runners.some(({ id, own }) => id === values.runner && !own)
            ? "The list holds what the threads there used."
            : null,
        value: ({ values, providers }) => shortModel(values.model, providers),
        Control: ModelControl,
        shows: isRun,
      },
    ],
  },
  {
    id: "result",
    label: "Where the result goes",
    fields: [
      {
        field: "result",
        title: () => "Result",
        value: ({ values }) =>
          RESULTS.find(({ value }) => value === values.result)?.title ?? "",
        Control: ResultControl,
        wide: true,
        shows: isRun,
      },
      {
        field: "quiet",
        title: () => "Stay quiet when a run has nothing to report",
        hint: () => "A quiet run sends no alert and leaves no unread mark.",
        value: ({ values }) => (values.quiet ? "On" : "Off"),
        Control: QuietControl,
        inline: true,
        shows: isRun,
      },
    ],
  },
  {
    id: "limits",
    label: "Permission mode and limits",
    fields: [
      {
        field: "mode",
        title: () => "Permission mode",
        hint: wideHint,
        value: ({ values }) =>
          values.mode === "" ? "Its own default" : modeName(values.mode),
        Control: ModeControl,
        shows: isRun,
      },
      {
        field: "cap",
        title: () => "Runs a day, at most",
        hint: ({ settings }) =>
          `${settings.limits.runsPerDay} is the most. Lower it to cap the cost.`,
        value: ({ values }) => String(values.cap ?? "Not set"),
        Control: CapControl,
        shows: isRun,
      },
    ],
  },
]

/** The limit that only Settings changes, as the last row of the limits. */
export function LimitRow({
  children,
}: {
  children: (row: {
    title: string
    hint: string
    control: React.ReactNode
  }) => React.ReactNode
}) {
  const view = useForm()
  return children({
    title: gapWords(view.settings),
    hint: "Your limit for each automation, so that runs do not use up your subscription.",
    control: <LimitControl />,
  })
}

/** The groups that a reminder names in its own words. */
const REMINDER_LABELS: Readonly<Record<string, string>> = {
  what: "Reminder",
  place: "Where GitHub is checked",
}

/** The groups that have a field for the kind of now. */
export function groupsOf(view: FormView): GroupDef[] {
  return GROUPS.flatMap((group) => {
    const fields = group.fields.filter(({ shows }) => shows?.(view) ?? true)
    if (fields.length === 0) return []
    const label =
      view.values.kind === "run"
        ? group.label
        : (REMINDER_LABELS[group.id] ?? group.label)
    return [{ ...group, label, fields }]
  })
}
