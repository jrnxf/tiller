// The fields of a run that its row does not hold (M4 8): what is left of its
// workspace, the attachments of its first message (interactive session spec
// 5.5), and the start form that it offers (M4 6.14). The lists and the detail
// of the runs fill them, with one query each for a page of runs. A first run
// shows the title of its thread (needs-you sidebar, issue 05). Only a failed
// run gets a Podman measure of its volume.

import pLimit from "p-limit"

import { overDiskLimit } from "../../controls/retry"
import { firstMessageAttachments } from "../../db/attachments"
import { handoffTakers, type HandoffTaker } from "../../db/handoffs"
import { getModelPicks, type StoredModelPick } from "../../db/model-picks"
import { lastSandboxStates, type RunRecord } from "../../db/runs"
import { threadTitles } from "../../db/thread-titles"
import { getWorkspaces, type RunWorkspace } from "../../db/workspaces"
import { profileOfRow, runRepository } from "../../profile/run"
import { remember } from "../../remember"
import { handoffOfferState } from "../../runs/handoff-offer"
import { isTerminalState } from "../../runs/lifecycle"
import { MEASURE_LIMIT_MS, SandboxError, type Sandbox } from "../../sandbox"
import { toApiAttachment } from "./run-attachments"
import { toApiCause, toApiRun } from "./runs"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type { Executor } from "../../runs/executor"
import type {
  ApiPullRequest,
  ApiRun,
  ApiRunHandoff,
  ApiRunWorkspace,
} from "../api-types"

// The volume of an ended run does not change, so its size is read once in
// this time, and not at each load of a list.
const SIZE_MS = 5 * 60_000
// One measure runs Podman commands, and one of them reads each file of a
// volume. A list can hold many failed runs, so only this many run at one time.
const MEASURES_AT_ONCE = 4
// The longest time that a screen waits for the measures. A run with no answer
// by then offers its retry, and the measure goes on for the next load.
const LIST_WAIT_MS = 5_000

// The router's pick of a run, with its reason (model pick spec 10).
function runPick(
  run: RunRecord,
  picks: ReadonlyMap<string, StoredModelPick>,
): ApiRun["modelPick"] {
  const pick = run.modelPickId === null ? undefined : picks.get(run.modelPickId)
  if (pick === undefined) return null
  return {
    reason: pick.reason,
    router: pick.routerModel,
    fallback: pick.fallback,
    overridden: pick.overridden,
  }
}

export type RunExtrasDeps = {
  registry: Pick<Registry, "getAgent" | "missingEnv">
  db: Db
  /** The hold of a queued or waiting run. With none, a run has no hold. */
  executor?: Pick<Executor, "hold">
  /** With none, the size of a volume is not checked. */
  sandbox?: Sandbox
  /** Default: `LIST_WAIT_MS`. */
  listWaitMs?: number
}

/**
 * The start form that a passed run offers, filled in (M4 6.14), or null.
 * The definition of the run's agent names the target, so the model can only
 * give the task and the repository. The form shows only when the target can
 * take the run now: it is a loaded agent, it is not broken, its manual
 * trigger takes text, and a target with a workspace works on the repository
 * that the result names. The registry is read at each load, so an agent file
 * that changes moves the button with it.
 */
export function handoffOf(
  run: RunRecord,
  registry: Pick<Registry, "getAgent" | "missingEnv">,
  // The first run that took the offer, and the time of the read. With
  // neither, the offer reads as open.
  taken?: { taker: HandoffTaker | undefined; nowMs: number },
): ApiRunHandoff | null {
  if (run.state !== "succeeded" || run.handoff === null) return null
  const offer = registry.getAgent(run.agentId)?.handoff
  if (offer === undefined) return null
  const target = registry.getAgent(offer.agent)
  if (target === undefined) return null
  if ((registry.missingEnv?.(target.id) ?? []).length > 0) return null
  // The start route reads the first manual trigger, so the check does too.
  const manual = target.triggers.find((trigger) => trigger.kind === "manual")
  if (manual?.kind !== "manual" || manual.input === undefined) return null
  // A target with a workspace works on the repository that the result names
  // (M4 6.15). A target with a fixed repository takes that one only.
  const named = run.handoff.repository ?? null
  let repository: string | null = null
  if (target.workspace !== undefined) {
    const fixed = target.workspace.repository
    if (named === null) return null
    if (fixed !== undefined && named.toLowerCase() !== fixed.toLowerCase()) {
      return null
    }
    repository = fixed ?? named
  }
  const taker = taken?.taker
  return {
    agentId: target.id,
    label: offer.label,
    repository,
    task: run.handoff.task,
    state:
      taken === undefined
        ? "open"
        : handoffOfferState(run, taker !== undefined, taken.nowMs),
    takenBy: taker ?? null,
  }
}

/** Turns run rows into API runs with their workspace and their hand-off. */
export type RunExtras = (runs: readonly RunRecord[]) => Promise<ApiRun[]>

/** The pull request of the chat that the workspace row records. */
function pullRequestOf(row: RunWorkspace): ApiPullRequest | null {
  if (row.pullRequest === null || row.repository === null) return null
  return {
    number: row.pullRequest,
    url: `https://github.com/${row.repository}/pull/${row.pullRequest}`,
    branch: row.branch,
  }
}

