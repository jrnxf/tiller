// The runners of the hub for Machines (hub copy spec 5.9 and 5.12):
//
// - `GET /v1/runners`: each runner that ever opened a line, with its line,
//   its last `machine` frame, the count of its copies and of its waiting
//   commands, the threads of those commands, and whether the owner removed
//   it. The list names the highest version of the hub, for "Update this
//   Mac" (spec 5.4).
// - `DELETE /v1/runners/:id/copy`: the owner's "Delete its threads from the
//   hub". It deletes only the copy of a removed runner. A runner that is not
//   removed, or that paired again, answers 409: the copy of a paired runner
//   follows its log, and a delete would only drop what the next line sends
//   again.
// - `GET /v1/runners/:id/new-thread`: what a new thread on the runner can
//   take (protocol spec 5.28), which only the runner knows.
//
// The guard lets only a device credential reach these paths: they have no
// runner mark.

import {
  type HubRunner,
  type HubRunnerList,
  lineMachineSchema,
} from "@jrnxf/tiller/chat/protocol"

import { deleteRunnerCopy } from "../../db/copy"
import { readHubRunners } from "../../db/hub-line"
import { HttpError, json, type Route } from "../router"

import type { Db } from "../../db/pool"
import type { LineServer } from "../../hub/line"

const noStore = { "cache-control": "no-store" }

export function hubRunnerRoutes(deps: {
  db: Db
  line: Pick<LineServer, "askNewThread" | "bus" | "isOpen" | "versions">
}): Route[] {
  const { db, line } = deps
  return [
    {
      method: "GET",
      path: "/v1/runners",
      handler: async () => {
        const rows = await readHubRunners(db)
        const runners = rows.map((row): HubRunner => {
          const machine = lineMachineSchema.safeParse(row.machine)
          return {
            id: row.id,
            name: row.name,
            version: row.version,
            open: line.isOpen(row.id),
            heardAt: row.heardAt.getTime(),
            removed: row.removed,
            threads: row.threads,
            waiting: row.waiting,
            waitingThreads: row.waitingThreads,
            waitingThreadsMore: row.waitingThreadsMore,
            machine: machine.success ? machine.data : null,
          }
        })
        const body: HubRunnerList = { runners, version: line.versions.max }
        return json(body, { headers: noStore })
      },
    },
    {
      method: "GET",
      path: "/v1/runners/:id/new-thread",
      handler: async (context) =>
        json(await line.askNewThread(context.params.id ?? ""), {
          headers: noStore,
        }),
    },
    {
      // The id is the runner id, which is text, so no uuid check: the query
      // takes it as a value.
      method: "DELETE",
      path: "/v1/runners/:id/copy",
      handler: async (context) => {
        const runner = context.params.id ?? ""
        const result = await deleteRunnerCopy(db, runner)
        switch (result.kind) {
          case "unknown":
            throw new HttpError(404, "not_found", "No runner has this id.")
          case "not_removed":
            throw new HttpError(
              409,
              "runner_not_removed",
              "Remove this Mac from the hub before you delete its threads.",
            )
          case "deleted":
            for (const thread of result.threads) line.bus.publish(thread)
            return new Response(null, { status: 204, headers: noStore })
        }
      },
    },
  ]
}
