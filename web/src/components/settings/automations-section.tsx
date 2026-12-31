// The section Automations of the settings dialog (automations spec 5.10 and
// 5.15): the limits, and what a new automation takes. A limit that an
// automation breaks says so in its row, and what then happens to it.
import {
  formatDuration,
  modeName,
  providerLabelOf,
} from "@jrnxf/tiller/chat/client"
import {
  AUTOMATION_GAPS_MS,
  rankedModesOf,
  rankedProviders,
  zoneWords,
  type Automation,
  type AutomationSettings,
} from "@jrnxf/tiller/chat/protocol"
import { ownerModeOf } from "@shared/automations/modes"
import { Link } from "@tanstack/react-router"
import { TriangleAlertIcon } from "lucide-react"
import * as React from "react"

import {
  useAutomationMachines,
  type AutomationMachine,
} from "@/api/automation-machines"
import { activeCount } from "@/api/automation-rows"
import {
  brokenLimits,
  useAutomationSettings,
  type BrokenLimits,
} from "@/api/automation-settings"
import { RESULTS } from "@/api/automation-view"
import { NO_MACHINE } from "@/api/automations"
import { ownZone } from "@/api/receipt-view"
import {
  ChoiceControl,
  PlainValue,
  SettingRow,
  SettingsGroup,
  SwitchSkeleton,
} from "@/components/settings-row"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { useMinute } from "@/hooks/use-minute"
import { atDoor } from "@/lib/shell"
import { cn } from "@/lib/utils"

const RUNS_PER_DAY = [1, 2, 4, 6, 8, 12, 24, 48, 96]
const ACTIVE = [1, 3, 5, 10, 20, 30, 50, 100]

/** The steps of a number, with the one of now. */
const stepsWith = (steps: readonly number[], held: number) =>
  [...new Set([...steps, held])].toSorted((a, b) => a - b)

const gapLabel = (ms: number) => formatDuration(ms / 1000)

/**
 * By the longest value, so no pick moves the control. The result takes its own
 * line on a phone.
 */
const size =
  "data-[width=number]:w-20 data-[width=mode]:w-44 data-[width=result]:w-74 data-[width=result]:max-md:w-full"

/** 44px for a thumb. */
const touch = "data-[size=sm]:max-md:h-11 data-[size=sm]:pointer-coarse:h-11"

function Pick<T extends string | number>({
  label,
  value,
  options,
  labelOf = String,
  width = "number",
  onChange,
}: {
  label: string
  /** Undefined while it loads. */
  value: T | undefined
  options: readonly T[]
  labelOf?: (value: T) => string
  width?: "number" | "mode" | "result"
  onChange: (value: T) => void
}) {
  if (value === undefined) {
    return (
      <Skeleton
        aria-hidden
        data-width={width}
        className={cn("h-7 max-md:h-11 pointer-coarse:h-11", size)}
      />
    )
  }
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null && next !== value) onChange(next)
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={label}
        data-width={width}
        className={cn(touch, size)}
      >
        <SelectValue>
          <span className="num">{labelOf(value)}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" width="content" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem
            key={option}
            value={option}
            className="max-md:min-h-11 pointer-coarse:min-h-11"
          >
            <span className="num">{labelOf(option)}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The names of automations in a sentence, each one a link to it. */
function Names({ of }: { of: readonly Automation[] }) {
  return of.map(({ id, name }, index) => (
    <React.Fragment key={id}>
      {index > 0 && (index === of.length - 1 ? " and " : ", ")}
      <Link
        to="/automations/$id"
        params={{ id }}
        className="rounded-sm font-medium underline decoration-attn/40 underline-offset-3 outline-none hover:decoration-attn focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {name}
      </Link>
    </React.Fragment>
  ))
}

/**
 * The line under a setting, and what the setting of now breaks. The place of
 * the notice is always there, so a screen reader says a new one.
 */
function Lines({
  children,
  notice,
}: {
  children: React.ReactNode
  notice: React.ReactNode
}) {
  return (
    <>
      <span className="block">{children}</span>
      <span role="status" className="block text-attn">
        {notice !== null && (
          <span className="flex items-start gap-1.5 pt-0.5">
            <TriangleAlertIcon
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0"
            />
            <span className="min-w-0 text-pretty wrap-break-word">
              {notice}
            </span>
          </span>
        )}
      </span>
    </>
  )
}