export function createRunExtras(deps: RunExtrasDeps): RunExtras {
  const { registry, db, sandbox } = deps
  // All requests share the limit.
  const inTurn = pLimit(MEASURES_AT_ONCE)
  // `gone` for a volume that Podman does not have.
  const measure = async (runId: string) => {
    if (sandbox === undefined) return null
    try {
      return await sandbox.volumeBytes(runId, {
        timeLimitMs: MEASURE_LIMIT_MS,
      })
    } catch (error) {
      if (error instanceof SandboxError && error.code === "no_sandbox") {
        return "gone" as const
      }
      throw error
    }
  }
  const volumeBytes = remember(
    (runId: string) => inTurn(measure, runId),
    SIZE_MS,
  )
  // The measures with no answer yet that a request waited for until its
  // `late`. A later request does not wait for one again, so a hung Podman or a long queue costs one
  // wait, not one for each request.
  const waitedFor = new WeakSet<Promise<unknown>>()

  // Only a failed run has a retry, so only its volume is measured. A Podman
  // error, or no answer before `late`, is no answer: the retry then shows,
  // and the API has the last word.
  async function copyOf(
    run: RunRecord,
    row: RunWorkspace,
    late: Promise<null>,
    diskGbOf: (repository: string | null) => Promise<number | null>,
  ): Promise<ApiRunWorkspace["copy"]> {
    if (row.state === "removed") return "gone"
    if (run.state !== "failed") return "ok"
    const read = volumeBytes(run.id)
    if (waitedFor.has(read)) return "ok"
    const answer = await Promise.race([
      read.then(
        (bytes) => ({ bytes }),
        () => ({ bytes: null }),
      ),
      late,
    ])
    if (answer === null) {
      // Until its answer comes. Then the next request reads that.
      waitedFor.add(read)
      const settled = () => waitedFor.delete(read)
      read.then(settled, settled)
      return "ok"
    }
    const { bytes } = answer
    if (bytes === "gone") return "gone"
    const workspace = registry.getAgent(run.agentId)?.workspace
    if (bytes === null || workspace === undefined) return "ok"
    // The copy goes to a new run, with the current approved profile of the
    // repository (run profile spec 3.3).
    const diskGb = await diskGbOf(
      runRepository(row, workspace.repository, run.repository),
    )
    if (diskGb === null) return "ok"
    return overDiskLimit(bytes, diskGb) ? "over_limit" : "ok"
  }

  return async (runs) => {
    const ids = runs.map((run) => run.id)
    const rows = await getWorkspaces(db, ids)
    const attached = await firstMessageAttachments(db, ids)
    const picks = await getModelPicks(
      db,
      runs.flatMap((run) =>
        run.modelPickId === null ? [] : [run.modelPickId],
      ),
    )
    // The container of a run goes at its end, so only a live workspace has
    // one to show.
    // The runs that took an offer of this list (findings spec 5.9).
    const takers = await handoffTakers(
      db,
      runs.flatMap((run) =>
        run.state === "succeeded" && run.handoff !== null ? [run.id] : [],
      ),
    )
    // A first run names its thread, so it shows the title of the thread.
    const titles = await threadTitles(
      db,
      runs.flatMap((run) => (run.id === run.chain ? [run.id] : [])),
    )
    const nowMs = Date.now()
    const containers = await lastSandboxStates(
      db,
      [...rows.values()]
        .filter((row) => row.state === "live")
        .map((row) => row.runId),
    )
    // The disk limit of a copy, read once for each repository of the list.
    // A failed read is no answer: the retry shows, and the API has the last
    // word.
    const disks = new Map<string | null, Promise<number | null>>()
    const diskGbOf = (repository: string | null) => {
      let disk = disks.get(repository)
      if (disk === undefined) {
        disk = profileOfRow(db, null, repository).then(
          (profile) => profile.limits.diskGb,
          () => null,
        )
        disks.set(repository, disk)
      }
      return disk
    }
    // One wait for the whole list, so the measures that queue do not add up.
    const late = Promise.withResolvers<null>()
    const timer = setTimeout(
      () => late.resolve(null),
      deps.listWaitMs ?? LIST_WAIT_MS,
    )
    const filled = Promise.all(
      runs.map(async (run) => {
        const row = rows.get(run.id)
        return {
          ...toApiRun(run),
          title: titles.get(run.id) ?? run.title,
          handoff: handoffOf(run, registry, {
            taker: takers.get(run.id),
            nowMs,
          }),
          modelPick: runPick(run, picks),
          attachments: (attached.get(run.id) ?? []).map(toApiAttachment),
          // A resume waits for sandbox memory in the state waiting.
          hold:
            run.state === "queued" || run.state === "waiting"
              ? toApiCause(deps.executor?.hold(run.id))
              : null,
          pullRequest: row === undefined ? null : pullRequestOf(row),
          workspace:
            row === undefined
              ? null
              : {
                  state: row.state,
                  keepUntil: row.keepUntil?.toISOString() ?? null,
                  removedReason: row.removedReason,
                  // An ended run removes its container before it keeps the
                  // row.
                  container:
                    row.state === "live" && !isTerminalState(run.state)
                      ? (containers.get(run.id) ?? null)
                      : null,
                  copy: await copyOf(run, row, late.promise, diskGbOf),
                  repository: row.repository,
                  network: row.network,
                  memory: row.memory,
                },
        }
      }),
    )
    return filled.finally(() => clearTimeout(timer))
  }
}
