import { readMachine, type MachineDeps } from "../../machine/health"
import { json, type Route } from "../router"

import type { MachineResponse } from "../api-types"

// GET /api/machine (spec 7): the host, Postgres and the samples of
// the last 24 hours. It reads the host at each request, so the cards show
// now, and the sparklines come from the stored samples. The state of the
// puller of the relay comes with it (M2 spec, the Relay card decision).
export function machineRoutes(deps: MachineDeps): Route[] {
  return [
    {
      method: "GET",
      path: "/api/machine",
      handler: async () => {
        const body: MachineResponse = await readMachine(deps)
        return json(body)
      },
    },
  ]
}
