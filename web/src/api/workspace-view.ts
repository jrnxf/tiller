// What the shell shows (desktop shell spec 5.12 and 5.13): the quota of
// the sidebar foot, the groups of the Agents screen and the rows of the
// Repositories screen.
import {
  placeLabel,
  repositoryLabel,
  shortAge,
  type ThreadGroup,
} from "@jrnxf/tiller/chat/client"

import { planWindow, resetLabel } from "@/api/usage-view"

import type { ApiAgentEntry, UsageResponse } from "@platform/http/api-types"

import type { AgentTile, HomeAgentRow } from "@/api/home-view"

const dayMs = 86_400_000
const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" })

/** The same 24h buckets as the host, labelled in the viewer's time zone. */
export function usageDays(usage: UsageResponse, now: number) {
  const { periodStart, periodEnd } = usage.plan.agentShare
  const peak = Math.max(1, ...usage.runsPerDay)
  // The rolling week ends at the instant of the read.
  const current = Math.min(now, Date.parse(periodEnd) - 1)
  return usage.runsPerDay.map((count, index) => {
    const start = Date.parse(periodStart) + index * dayMs
    return {
      start,
      label: weekday.format(start),
      count,
      share: count / peak,
      current: start <= current && current < start + dayMs,
    }
  })
}

export type Quota = {
  /** A whole percent of the 7-day window of the plan. It can pass 100. */
  percent: number
  /**
   * The week is at the safety stop of the plan (`plan.ceiling`): no agent
   * run starts, so the bar turns red.
   */
  atCeiling: boolean
  /** "41% of week". */
  label: string
  /**
   * The text beside the bar, when the label is too wide for the sidebar
   * row: "41%". The row has room for the bar and "100%" only.
   */
  barLabel?: string
  /** "Weekly quota: 41% used. It resets Thu 09:00." */
  title: string
}

/**
 * The quota of the sidebar foot, from the 7-day window of the plan. Null
 * with no usage (no hub) or no current sample, so the bar never shows a
 * false 0%.
 */
export function quotaOf(usage: UsageResponse | undefined): Quota | null {
  if (usage === undefined) return null
  const window = planWindow(usage, "seven_day")
  if (window === null || window.utilization === null) return null
  const percent = Math.round(window.utilization * 100)
  const resets =
    window.resetsAt === null ? "" : ` It resets ${resetLabel(window.resetsAt)}.`
  return {
    percent,
    atCeiling: window.utilization >= usage.plan.ceiling,
    label: `${percent}% of week`,
    // "41% of week" beside the bar passes the edge of the sidebar foot.
    barLabel: `${percent}%`,
    title: `Weekly quota: ${percent}% used.${resets}`,
  }
}

export type AgentGroupKey = "running" | "idle" | "setup"

export type AgentLine = {
  id: string
  description: string
  setup: boolean
  /** "Daily 07:30", "Webhook", "By hand". Empty for a placeholder. */
  trigger: string
  /** The words at the right: the live run, the next slot, or the state. */
  status: string
  tone: "live" | "attn" | "fail" | "muted"
  /** An agent with only a manual trigger: the row offers "Start". */
  manual: boolean
}

export type AgentGroup = {
  key: AgentGroupKey
  label: string
  lines: AgentLine[]
}

const groupLabels: Record<AgentGroupKey, string> = {
  running: "Running",
  idle: "Idle",
  setup: "Not set up yet",
}

/** The tile states that say no more than the trigger column. */
const triggerStates = new Set(["By hand", "Next delivery"])

/**
 * The agents of the Agents screen in the groups Running, Idle and Not set up
 * yet. An agent with a live run (running, waiting or queued) is Running. An
 * empty group does not show. An idle agent with no next slot shows the age
 * of its last run, as "Last run 1d", in place of a state that repeats its
 * trigger.
 */
