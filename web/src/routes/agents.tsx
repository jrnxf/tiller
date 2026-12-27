// The Agents screen (desktop shell spec 5.13): the agents
// in the groups Running, Idle and Not set up yet, the cost of the week, and
// "Start a run". It reads the host API of today, so the shell shows "Pair a
// hub to see this." in its place (spec 5.4).
import { Link } from "@tanstack/react-router"
import { BotIcon, PlayIcon, PlusIcon } from "lucide-react"
import * as React from "react"

import { agentTile, homeAgentRow } from "@/api/home-view"
import {
  useSuspenseAgents,
  useSuspenseAgentsFolder,
  useSuspenseRecentRuns,
  useSuspenseSchedule,
  useUsage,
} from "@/api/queries"
import { formatCost } from "@/api/view"
import { agentGroups, type AgentLine } from "@/api/workspace-view"
import { useLive, useLiveReady } from "@/app/live-runs"
import { useStartDialog } from "@/app/start-dialog-state"
import { Mono, PageHeader, SectionLabel } from "@/components/page"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { WorkspaceColumn } from "@/components/workspace/parts"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

/** The guide to an agent file, in the repository of the app. */
const agentsGuideUrl =
  "https://github.com/jrnxf/tiller/blob/main/docs/agents.md"

/** The columns of a row: the mark, the name and its line, the trigger, the state. */
export const agentRowGrid =
  "grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[1rem_minmax(0,1fr)_minmax(0,11rem)_minmax(0,10rem)]"

/**
 * "This week $11.62": the plan runs of the agents in the plan week. A
 * skeleton while the read is pending, and nothing when it failed.
 */
function WeekCost() {
  const { data, isPending } = useUsage()
  if (data === undefined) {
    return isPending ? <Skeleton className="h-3.5 w-24" /> : null
  }
  return (
    <span
      data-slot="week-cost"
      title="The estimated cost of the agent runs on the plan in its 7-day window"
      className="text-ui text-muted-foreground num"
    >
      This week{" "}
      <span className="font-medium text-foreground">
        {formatCost(data.plan.agentShare.spentUsd)}
      </span>
    </span>
  )
}

function StartButton() {
  const { openFor } = useStartDialog()
  return (
    <Button size="sm" onClick={() => openFor()}>
      <PlusIcon aria-hidden />
      Start a run
    </Button>
  )
}

function Glyph({ line }: { line: AgentLine }) {
  if (!line.setup) {
    return (
      <span
        aria-hidden
        className="size-2.5 justify-self-center status-ring rounded-full text-muted-foreground/60"
      />
    )
  }
  if (line.tone === "live") {
    return (
      <span
        aria-hidden
        className="size-2.5 animate-spin-slow justify-self-center status-ring text-live motion-reduce:animate-none"
      />
    )
  }
  return (
    <BotIcon
      aria-hidden
      className={cn(
        "size-3.5 justify-self-center text-muted-foreground",
        line.tone === "attn" && "text-attn",
        line.tone === "fail" && "text-fail",
      )}
    />
  )
}

function AgentRow({ line }: { line: AgentLine }) {
  const { openFor } = useStartDialog()
  return (
    <li className="group/row relative">
      <Link
        to="/agents/$agentId"
        params={{ agentId: line.id }}
        data-slot="agent-row"
        data-agent={line.id}
        className={cn(
          agentRowGrid,
          "h-9.5 rounded-md px-2 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50",
        )}
      >
        <Glyph line={line} />
        <span className="flex min-w-0 items-baseline gap-2.5">
          <span
            className={cn(
              "shrink-0 text-ui",
              line.setup ? "font-medium" : "text-muted-foreground",
            )}
          >
            {line.id}
          </span>
          <span className="truncate text-ui text-muted-foreground">
            {line.description}
          </span>
        </span>
        <span className="hidden truncate text-xs text-muted-foreground sm:block">
          {line.trigger}
        </span>
        <span
          data-slot="agent-status"
          className={cn(
            "truncate text-right text-xs num",
            line.tone === "live" && "text-live",
            line.tone === "attn" && "text-attn",
            line.tone === "fail" && "text-fail",
            line.tone === "muted" && "text-muted-foreground",
            line.manual &&
              "group-focus-within/row:invisible group-hover/row:invisible",
          )}
        >
          {line.status}
        </span>
      </Link>
      {line.manual && (
        <span className="absolute top-1/2 right-2 -translate-y-1/2 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100">
          <Button
            variant="outline"
            size="xs"
            data-slot="agent-start"
            onClick={() => openFor(line.id)}
          >
            <PlayIcon aria-hidden />
            Start
          </Button>
        </span>
      )}
    </li>
  )
}

