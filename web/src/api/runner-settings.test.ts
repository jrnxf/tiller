import {
  applySettingsPatch,
  DEFAULT_RUNNER_SETTINGS,
  type RunnerSettingsPath,
} from "@jrnxf/tiller/chat/client"
import { QueryClient } from "@tanstack/react-query"
import { expect, test } from "bun:test"

import { changeRunnerSettings, runnerSettingsQuery } from "./runner-settings"

import type {
  RunnerSettings,
  RunnerSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"

/** A runner with a settings path, or with none (`path: false`). */
function runner({ path = true } = {}) {
  let values: Required<RunnerSettings> = DEFAULT_RUNNER_SETTINGS
  const writes: RunnerSettingsPatch[] = []
  const port: RunnerSettingsPath = {
    read: () => Promise.resolve(path ? values : null),
    write(patch) {
      writes.push(patch)
      values = applySettingsPatch(values, patch)
      return Promise.resolve(values)
    },
  }
  return { port, writes }
}

// Issue 10, test 1: "a runner setting changes on screen but not on the
// runner". The screen must show what the runner holds, so a reload (a new
// read) shows the change too.
test("a keep-awake change writes one change, and a reload reads it", async () => {
  const { port, writes } = runner()
  const client = new QueryClient()
  await client.fetchQuery(runnerSettingsQuery(port))
  await changeRunnerSettings(client, port, { keepAwake: "battery" })
  expect(writes).toEqual([{ keepAwake: "battery" }])
  expect(
    client.getQueryData(runnerSettingsQuery(port).queryKey)?.keepAwake,
  ).toBe("battery")

  const reloaded = new QueryClient()
  const read = await reloaded.fetchQuery(runnerSettingsQuery(port))
  expect(read?.keepAwake).toBe("battery")
})

// An older runner has no settings path: the This Mac group reads "Needs a
// newer runner" and must send nothing.
test("a runner with no settings path gets no write", async () => {
  const { port, writes } = runner({ path: false })
  const client = new QueryClient()
  expect(await client.fetchQuery(runnerSettingsQuery(port))).toBeNull()
  await changeRunnerSettings(client, port, { keepAwake: "battery" })
  await changeRunnerSettings(client, port, {
    repositories: { "example/app": { resumeCutTurn: false } },
  })
  expect(writes).toEqual([])
})
