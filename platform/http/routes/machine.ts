import { readMachine, type MachineDeps } from "../../machine/health"
import { json, type Route } from "../router"

import type { MachineResponse } from "../api-types"

// GET /api/machine (spec 7): the host, Postgres, the runs and the samples of
// the last 24 hours. It reads the host at each request, so the cards show
// now, and the sparklines come from the stored samples. The state of the
// puller of the relay comes with it (M2 spec, the Relay card decision).
export function machineRoutes(deps: MachineDeps): Route[] {
  return [
    {
      method: "GET",
      path: "/api/machine",
      // A tool of an agent reads the host with the token of the service
      // (guards.ts). It is a read, and it holds no secret.
      acceptsRunsToken: true,
      handler: async () => {
        const body: MachineResponse = await readMachine(deps)
        return json(body)
      },
    },
  ]
}
