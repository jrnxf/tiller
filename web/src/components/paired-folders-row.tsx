// The switch that lets a paired phone or browser add and trust a folder (runner
// spec 5.11, decision 0026). Each runner keeps its own, off at first. Only the
// socket of the machine changes it, so only the Mac app shows this row.
import { DEFAULT_RUNNER_SETTINGS } from "@jrnxf/tiller/chat/client"

import {
  NEEDS_NEWER_RUNNER,
  RunnerSettingsFailed,
  useSavedRunnerSettings,
} from "@/components/mac-settings"
import { SettingRow, SwitchSkeleton } from "@/components/settings-row"
import { Switch } from "@/components/ui/switch"

/** The name of the switch. The door and a browser say it too. */
export const PAIRED_FOLDERS = "Paired devices may add folders"

export function PairedFoldersRow({
  machine,
  name = "this Mac",
}: {
  /** The key of the source of a machine over SSH. Without it: this Mac. */
  machine?: string
  /** The machine in a sentence. */
  name?: string
}) {
  const { values, failed, retry, change } = useSavedRunnerSettings(machine)
  if (failed) return <RunnerSettingsFailed retry={retry} />
  const loading = values === undefined
  const on = values?.pairedDevicesAddFolders
  return (
    <SettingRow
      data-slot="paired-devices-add-folders"
      title={PAIRED_FOLDERS}
      description={
        !loading && on === undefined
          ? NEEDS_NEWER_RUNNER
          : `A phone or a browser can add and trust a folder on ${name}.`
      }
    >
      {loading ? (
        <SwitchSkeleton />
      ) : (
        <Switch
          aria-label={PAIRED_FOLDERS}
          checked={on ?? DEFAULT_RUNNER_SETTINGS.pairedDevicesAddFolders}
          disabled={on === undefined}
          onCheckedChange={(next) => change({ pairedDevicesAddFolders: next })}
        />
      )}
    </SettingRow>
  )
}
