// The numbers of a machine (`GET /v1/machine`, thread protocol spec 5.31), for
// its card in Settings, Machines.
import { queryOptions } from "@tanstack/react-query"

import { machineClient } from "./protocol-source"

/**
 * The time between two reads. The kernel makes a new load average each 5s, so
 * a faster read shows the same load. One read costs the runner about 0.4ms on
 * Linux, and one round trip on the connection that the app keeps.
 */
const READ_EVERY_MS = 5_000

/**
 * The numbers of a machine, by the key of its source. Null: its runner is too
 * old to say. TanStack Query stops the interval while the window is hidden, and
 * when no card reads it.
 */
export const machineNumbersAt = (key: string) =>
  queryOptions({
    queryKey: ["protocol", "machine", key],
    queryFn: async ({ signal }) => {
      const client = await machineClient(key)
      // The connection can come up just before the page knows its machine. The
      // next try finds it.
      if (client === null) throw new Error("This page has no such machine yet.")
      return client.machine(signal)
    },
    refetchInterval: ({ state }) =>
      state.data === null ? false : READ_EVERY_MS,
    // A card that opens later starts again: old numbers say nothing.
    gcTime: READ_EVERY_MS,
  })
