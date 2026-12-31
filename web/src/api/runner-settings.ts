// The runner settings of the window (desktop shell spec 5.14, issue 10, and
// tools for threads spec 5.11): the This Mac group and the repository page
// read and write the settings path of the runner. The shell reads it
// through the bridge, and a dev build in the browser reads the fake source
// as its runner. A page at a door gets no path: these settings are of the
// machine that the app runs on.
import {
  noRunnerSettingsPath,
  runnerSettingsPath,
  type RunnerRequest,
  type RunnerSettingsPath,
} from "@jrnxf/tiller/chat/client"
import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  type RunnerSettings,
  type RunnerSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"
import { sendTo } from "@shared/machine/send-to"
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import * as React from "react"

import { HOME, otherMachines } from "./other-machines"
import { FAKE_BASE, fakeSource, toBridge } from "./thread-sources"
import { shell } from "@/lib/shell"

/**
 * The window reads a runner of this Mac: the shell does, and a dev build in
 * the browser reads the fake source as one. A page at a door hides
 * the This Mac group (spec 5.14).
 */
export const readsMacRunner: boolean =
  shell !== undefined || import.meta.env.DEV

/** Sends a request to the runner, with the `Protocol-Version` header. */
export function runnerRequest(
  send: (request: Request) => Promise<Response>,
): RunnerRequest {
  return (path, init = {}) => {
    const headers = new Headers(init.headers)
    headers.set(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION))
    return send(new Request(new URL(path, FAKE_BASE), { ...init, headers }))
  }
}

export const appRunnerSettingsPath: RunnerSettingsPath = shell
  ? runnerSettingsPath(runnerRequest(toBridge))
  : import.meta.env.DEV
    ? runnerSettingsPath(
        runnerRequest(async (request) => (await fakeSource()).fetch(request)),
      )
    : noRunnerSettingsPath

/**
 * The settings path of a machine, by the key of its source. Only the Mac app
 * reaches the socket of a machine that the owner added over SSH.
 */
function settingsPathOf(machine: string): RunnerSettingsPath {
  if (machine === HOME) return appRunnerSettingsPath
  const other = shell === undefined ? null : otherMachines.at(machine)
  return other === null
    ? noRunnerSettingsPath
    : runnerSettingsPath(runnerRequest(sendTo(other.origin, other.fetch)))
}

export function runnerSettingsQuery(path: RunnerSettingsPath, machine = HOME) {
  return queryOptions({
    queryKey: ["runner-settings", machine],
    queryFn: () => path.read(),
  })
}

/**
 * Sends a patch to the runner. It sends nothing to a runner with no settings
 * path, or before the first read. The screen then shows what the runner
 * answers, not what it asked for.
 */
export async function changeRunnerSettings(
  client: QueryClient,
  path: RunnerSettingsPath,
  patch: RunnerSettingsPatch,
  machine = HOME,
): Promise<void> {
  const { queryKey } = runnerSettingsQuery(path, machine)
  const held = client.getQueryData(queryKey)
  if (held === undefined || held === null) return
  // A read that runs now could land after the write, with the old values.
  await client.cancelQueries({ queryKey })
  client.setQueryData(queryKey, await path.write(patch))
}

export type RunnerSettingsView = {
  /**
   * Undefined while the first read runs. Null: the runner has no settings
   * path. A field that the answer leaves out is one the runner does not have.
   */
  values: RunnerSettings | null | undefined
  /**
   * The read failed and gave nothing yet: a 5xx, no answer, or a body that
   * is not the settings. The rows then show an error line, not a skeleton.
   */
  failed: boolean
  /** Reads the settings again. */
  retry(): void
  /**
   * Sends a change. It rejects when the runner does not save it, so a
   * screen takes `useSavedRunnerSettings` of `mac-settings.tsx`, which
   * shows the toast.
   */
  change(patch: RunnerSettingsPatch): Promise<void>
}

/**
 * The settings of a runner, for the screens: the one of the app, or the one of
 * a machine that the owner added over SSH.
 */
export function useRunnerSettings(machine = HOME): RunnerSettingsView {
  const client = useQueryClient()
  const { data, errorUpdatedAt, refetch } = useQuery({
    ...runnerSettingsQuery(settingsPathOf(machine), machine),
    enabled: readsMacRunner,
  })
  const retry = React.useCallback(() => {
    void refetch()
  }, [refetch])
  const change = React.useCallback(
    (patch: RunnerSettingsPatch) =>
      changeRunnerSettings(client, settingsPathOf(machine), patch, machine),
    [client, machine],
  )
  // A refetch with no data sets the status back to pending, so `isError`
  // goes false while a retry runs, and the rows would swap the error line
  // for a skeleton and back. `errorUpdatedAt` stays set.
  return {
    values: data,
    failed: data === undefined && errorUpdatedAt > 0,
    retry,
    change,
  }
}
