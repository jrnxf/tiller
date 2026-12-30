// The settings path of the fake runner (tools for threads spec 5.11):
// `GET` and `PATCH /v1/settings`, as `runner/server/server.ts` serves them.
// The settings live in the memory of the source, as the store does.
import {
  applySettingsPatch,
  DEFAULT_RUNNER_SETTINGS,
} from "@jrnxf/tiller/chat/client"
import {
  runnerSettingsPatchSchema,
  type RunnerSettings,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"

import type { FakeStore } from "./store"

const held = new WeakMap<FakeStore, Required<RunnerSettings>>()

async function patched(request: Request, store: FakeStore): Promise<Response> {
  const patch = runnerSettingsPatchSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!patch.success) {
    return problem(400, "settings_invalid", "The body is not a settings patch.")
  }
  const next = applySettingsPatch(settingsOf(store), patch.data)
  held.set(store, next)
  return Response.json(next)
}

function settingsOf(store: FakeStore): Required<RunnerSettings> {
  return held.get(store) ?? DEFAULT_RUNNER_SETTINGS
}

export const settingsModule: FakeModule = {
  name: "settings",
  handle(request, url, store) {
    if (url.pathname !== "/v1/settings") return null
    if (request.method === "GET") return Response.json(settingsOf(store))
    if (request.method === "PATCH") return patched(request, store)
    return null
  },
}
