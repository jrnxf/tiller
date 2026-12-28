// The Macs that the hub knows, for the new thread page of a browser on a hub.
// It goes with the hub.
import { hubRunnerListSchema } from "@jrnxf/tiller/chat/protocol"
import { queryOptions } from "@tanstack/react-query"

import { createClient } from "./client"
import { hubBase } from "./protocol-source"

const hub = createClient(async (path, init) => {
  const base = await hubBase()
  if (base === null) throw new Error("This app has no hub.")
  return fetch(`${base}${path}`, init)
})

export const hubRunnersQuery = queryOptions({
  queryKey: ["hub", "runners"],
  queryFn: async ({ signal }) =>
    hubRunnerListSchema.parse(await hub.get("/v1/runners", signal)).runners,
})

/** The page follows which Mac is online. */
export const RUNNERS_POLL_MS = 15_000
