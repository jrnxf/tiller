// The repository detail of the settings dialog (desktop shell spec 5.14,
// issue 10, items 3, 6 and 7, and settings dialog spec 4): where the new threads of one repository run,
// its override of "resume a cut turn", and the default mode of its new
// threads. A folder with no repository has no detail: its new threads follow
// "Where a new thread runs" and the default mode of the provider.
import {
  CLAUDE_PROVIDER,
  modeName,
  repositoryMode,
  runsOnChoices,
  withRepositorySettings,
  type RepositorySettings,
} from "@jrnxf/tiller/chat/client"

import {
  HOST_SPEAKS,
  RUNS_ON_LABELS,
  appSettings,
  useAppSettings,
} from "@/api/new-thread-ports"
import { useOwnMachine } from "@/api/own-machine"
import { readsMacRunner } from "@/api/runner-settings"
import {
  NEEDS_NEWER_RUNNER,
  RunnerSettingsFailed,
  useSavedRunnerSettings,
} from "@/components/mac-settings"
import { useRunnerView } from "@/components/runner-state"
import {
  ChoiceControl,
  ChoiceSkeleton,
  PlainValue,
  SettingRow,
  SettingsGroup,
  type Choice,
} from "@/components/settings-row"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const DEFAULT = "default-of-app"

function change(repository: string, next: RepositorySettings) {
  appSettings.write(
    withRepositorySettings(appSettings.read(), repository, next),
  )
}

function RunsOnRow({ repository }: { repository: string }) {
  const settings = useAppSettings()
  const machine = useOwnMachine()
  const own = settings.repositories[repository]?.runsOn
  const choices: Choice<string>[] = [
    { value: DEFAULT, label: "Use the default" },
    ...runsOnChoices(HOST_SPEAKS).map((value) => ({
      value,
      label: RUNS_ON_LABELS[value],
    })),
  ]
  // A "Host" kept from before reads as This Mac while no host runner speaks
  // the protocol, as the place chip does.
  const value =
    own === undefined ? DEFAULT : own === "host" && !HOST_SPEAKS ? "mac" : own
  // While no host runner speaks the protocol, each choice means This Mac.
  if (!HOST_SPEAKS) {
    return (
      <SettingRow
        data-slot="repository-runs-on"
        title="New threads run on"
        description="The host runs no threads yet."
      >
        <PlainValue>{machine.label}</PlainValue>
      </SettingRow>
    )
  }
  return (
    <SettingRow
      data-slot="repository-runs-on"
      title="New threads run on"
      description={`The default: ${RUNS_ON_LABELS[settings.newThreadRunsOn]}, from Settings.`}
    >
      <ChoiceControl
        label="New threads run on"
        value={value}
        choices={choices}
        onChange={(picked) =>
          change(repository, {
            runsOn: picked === "mac" || picked === "host" ? picked : undefined,
          })
        }
      />
    </SettingRow>
  )
}

const resumeChoices: readonly Choice<"default" | "on" | "off">[] = [
  { value: "default", label: "Use the default" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
]

/**
 * The override of "resume a cut turn" for the repository, which the runner
 * keeps by its `owner/name` (runner spec 5.5).
 */
function ResumeRow({ repository }: { repository: string }) {
  const view = useRunnerView()
  const { values, failed, retry, change } = useSavedRunnerSettings()
  // The browser app has no runner, and a runner that does not answer gives
  // no settings (spec 5.14).
  if (!readsMacRunner || view.state !== "ok") return null
  if (failed) return <RunnerSettingsFailed retry={retry} />
  // The runner keys each override by the name in lowercase, as GitHub
  // names do not depend on case.
  const key = repository.trim().toLowerCase()
  // A runner that leaves out the default keeps no override either (rule 7).
  const needs = values !== undefined && values?.resumeCutTurn === undefined
  const own = values?.repositories?.[key]?.resumeCutTurn
  const value = own === undefined ? "default" : own ? "on" : "off"
  return (
    <SettingRow
      data-slot="repository-resume"
      title="Resume a cut turn after a restart"
      description={
        needs
          ? NEEDS_NEWER_RUNNER
          : `The default: ${(values?.resumeCutTurn ?? true) ? "On" : "Off"}, from Settings.`
      }
    >
      {values === undefined ? (
        <ChoiceSkeleton className="w-49" />
      ) : (
        <ChoiceControl
          label="Resume a cut turn after a restart"
          value={value}
          choices={resumeChoices}
          disabled={needs}
          onChange={(picked) =>
            change({
              repositories: {
                [key]: {
                  resumeCutTurn: picked === "default" ? null : picked === "on",
                },
              },
            })
          }
        />
      )}
    </SettingRow>
  )
}

function ModeRow({ repository }: { repository: string }) {
  const settings = useAppSettings()
  const own = repositoryMode(settings, repository, CLAUDE_PROVIDER)
  const providerDefault = `The default of the provider (${modeName(CLAUDE_PROVIDER.defaultMode)})`
  const label = (value: string) =>
    value === DEFAULT ? providerDefault : modeName(value)
  return (
    <SettingRow
      data-slot="repository-mode"
      title="Default mode for new threads"
      description="You can change it for each thread."
    >
      <Select
        value={own ?? DEFAULT}
        onValueChange={(next) => {
          if (typeof next !== "string") return
          change(repository, { mode: next === DEFAULT ? undefined : next })
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label="Default mode for new threads"
          className="max-w-72 min-w-0"
        >
          <SelectValue>{(picked: string) => label(picked)}</SelectValue>
        </SelectTrigger>
        <SelectContent width="content" align="end">
          <SelectItem value={DEFAULT}>{providerDefault}</SelectItem>
          {CLAUDE_PROVIDER.modes.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  )
}

/**
 * The settings of one repository, by its `owner/name`: the body of its
 * detail in the settings dialog (settings dialog spec 4).
 */
export function RepositorySettingsGroups({
  repository,
}: {
  repository: string
}) {
  return (
    <SettingsGroup label="New threads" data-slot="repository-new-threads">
      <RunsOnRow repository={repository} />
      <ModeRow repository={repository} />
      <ResumeRow repository={repository} />
    </SettingsGroup>
  )
}
