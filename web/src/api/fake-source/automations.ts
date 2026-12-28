// The automations of the fake runner: `/v1/automations`, as
// `runner/server/automation-paths.ts` serves it. It keeps none, so the
// Automations page of a dev build shows its first screen.
import { defaultLimits } from "@shared/automations/limits"

import { problem, type FakeModule } from "./http"

import type { AutomationSettings } from "@jrnxf/tiller/chat/protocol"

const settings: AutomationSettings = {
  limits: defaultLimits,
  defaults: { result: "fresh_session", quiet: true },
  modes: {},
}

export const automationsModule: FakeModule = {
  name: "automations",
  handle(request, url) {
    if (!/^\/v1\/automations(\/|$)/.test(url.pathname)) return null
    if (request.method === "GET" && url.pathname === "/v1/automations") {
      return Response.json({ automations: [] })
    }
    if (
      request.method === "GET" &&
      url.pathname === "/v1/automations/settings"
    ) {
      return Response.json(settings)
    }
    return problem(404, "not_found", "The fake runner keeps no automation.")
  },
}