function closeNotice({ tooClose }: BrokenLimits): React.ReactNode {
  if (tooClose.length === 0) return null
  return tooClose.length === 1 ? (
    <>
      <Names of={tooClose} /> runs more often than this. It keeps its times
      until you change its schedule.
    </>
  ) : (
    <>
      <Names of={tooClose} /> run more often than this. They keep their times
      until you change their schedules.
    </>
  )
}

function dayNotice(
  { tooMany }: BrokenLimits,
  { limits: { runsPerDay } }: AutomationSettings,
): React.ReactNode {
  if (tooMany.length === 0) return null
  const [has, its] = tooMany.length === 1 ? ["has", "Its"] : ["have", "Their"]
  return (
    <>
      <Names of={tooMany} /> {has} more times in a day than this. {its} times
      after the first {runsPerDay === 1 ? "run" : `${runsPerDay} runs`} of a day
      are skipped.
    </>
  )
}

function activeNotice(
  { over }: BrokenLimits,
  { limits: { active } }: AutomationSettings,
): React.ReactNode {
  if (over === 0) return null
  return `That is ${over} more than this. They all keep running. To start or resume another one, pause or delete ${over + 1} first, so that fewer than ${active} are active.`
}

function modeNotice(
  { tooWide }: BrokenLimits,
  provider: string,
): React.ReactNode {
  const own = tooWide.filter((one) => one.provider === provider)
  if (own.length === 0) return null
  return own.length === 1 ? (
    <>
      <Names of={own} /> has a wider mode than this. Its runs fail until you
      pick a narrower mode for it.
    </>
  ) : (
    <>
      <Names of={own} /> have a wider mode than this. Their runs fail until you
      pick a narrower mode for each one.
    </>
  )
}

const NOTHING: BrokenLimits = {
  tooClose: [],
  tooMany: [],
  over: 0,
  tooWide: [],
}

function notSaved(words: string) {
  toast.add({
    title: "The machine did not save the setting.",
    description: words,
    timeout: 8_000,
  })
}