function Header() {
  return (
    <PageHeader title="Agents">
      <WeekCost />
      <StartButton />
    </PageHeader>
  )
}

export function AgentsScreen() {
  const ready = useLiveReady()
  const { data: agents } = useSuspenseAgents()
  if (agents.length === 0) return <NoAgents />
  // A waiting run moves its agent to the Running group, so the groups wait
  // for the live runs, or the row jumps to a new group after the paint.
  if (!ready) return <AgentsSkeleton />
  return <AgentsList />
}

/** No agent is loaded: one sentence on where an agent file goes. */
function NoAgents() {
  const { data: folder } = useSuspenseAgentsFolder()
  return (
    <div data-screen="agents" className="flex h-full min-h-0 flex-col">
      <Header />
      <WorkspaceColumn>
        <p
          data-section="no-agents"
          className="rounded-xl border px-3.5 py-5 text-ui leading-5 text-muted-foreground"
        >
          No agents are loaded. Add an agent folder to{" "}
          <Mono>{folder ?? "agents/"}</Mono> and start the service again, as{" "}
          <a
            href={agentsGuideUrl}
            target="_blank"
            rel="noreferrer"
            className="text-foreground underline underline-offset-3 outline-none focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            docs/agents.md
          </a>{" "}
          shows.
        </p>
      </WorkspaceColumn>
    </div>
  )
}

function AgentsList() {
  const { data: agents } = useSuspenseAgents()
  const { data: schedule } = useSuspenseSchedule()
  const live = useLive()
  const now = useMinute()
  const recent = useSuspenseRecentRuns(agents.map((agent) => agent.id))
  const groups = React.useMemo(() => {
    const rows = new Map(
      agents.map((entry, at) => {
        const input = {
          schedules: schedule.schedules,
          runs: recent[at]?.data.runs ?? [],
          live,
          nowMs: now,
        }
        // The runs come newest first.
        const last = input.runs[0]
        return [
          entry.id,
          {
            row: homeAgentRow(entry, input),
            tile: agentTile(entry, input),
            lastRunAt: last === undefined ? null : Date.parse(last.createdAt),
          },
        ] as const
      }),
    )
    return agentGroups(agents, rows, now)
  }, [agents, schedule.schedules, recent, live, now])
  return (
    <div data-screen="agents" className="flex h-full min-h-0 flex-col">
      <Header />
      <WorkspaceColumn className="flex flex-col gap-4">
        {groups.map((group) => (
          <section key={group.key} data-group={group.key}>
            <SectionLabel count={group.lines.length} className="h-7 px-2">
              {group.label}
            </SectionLabel>
            <ul className="flex flex-col">
              {group.lines.map((line) => (
                <AgentRow key={line.id} line={line} />
              ))}
            </ul>
          </section>
        ))}
      </WorkspaceColumn>
    </div>
  )
}

/** The Agents screen while the agents load: the groups at their size. */
export function AgentsSkeleton() {
  return (
    <div
      data-screen="agents"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Agents">
        <Skeleton className="h-3.5 w-24" />
        <StartButton />
      </PageHeader>
      <WorkspaceColumn className="flex flex-col gap-4">
        {[2, 4].map((rows, group) => (
          <section key={group}>
            <div className="flex h-7 items-center px-2">
              <Skeleton className="h-3 w-16" />
            </div>
            {Array.from({ length: rows }, (_, row) => (
              <div key={row} className={cn(agentRowGrid, "h-9.5 px-2")}>
                <Skeleton className="size-3 justify-self-center" />
                <span className="flex items-center gap-2.5">
                  <Skeleton className="h-3.5 w-20" />
                  <Skeleton className="h-3 w-48" />
                </span>
                <Skeleton className="hidden h-3 w-24 sm:block" />
                <Skeleton className="h-3 w-16 justify-self-end" />
              </div>
            ))}
          </section>
        ))}
      </WorkspaceColumn>
    </div>
  )
}