export function agentGroups(
  entries: readonly ApiAgentEntry[],
  rows: ReadonlyMap<
    string,
    { row: HomeAgentRow; tile: AgentTile; lastRunAt: number | null }
  >,
  nowMs: number,
): AgentGroup[] {
  const lines: Record<AgentGroupKey, AgentLine[]> = {
    running: [],
    idle: [],
    setup: [],
  }
  for (const entry of entries) {
    const found = rows.get(entry.id)
    if (entry.kind === "placeholder" || found === undefined) {
      lines.setup.push({
        id: entry.id,
        description: entry.description,
        setup: false,
        trigger: "",
        status: "Not set up yet",
        tone: "muted",
        manual: false,
      })
      continue
    }
    const { row, tile, lastRunAt } = found
    const live = row.live
    const tone: AgentLine["tone"] = row.broken
      ? "fail"
      : live?.state === "running"
        ? "live"
        : live?.state === "waiting"
          ? "attn"
          : "muted"
    const status =
      live !== undefined
        ? `${tile.state} · #${live.number}`
        : !triggerStates.has(tile.state)
          ? tile.state
          : lastRunAt === null
            ? "No runs yet"
            : `Last run ${shortAge(nowMs - lastRunAt)}`
    lines[live === undefined ? "idle" : "running"].push({
      id: entry.id,
      description: entry.description,
      setup: true,
      trigger: row.trigger.label,
      status,
      tone,
      manual: entry.triggers.some((trigger) => trigger.kind === "manual"),
    })
  }
  return (["running", "idle", "setup"] as const)
    .filter((key) => lines[key].length > 0)
    .map((key) => ({ key, label: groupLabels[key], lines: lines[key] }))
}

export type RepositoryRow = {
  /** The key of the group of the full list: the repository, else the folder. */
  key: string
  /** The repository, else the last part of the folder path. */
  label: string
  /** `owner/name`, for the run profile page. Null for a bare folder. */
  repository: string | null
  /** The open threads of the summaries. */
  open: number
}

/** A folder of the runner's repository list (`GET /v1/repositories`). */
export type RunnerFolder = { folder: string; repository: string | null }

/**
 * The repositories of the host that no thread may name yet, each list as
 * the host gives it. Each one is required, so a caller cannot leave one out
 * (desktop shell issue 22).
 */
export type HostRepositories = {
  /** The repositories with a mark (`/api/repository-marks`). */
  marks: readonly string[]
  /** The repositories whose run profile waits for the owner. */
  waits: readonly string[]
  /** The repositories with an approved run profile (the same read). */
  profiled: readonly string[]
  /** The folders of the runner's repository list. */
  folders: readonly RunnerFolder[]
}

/**
 * The rows of the Repositories screen: one for each folder in the places of
 * the summaries, then each folder of the runner's list that no summary
 * names, then each repository of the host that no row names yet. The groups
 * keep the order of the list, and the others follow by name. The screen and
 * the count of its section both read these rows, so the two agree.
 */
export function repositoryRows(
  groups: readonly ThreadGroup[],
  host: HostRepositories,
): RepositoryRow[] {
  const hostRepositories = [...host.marks, ...host.waits, ...host.profiled]
  const rows: RepositoryRow[] = groups.map((group) => {
    const repository = group.place.repository?.trim() ?? ""
    return {
      key: group.key,
      label: placeLabel(group.place),
      repository: repository.includes("/") ? repository : null,
      open: group.count,
    }
  })
  // The host stores lowercase profile keys. Keep the spelling of the thread
  // or mark when the two sources name the same GitHub repository.
  const seen = new Set(
    rows.map((row) => row.repository?.toLowerCase() ?? row.key),
  )
  const folders = new Set(
    groups.flatMap((group) =>
      group.threads.map((thread) => thread.summary.place.folder),
    ),
  )
  const added = host.folders
    .filter((one) => !folders.has(one.folder))
    .map((one): RepositoryRow => {
      const name = one.repository?.trim() ?? ""
      const place =
        name === "" ? { folder: one.folder } : { ...one, repository: name }
      const repository = name.includes("/") ? name : null
      return {
        key: name === "" ? one.folder : name,
        label: repositoryLabel(place) ?? one.folder,
        repository,
        open: 0,
      }
    })
    .filter((row) => {
      const key = row.repository?.toLowerCase() ?? row.key
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .toSorted((a, b) => a.label.localeCompare(b.label))
  const extra = hostRepositories
    .filter((repository) => {
      const key = repository.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .toSorted((a, b) => a.localeCompare(b))
    .map((repository) => ({
      key: repository,
      label: repository,
      repository,
      open: 0,
    }))
  return [...rows, ...added, ...extra]
}