/** Each machine has settings of its own, so the owner picks one first. */
export function AutomationsSection() {
  const machines = useAutomationMachines()
  const [picked, setPicked] = React.useState<string | null>(null)
  const machine = machines.find(({ key }) => key === picked) ?? machines[0]
  if (machine === undefined) {
    return (
      <p
        data-slot="automations-no-machine"
        className="text-ui leading-5 text-muted-foreground"
      >
        {NO_MACHINE}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-5">
      {machines.length > 1 && (
        <SettingRow
          data-setting="automation-machine"
          title="Machine"
          description="Each machine keeps its own automations and settings."
        >
          <ChoiceControl
            label="Machine"
            value={machine.key}
            choices={machines.map(({ key, name }) => ({
              value: key,
              label: name,
            }))}
            onChange={setPicked}
          />
        </SettingRow>
      )}
      <MachineSettings key={machine.key} machine={machine} />
    </div>
  )
}

function MachineSettings({ machine }: { machine: AutomationMachine }) {
  const { settings, automations, failed, retry, change } =
    useAutomationSettings(machine.key, notSaved)
  const now = useMinute()
  const broken = React.useMemo(
    () =>
      settings === undefined || automations === undefined
        ? NOTHING
        : brokenLimits(automations, settings, now),
    [automations, settings, now],
  )
  if (failed !== null) {
    return (
      <SettingRow
        data-slot="automation-settings-failed"
        title="The settings of automations did not load"
        description={
          <span role="alert" className="text-destructive">
            {failed}
          </span>
        }
      >
        <Button
          variant="outline"
          size="sm"
          data-command="retry-automation-settings"
          className={touch}
          onClick={retry}
        >
          Try again
        </Button>
      </SettingRow>
    )
  }
  const limits = settings?.limits
  return (
    <div
      data-slot="automations-section"
      aria-busy={settings === undefined || undefined}
      className="flex flex-col gap-5"
    >
      <SettingsGroup label="Limits" data-slot="automation-limits">
        <p className="pb-1.5 text-xs leading-4.5 text-pretty text-muted-foreground">
          Runs use your subscription. The first two limits hold for each
          automation. A reminder runs no model and has no limit.
        </p>
        <div className="flex flex-col">
          <SettingRow
            data-setting="automation-min-gap"
            title="Shortest time between runs"
            description={
              <Lines notice={closeNotice(broken)}>
                For runs at set times. A GitHub event does not wait for it.
              </Lines>
            }
          >
            <Pick
              label="Shortest time between runs"
              value={limits?.minGapMs}
              options={stepsWith(AUTOMATION_GAPS_MS, limits?.minGapMs ?? 0)}
              labelOf={gapLabel}
              onChange={(minGapMs) => change({ limits: { minGapMs } })}
            />
          </SettingRow>
          <SettingRow
            data-setting="automation-runs-per-day"
            title="Runs a day, at most"
            description={
              <Lines
                notice={
                  settings === undefined ? null : dayNotice(broken, settings)
                }
              >
                Times and GitHub events past this are skipped. For events, a day
                is the last 24h. An existing automation keeps a lower limit of
                its own.
              </Lines>
            }
          >
            <Pick
              label="Runs a day, at most"
              value={limits?.runsPerDay}
              options={stepsWith(RUNS_PER_DAY, limits?.runsPerDay ?? 1)}
              onChange={(runsPerDay) => change({ limits: { runsPerDay } })}
            />
          </SettingRow>
          <SettingRow
            data-setting="automation-active"
            title="Active automations, at most"
            description={
              <Lines
                notice={
                  settings === undefined ? null : activeNotice(broken, settings)
                }
              >
                {settings === undefined ? (
                  <Skeleton
                    render={<span />}
                    className="inline-block h-2.5 w-12"
                  />
                ) : (
                  <span className="num">
                    {automations === undefined
                      ? "The machine did not give the count."
                      : `${activeCount(automations)} active`}
                  </span>
                )}
              </Lines>
            }
          >
            <Pick
              label="Active automations, at most"
              value={limits?.active}
              options={stepsWith(ACTIVE, limits?.active ?? 1)}
              onChange={(active) => change({ limits: { active } })}
            />
          </SettingRow>
        </div>
      </SettingsGroup>
      <SettingsGroup
        label="Defaults for a new automation"
        data-slot="automation-defaults"
      >
        <SettingRow
          data-setting="automation-result"
          title="Where the result goes"
        >
          <Pick
            width="result"
            label="Where the result goes"
            value={settings?.defaults.result}
            options={RESULTS.map(({ value }) => value)}
            labelOf={(result) =>
              RESULTS.find(({ value }) => value === result)?.title ?? result
            }
            onChange={(result) => change({ defaults: { result } })}
          />
        </SettingRow>
        {rankedProviders.map((provider) => (
          <ModeRow
            key={provider}
            provider={provider}
            settings={settings}
            notice={modeNotice(broken, provider)}
            onChange={(mode) => change({ modes: { [provider]: mode } })}
          />
        ))}
        <SettingRow
          data-setting="automation-time-zone"
          title="Time zone"
          description="From this device. The form can change it."
        >
          <PlainValue>{zoneWords(ownZone())}</PlainValue>
        </SettingRow>
        <SettingRow
          data-setting="automation-quiet"
          title="Stay quiet when a run has nothing to report"
        >
          {settings === undefined ? (
            <SwitchSkeleton />
          ) : (
            <Switch
              aria-label="Stay quiet when a run has nothing to report"
              checked={settings.defaults.quiet}
              onCheckedChange={(quiet) => change({ defaults: { quiet } })}
            />
          )}
        </SettingRow>
        <SettingRow
          data-setting="automation-push"
          title="Alert when a run waits on you"
          description="An alert when it asks, then a push each day while it waits. Notifications turns alerts and push on for a device."
        >
          <PlainValue>Always</PlainValue>
        </SettingRow>
      </SettingsGroup>
    </div>
  )
}

/** The default mode of a provider. It is also the widest one it can have. */
function ModeRow({
  provider,
  settings,
  notice,
  onChange,
}: {
  provider: string
  settings: AutomationSettings | undefined
  notice: React.ReactNode
  onChange: (mode: string) => void
}) {
  const title = `Permission mode with ${providerLabelOf(provider)}`
  const mode =
    settings === undefined ? undefined : ownerModeOf(settings, provider)
  const modes = rankedModesOf(provider) ?? []
  return (
    <SettingRow
      data-setting={`automation-mode-${provider}`}
      title={title}
      description={
        <Lines notice={notice}>
          No automation can have a wider one.
          {/* The runner refuses this change from another device. */}
          {atDoor && " Change it in the app on that machine."}
        </Lines>
      }
    >
      {atDoor && mode !== undefined ? (
        <PlainValue>{modeName(mode)}</PlainValue>
      ) : (
        <Pick
          width="mode"
          label={title}
          value={mode}
          options={
            mode === undefined || modes.includes(mode)
              ? modes
              : [mode, ...modes]
          }
          labelOf={modeName}
          onChange={onChange}
        />
      )}
    </SettingRow>
  )
}
