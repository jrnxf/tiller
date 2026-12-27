import { z } from "zod"

import { RunRejectedError } from "../../runs/executor"
import {
  createScheduleControls,
  ScheduleControlError,
  type MissedView,
  type ScheduleView,
} from "../../triggers/controls"
import { parseBody, readBody } from "../request"
import { HttpError, json, type Route } from "../router"
import { toApiRun } from "./runs"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type { Executor } from "../../runs/executor"
import type {
  ApiMissedSlot,
  ApiSchedule,
  ScheduleControlResponse,
  ScheduleResponse,
  ScheduleRunResponse,
} from "../api-types"

const unskipBody = z.object({ slot: z.string().min(1).max(200) })

function toApiSlot(value: { at: number; key: string }) {
  return { at: new Date(value.at).toISOString(), key: value.key }
}

function toApiSchedule(view: ScheduleView): ApiSchedule {
  return {
    id: view.id,
    agentId: view.agentId,
    cron: view.cron,
    timeZone: view.timeZone,
    words: view.words,
    catchUp: view.catchUp,
    catchUpMs: view.catchUpMs,
    paused: view.paused,
    ...(view.broken && { broken: view.broken }),
    next: view.next
      ? { ...toApiSlot(view.next), skipped: view.next.skipped }
      : null,
    nextRun: view.nextRun ? toApiSlot(view.nextRun) : null,
  }
}

function toApiMissed(entry: MissedView): ApiMissedSlot {
  switch (entry.kind) {
    case "not_run":
      return {
        kind: "not_run",
        agentId: entry.agentId,
        slotCount: entry.slotCount,
        firstSlot: entry.firstSlot,
        lastSlot: entry.lastSlot,
        downFrom: entry.from.toISOString(),
        downTo: entry.to.toISOString(),
      }
    case "ran_late":
      return {
        kind: "ran_late",
        agentId: entry.agentId,
        slot: entry.slot,
        slotAt: entry.slotAt.toISOString(),
        runId: entry.runId,
        runNumber: entry.runNumber,
        startedAt: entry.startedAt.toISOString(),
      }
    case "skipped":
      return {
        kind: "skipped",
        agentId: entry.agentId,
        slot: entry.slot,
        slotAt: entry.slotAt.toISOString(),
        skippedAt: entry.skippedAt.toISOString(),
      }
  }
}

function toHttpError(error: unknown): unknown {
  if (error instanceof ScheduleControlError) {
    return error.reason === "not_found"
      ? new HttpError(404, "not_found", error.message)
      : new HttpError(409, "conflict", error.message)
  }
  if (error instanceof RunRejectedError) {
    return error.reason === "closed" || error.reason === "unavailable"
      ? new HttpError(503, "unavailable", error.message)
      : new HttpError(409, "conflict", error.message)
  }
  return error
}

// The handler of one control: it runs the control on the schedule of the
// path, and answers with the schedule after it.
function act(run: (id: string) => Promise<ScheduleView>): Route["handler"] {
  return async ({ params }) => {
    try {
      const body: ScheduleControlResponse = {
        schedule: toApiSchedule(await run(params.id ?? "")),
      }
      return json(body)
    } catch (error) {
      throw toHttpError(error)
    }
  }
}

// GET /api/schedule and the controls of one schedule (spec 7). The Origin
// and Content-Type checks of every POST are in guards.ts.
export function scheduleRoutes(deps: {
  db: Db
  registry: Registry
  executor: Pick<Executor, "submit">
  now?: () => Date
}): Route[] {
  const controls = createScheduleControls(deps)

  return [
    {
      method: "GET",
      path: "/api/schedule",
      handler: async () => {
        const overview = await controls.overview()
        const body: ScheduleResponse = {
          now: overview.now.toISOString(),
          schedules: overview.schedules.map(toApiSchedule),
          unscheduled: overview.unscheduled,
          missed: overview.missed.map(toApiMissed),
        }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/schedule/:id/pause",
      handler: act((id) => controls.pause(id)),
    },
    {
      method: "POST",
      path: "/api/schedule/:id/resume",
      handler: act((id) => controls.resume(id)),
    },
    {
      method: "POST",
      path: "/api/schedule/:id/skip",
      handler: act((id) => controls.skip(id)),
    },
    {
      method: "DELETE",
      path: "/api/schedule/:id/skip",
      handler: async (context) => {
        const { slot } = parseBody(unskipBody, await readBody(context.request))
        return act((id) => controls.unskip(id, slot))(context)
      },
    },
    {
      method: "POST",
      path: "/api/schedule/:id/run",
      handler: async ({ params }) => {
        try {
          const run = await controls.runNow(params.id ?? "")
          const body: ScheduleRunResponse = { run: toApiRun(run) }
          return json(body, { status: 201 })
        } catch (error) {
          throw toHttpError(error)
        }
      },
    },
  ]
}
