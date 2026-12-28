// The Machines section of the settings dialog (desktop shell spec 5.13): a card for
// each machine. This Mac reads the runner (`GET /v1/info`) and shows only in
// the shell. Host reads the host API (`/api/machine`) and says "Pair a hub to
// see this." in the shell. With a hub, "Pair a machine" opens the pairing
// sheet for a runner, and each paired runner has a card with "Remove from
// the hub" (sign-in spec 5.11). Its line, its version, its numbers and the
// commands that wait for it come from `GET /v1/runners` (hub copy spec
// 5.12). A removed runner whose threads the hub still
// keeps has a card with "Delete its threads from the hub" (hub copy spec
// 5.9). In the shell, "Add over SSH" adds a machine
// over SSH, and each one has a card after This Mac (spec 5.26). Its numbers
// wait for the tunnel to its runner (spec 5.24). "Pause new runs" is hidden:
// no source carries it yet (spec 5.24).
import { shortAge, type ListThread } from "@jrnxf/tiller/chat/client"
import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  ChevronRightIcon,
  EllipsisIcon,
  LaptopIcon,
  RotateCwIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import {
  hubRunnersQuery,
  readsHub,
  refreshRunners,
  runnersAccessQuery,
  useDeleteRunnerCopy,
  useRemoveRunner,
} from "@/api/access"
import {
  agoWords,
  diskState,
  formatBytes,
  hubMachineCells,
  needsUpdate,
  waitingWords,
} from "@/api/machine-view"
import { protocolInfoQuery } from "@/api/protocol-source"
import { useSuspenseMachine } from "@/api/queries"
import {
  appVersionQuery,
  remoteMachinesQuery,
  useRemoteLinks,
  useReconnectMachine,
  useReinstallMachine,
  useRemoveMachine,
} from "@/api/remote-machines"
import { useHasHub, useThreadListSnapshot } from "@/app/thread-list"
import {
  machineNotices,
  serviceNote,
} from "@/components/machines/ssh-machine-sheet"
import { PageHeader } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { useRunnerView } from "@/components/runner-state"
import { useSettings } from "@/components/settings/use-settings"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { PairHubLine, WorkspaceColumn } from "@/components/workspace/parts"
import { useNow } from "@/hooks/use-now"
import { shell, readsHost } from "@/lib/shell"
import { cn } from "@/lib/utils"
import { HostMetrics } from "@/routes/machine"

import type { HubRunner, RunnerAccessRow } from "@jrnxf/tiller/chat/protocol"
import type { MachineResponse } from "@platform/http/api-types"

import type { RemoteLink, RemoteMachine } from "../../../desktop/contract"

/** The ids of the details of This Mac and the host in the dialog. */
export const MAC_DETAIL = "this-mac"
export const HOST_DETAIL = "host"
/** The ids of the steps of Machines in the dialog (settings dialog 5.3). */
export const PAIR_DETAIL = "pair-machine"
export const ADD_SSH_DETAIL = "add-over-ssh"

/** The parts of a machine card. The skeleton uses them too. */
const machineBox = {
  card: "overflow-hidden rounded-xl border bg-card",
  head: "flex items-center gap-3 px-4 py-3",
  // The cells sit on the border color with a 1px gap, so each line between
  // them is 1px on a wide and a narrow card.
  stats: "grid grid-cols-2 gap-px border-t bg-border sm:grid-cols-4",
  // The host has three cells.
  hostStats: "grid grid-cols-3 gap-px border-t bg-border",
  stat: "flex flex-col gap-1 bg-card px-4 py-2.5",
  statLabel: "text-xs leading-4 text-muted-foreground",
  statValue: "text-ui leading-5 font-medium num",
  runs: "flex flex-col border-t px-2 py-1.5",
  noRuns: "border-t px-4 py-2.5 text-xs leading-4 text-muted-foreground",
}

/** The line of a machine with no live run, as the mock has it. */
function NoRuns() {
  return (
    <p data-slot="machine-no-runs" className={machineBox.noRuns}>
      No live runs.
    </p>
  )
}

function StatePill({ on, label }: { on: boolean; label: string }) {
  return (
    <span
      data-slot="machine-state"
      className="ml-auto inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs text-foreground"
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          on ? "bg-pass" : "bg-muted-foreground/50",
        )}
      />
      {label}
    </span>
  )
}

/**
 * Opens the detail of a machine in the settings dialog (settings dialog
 * spec 4). The Machines section gives it. A detail gives none, so its own
 * card has no way into itself.
 */
export const OpenMachineContext = React.createContext<
  ((detail: string) => void) | null
>(null)

function CardHead({
  icon: Icon,
  name,
  sub,
  state,
  menu,
  detail,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  name: string
  sub: string
  /** The state pill. */
  state: React.ReactNode
  /** The menu of the card, after the pill. */
  menu?: React.ReactNode
  /** The detail of the machine, by its id in the dialog. */
  detail?: string
}) {
  const open = React.useContext(OpenMachineContext)
  return (
    <div className={machineBox.head}>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col">
        <h4 className="truncate text-ui leading-5 font-medium">
          {open !== null && detail !== undefined ? (
            <button
              type="button"
              data-slot="machine-open"
              onClick={() => open(detail)}
              className="max-w-full truncate rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {name}
            </button>
          ) : (
            name
          )}
        </h4>
        <span className="truncate text-xs leading-4 text-muted-foreground">
          {sub}
        </span>
      </div>
      {state}
      {menu}
      {open !== null && detail !== undefined && (
        <button
          type="button"
          aria-label={`Open ${name}`}
          data-slot="machine-detail"
          onClick={() => open(detail)}
          className={cardMenuTrigger}
        >
          <ChevronRightIcon />
        </button>
      )}
    </div>
  )
}

function Stats({
  cells,
  className = machineBox.stats,
}: {
  cells: { label: string; value: string; title?: string; low?: boolean }[]
  className?: string
}) {
  return (
    <div className={className}>
      {cells.map((cell) => (
        <div
          key={cell.label}
          data-stat={cell.label}
          title={cell.title}
          className={machineBox.stat}
        >
          <span className={machineBox.statLabel}>{cell.label}</span>
          <span
            className={cn(
              machineBox.statValue,
              cell.value === "—" && "font-normal text-muted-foreground",
              cell.low === true && "text-attn",
            )}
          >
            {cell.value}
          </span>
        </div>
      ))}
    </div>
  )
}

/** One thread of a machine: "Working", "Waiting". */
function RunLine({
  thread,
  title,
  mark,
  status,
  tone,
}: {
  /** The id of the thread. */
  thread: string
  title: string
  mark: { label: string; repository: string | undefined } | null
  status: string
  tone: "live" | "attn"
}) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread }}
      data-slot="machine-run"
      className="flex h-9 min-w-0 items-center gap-2.5 rounded-md px-2 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span
        aria-hidden
        className={cn(
          "size-2.5 shrink-0 rounded-full",
          tone === "live" &&
            "animate-spin-slow status-ring text-live motion-reduce:animate-none",
          tone === "attn" && "bg-attn-dot",
        )}
      />
      {mark !== null && (
        <RepoMark label={mark.label} repository={mark.repository} />
      )}
      <span className="min-w-0 flex-1 truncate text-ui">{title}</span>
      <span
        className={cn(
          "shrink-0 meta-size num",
          tone === "live" && "text-live",
          tone === "attn" && "text-attn",
        )}
      >
        {status}
      </span>
    </Link>
  )
}

// --- This Mac ---------------------------------------------------------------

/** The threads of this Mac that work now. */
function macThreads(threads: readonly ListThread[]): ListThread[] {
  return threads.filter(
    (thread) => thread.place === "mac" && thread.summary.state === "running",
  )
}

export function ThisMacCard() {
  const runner = useRunnerView()
  const { data: info } = useQuery(protocolInfoQuery)
  const snapshot = useThreadListSnapshot()
  const working = macThreads(snapshot.threads)
  const on = runner.state === "ok"
  return (
    <section data-machine="mac" className={machineBox.card}>
      <CardHead
        icon={LaptopIcon}
        name="This Mac"
        detail={MAC_DETAIL}
        sub={
          info?.name === undefined
            ? "Runner · git worktrees"
            : `Runner · git worktrees · ${info.name}`
        }
        state={<StatePill on={on} label={on ? "Online" : "Offline"} />}
      />
      {/* The runner gives no numbers of the Mac yet (spec 5.13, a gap). */}
      <Stats
        cells={[
          { label: "Live runs", value: String(working.length) },
          {
            label: "Load",
            value: "—",
            title: "The runner does not give this yet.",
          },
          {
            label: "Memory",
            value: "—",
            title: "The runner does not give this yet.",
          },
          {
            label: "Disk",
            value: "—",
            title: "The runner does not give this yet.",
          },
        ]}
      />
      {working.length === 0 ? (
        <NoRuns />
      ) : (
        <div className={machineBox.runs}>
          {working.map((thread) => {
            const label =
              thread.summary.place.repository ??
              thread.summary.place.folder ??
              ""
            return (
              <RunLine
                key={thread.summary.id}
                thread={thread.summary.id}
                title={thread.summary.title ?? "New thread"}
                mark={
                  label === ""
                    ? null
                    : {
                        label: label.split("/").at(-1) ?? label,
                        repository: thread.summary.place.repository,
                      }
                }
                // The summary has no start of the turn, so no time shows.
                status="Working"
                tone="live"
              />
            )
          })}
        </div>
      )}
    </section>
  )
}

// --- Machines over SSH ------------------------------------------------------

/** "build-box" for "dev@build-box". */
function hostName(host: string): string {
  return host.replace(/^.*@/, "")
}

/**
 * "dev@build-box · Linux · x86_64 · runner 0.1.0-pre.35". A runner that the
 * app did not start shows no version: the app does not know it.
 */
function remoteSub(machine: RemoteMachine): string {
  const os = machine.os === "Darwin" ? "macOS" : machine.os
  const runner =
    machine.managed === "other" ? [] : [`runner ${machine.version}`]
  return [machine.host, os, machine.cpu, ...runner].join(" · ")
}

/**
 * The card with what its connection says now. A machine with no connection
 * keeps the result of the last start.
 */
function withLink(
  machine: RemoteMachine,
  link: RemoteLink | null,
): RemoteMachine {
  if (link === null || machine.state === "removed") return machine
  return link.fault === null
    ? { ...machine, state: "up", fault: null }
    : { ...machine, state: "down", fault: link.fault }
}

/** The short state of a machine over SSH. */
function remoteState(machine: RemoteMachine): {
  label: string
  tone: "on" | "off" | "bad"
} {
  if (machine.state === "up") return { label: "Runner up", tone: "on" }
  if (machine.state === "removed")
    return { label: "Runner removed", tone: "off" }
  switch (machine.fault?.kind) {
    case "changed-key":
      return { label: "Host key changed", tone: "bad" }
    case "no-sign-in":
      return { label: "No sign-in", tone: "bad" }
    case "unreachable":
      return { label: "Unreachable", tone: "off" }
    case "unknown-key":
      return { label: "Host key not known", tone: "bad" }
    case "replaced":
      return { label: "Another runner", tone: "bad" }
    case "duplicate":
      return { label: "Same runner", tone: "bad" }
    case "version":
      return { label: "Version does not match", tone: "bad" }
    default:
      return { label: "Runner down", tone: "bad" }
  }
}

function RemotePill({
  label,
  tone,
  busy,
}: {
  label: string
  tone: "on" | "off" | "bad"
  busy: boolean
}) {
  return (
    <span
      data-slot="machine-state"
      className="ml-auto inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs text-foreground"
    >
      {busy ? (
        <span className="text-live [&_svg]:size-3">
          <Spinner aria-hidden />
        </span>
      ) : (
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            tone === "on" && "bg-pass",
            tone === "off" && "bg-muted-foreground/50",
            tone === "bad" && "bg-fail",
          )}
        />
      )}
      {label}
    </span>
  )
}

/** A row under the head: only when there is something to say. */
function NoticeRow({
  tone,
  children,
  action,
}: {
  tone: "attn" | "bad" | "plain"
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div
      data-slot="machine-notice"
      className={cn(
        "flex items-center gap-2.5 border-t px-4 py-2.5 text-xs leading-4",
        tone === "attn" && "bg-attn-soft",
        tone === "bad" && "bg-fail/7",
        tone === "plain" && "text-muted-foreground",
      )}
    >
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
      {action}
    </div>
  )
}

function showError(title: string) {
  return (error: unknown) =>
    toast.add({
      title,
      description: error instanceof Error ? error.message : String(error),
      timeout: 8_000,
    })
}

/**
 * The card of a machine over SSH, with the state of its connection. No store
 * path shows: the threads of the host stay on the host.
 */
export function RemoteMachineCard({
  machine: saved,
}: {
  machine: RemoteMachine
}) {
  const link = useRemoteLinks().find((each) => each.id === saved.id) ?? null
  const machine = withLink(saved, link)
  const [confirm, setConfirm] = React.useState<"mac" | "runner" | null>(null)
  const reconnect = useReconnectMachine()
  const reinstall = useReinstallMachine()
  const remove = useRemoveMachine()
  const version = useQuery(appVersionQuery).data ?? ""
  const name = hostName(machine.host)
  const busy = reconnect.isPending || reinstall.isPending || remove.isPending
  const connecting = link?.state === "connecting"
  const state =
    reconnect.isPending || (connecting && !busy)
      ? { label: "Connecting…", tone: "off" as const }
      : reinstall.isPending
        ? { label: "Installing…", tone: "off" as const }
        : remoteState(machine)
  const fault = machine.state === "removed" ? null : machine.fault
  const service = serviceNote(machine)
  return (
    <section
      data-machine="remote"
      data-host={machine.host}
      className={machineBox.card}
    >
      <CardHead
        icon={machine.os === "Darwin" ? LaptopIcon : ServerIcon}
        name={name}
        detail={machine.host}
        sub={remoteSub(machine)}
        state={
          <RemotePill
            label={state.label}
            tone={state.tone}
            busy={busy || connecting}
          />
        }
        menu={
          <DropdownMenu>
            <DropdownMenuTrigger
              data-slot="remote-menu-trigger"
              render={
                <button
                  type="button"
                  aria-label={`Actions for ${name}`}
                  className={cardMenuTrigger}
                />
              }
            >
              <EllipsisIcon aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-56">
              <DropdownMenuItem
                disabled={busy || machine.state === "removed"}
                onClick={() =>
                  reconnect.mutate(machine.id, {
                    onError: showError("Could not reconnect"),
                  })
                }
              >
                <RotateCwIcon aria-hidden />
                Reconnect
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={busy}
                onClick={() => setConfirm("mac")}
              >
                <Trash2Icon aria-hidden />
                Remove from this Mac…
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={busy || machine.state === "removed"}
                onClick={() => setConfirm("runner")}
              >
                <Trash2Icon aria-hidden />
                Remove the runner from the host…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      {fault !== null && (
        <NoticeRow
          tone="bad"
          action={
            fault.kind === "changed-key" ? undefined : (
              <Button
                variant="outline"
                size="sm"
                data-command="reconnect-machine"
                disabled={busy}
                onClick={() =>
                  reconnect.mutate(machine.id, {
                    onError: showError("Could not reconnect"),
                  })
                }
              >
                Try now
              </Button>
            )
          }
        >
          {fault.message}
          {fault.kind === "changed-key" && (
            <>
              {" "}
              If you know why it changed, run{" "}
              <code className="font-mono">ssh-keygen -R {name}</code> in
              Terminal, then add the machine again.
            </>
          )}
        </NoticeRow>
      )}
      {machine.state === "removed" && (
        <NoticeRow
          tone="plain"
          action={
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                reinstall.mutate(machine.host, {
                  onError: showError("Could not install the runner"),
                })
              }
            >
              Reinstall
            </Button>
          }
        >
          The runner is not on {name}. Its threads stay on the host.
        </NoticeRow>
      )}
      {machine.state !== "removed" &&
        machineNotices(machine, version).map((notice) => (
          <NoticeRow key={notice} tone="attn">
            {notice}
          </NoticeRow>
        ))}
      {machine.state !== "removed" && service !== null && (
        <NoticeRow tone="plain">{service}</NoticeRow>
      )}
      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null)
        }}
      >
        <AlertDialogContent
          data-slot="remove-remote-dialog"
          data-what={confirm}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              {confirm === "runner"
                ? `Remove the runner from ${name}?`
                : `Remove ${name} from this Mac?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "runner"
                ? "The app stops the runner, removes its service and deletes its files from the host. The threads on the host stay. The card stays, so you can install the runner again."
                : "The app stops the runner on the host and removes its service if it can reach it, then forgets the machine. The runner files and the threads stay on the host. If the host answers and its runner does not stop, the app keeps the machine and leaves the host as it is."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const what = confirm
                setConfirm(null)
                if (what === null) return
                remove.mutate(
                  { id: machine.id, what },
                  {
                    // It stays until the owner closes it: a host that they do
                    // not trust can need a step of theirs.
                    onSuccess: ({ left }) => {
                      if (left.length === 0) return
                      toast.add({
                        title: `The removal of ${name} left something`,
                        description: left.join(" "),
                        timeout: 0,
                      })
                    },
                    onError: showError(
                      what === "runner"
                        ? "Could not remove the runner"
                        : "Could not remove the machine",
                    ),
                  },
                )
              }}
            >
              {confirm === "runner" ? "Remove the runner" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

/**
 * The cards of the machines over SSH, after This Mac. The list is a local
 * read of the shell, so the screen waits for it and nothing moves after.
 */
function RemoteMachineCards() {
  const { data } = useSuspenseQuery(remoteMachinesQuery)
  return (
    <>
      {data.map((machine) => (
        <RemoteMachineCard key={machine.id} machine={machine} />
      ))}
    </>
  )
}

/** "Add over SSH" in the header: the step of spec 5.26, in the pane. */
function AddSshMachine() {
  const settings = useSettings()
  return (
    <Button
      variant="outline"
      size="sm"
      data-slot="add-ssh-machine"
      onClick={() =>
        settings.go({
          kind: "section",
          section: "machines",
          detail: ADD_SSH_DETAIL,
        })
      }
    >
      Add over SSH
    </Button>
  )
}

// --- Host -------------------------------------------------------------------

function hostCells(data: MachineResponse) {
  const usedMemory = data.memory.totalBytes - data.memory.freeBytes
  const disk = data.disk === null ? null : diskState(data.disk)
  return [
    {
      label: "Load",
      // The 1m load against the CPUs, as a share of the machine. It is no
      // CPU use, so the label says load.
      value: `${Math.round((data.cpu.load1 / Math.max(1, data.cpu.cpus)) * 100)}%`,
      title: `Load ${data.cpu.load1.toFixed(2)} on ${data.cpu.cpus} CPUs`,
    },
    {
      label: "Memory",
      value: `${Math.round((usedMemory / data.memory.totalBytes) * 100)}%`,
      title: `${formatBytes(data.memory.freeBytes)} free of ${formatBytes(data.memory.totalBytes)}`,
    },
    {
      label: "Disk",
      value:
        data.disk === null ? "—" : `${formatBytes(data.disk.freeBytes)} free`,
      title:
        data.disk === null
          ? undefined
          : `${formatBytes(data.disk.freeBytes)} free of ${formatBytes(data.disk.totalBytes)}`,
      low: disk?.low ?? false,
    },
  ]
}

/** The host reads again each 15s. Three missed reads make the data old. */
const HOST_OLD_MS = 45_000

/**
 * The state pill of the host: "Online", "Offline" with no hub, or the age
 * of the last answer when the reads stop. Its own clock, so the card does
 * not redraw each second.
 */
function HostState({ updatedAt }: { updatedAt: number }) {
  const hub = useHasHub()
  const now = useNow()
  const age = now - updatedAt
  if (!hub) return <StatePill on={false} label="Offline" />
  if (age > HOST_OLD_MS) {
    return <StatePill on={false} label={`Updated ${agoWords(age)}`} />
  }
  return <StatePill on label="Online" />
}

/**
 * The Host card. Its detail shows the last 24h open (settings dialog spec
 * 4).
 */
export function HostCard({ open = false }: { open?: boolean }) {
  const { data, dataUpdatedAt } = useSuspenseMachine()
  const [details, setDetails] = React.useState(open)
  return (
    <section data-machine="host" className={machineBox.card}>
      <CardHead
        icon={ServerIcon}
        name="Host"
        detail={HOST_DETAIL}
        sub={data.version === null ? "Hub" : `Hub · v${data.version}`}
        state={<HostState updatedAt={dataUpdatedAt} />}
      />
      <Stats cells={hostCells(data)} className={machineBox.hostStats} />
      <Collapsible open={details} onOpenChange={setDetails}>
        <CollapsibleTrigger
          data-slot="host-details"
          render={
            // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
            <button
              type="button"
              className="flex h-9 w-full items-center gap-1.5 border-t px-4 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
            />
          }
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-120 ease-out motion-reduce:transition-none",
              details && "rotate-90",
            )}
          />
          The last 24h
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="border-t bg-background/40 p-4">
            <HostMetrics data={data} since={dataUpdatedAt} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  )
}

/** The Host card in the shell: no hub, so no data (spec 5.4). */
function HostPairCard() {
  return (
    <section data-machine="host" className={machineBox.card}>
      <CardHead
        icon={ServerIcon}
        name="Host"
        sub="Hub"
        state={<StatePill on={false} label="No hub" />}
      />
      <PairHubLine className="border-t px-4 py-3" />
    </section>
  )
}

// --- Paired runners ---------------------------------------------------------

const cardMenuTrigger =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-accent aria-expanded:text-foreground [&_svg]:size-4"

/**
 * "Paired 3d ago · protocol v2 · 192.0.2.10" while the line is open, "Last
 * heard 2m ago · protocol v2 · 192.0.2.10" while it is closed. A runner that
 * never opened a line: "Paired 3d ago · last used 2h ago". No space before
 * a unit.
 */
function runnerSub(
  row: RunnerAccessRow,
  hub: HubRunner | undefined,
  now: number,
): string {
  const age = (at: number) => shortAge(Math.max(0, now - at))
  const parts =
    hub !== undefined && !hub.open
      ? [`Last heard ${age(hub.heardAt)} ago`]
      : [`Paired ${age(row.pairedAt)} ago`]
  if (hub !== undefined) parts.push(`protocol v${hub.version}`)
  else if (row.lastUsedAt !== null) {
    parts.push(`last used ${age(row.lastUsedAt)} ago`)
  }
  if (row.lastAddress !== null) parts.push(row.lastAddress)
  return parts.join(" · ")
}

/** The numbers of a runner card while `GET /v1/runners` answers. */
function StatsSkeleton() {
  return (
    <div className={machineBox.stats}>
      {["Live turns", "CPU", "Memory", "Disk"].map((label) => (
        <div key={label} className={machineBox.stat}>
          <span className={machineBox.statLabel}>{label}</span>
          <span className="flex h-5 items-center">
            <Skeleton className="h-3.5 w-14" />
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * The commands that wait for a runner whose line is closed: "2 messages
 * wait", and a link to each thread (hub copy spec 5.8).
 */
function WaitingCommands({ runner }: { runner: HubRunner }) {
  const threads = runner.waitingThreads ?? []
  const more = runner.waitingThreadsMore ?? 0
  return (
    <div data-slot="runner-waiting">
      <NoticeRow tone="attn">{waitingWords(runner.waiting)}</NoticeRow>
      {threads.length > 0 && (
        <div className={machineBox.runs}>
          {threads.map((each) => (
            <RunLine
              key={each.thread}
              thread={each.thread}
              title={
                each.gone === true
                  ? "Deleted thread"
                  : (each.title ?? "New thread")
              }
              mark={null}
              status="Waiting"
              tone="attn"
            />
          ))}
          {more > 0 && (
            <span
              data-slot="runner-waiting-more"
              className="flex h-9 items-center px-2 meta-size text-muted-foreground num"
            >
              and {more} more
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The card of a runner paired with the hub (sign-in spec 5.11). Its line,
 * its version and its numbers come from `GET /v1/runners` (hub copy spec
 * 5.12). Its menu removes it.
 */
function PairedRunnerCard({
  row,
  hub,
  hubVersion,
  pending,
  failed,
  hubNewer,
  retry,
  now,
}: {
  row: RunnerAccessRow
  /** The runner on the hub. None for a runner that never opened a line. */
  hub: HubRunner | undefined
  /** The highest version of the hub. */
  hubVersion: number | undefined
  /** `GET /v1/runners` has not answered yet. */
  pending: boolean
  /** `GET /v1/runners` failed, with no answer before. */
  failed: boolean
  /**
   * `GET /v1/runners` answered after `GET /v1/runners/access`: its line
   * state is the newer one.
   */
  hubNewer: boolean
  /** Reads `GET /v1/runners` again. */
  retry: () => void
  now: number
}) {
  const [removing, setRemoving] = React.useState(false)
  const remove = useRemoveRunner()
  // The line state of the newer of the two answers, so the pill and the
  // numbers never disagree for a whole read.
  const open = hub !== undefined && hubNewer ? hub.open : row.lineOpen
  // The name of its last `hello`, else the name of the pairing.
  const name = hub?.name ?? row.name
  return (
    <section
      data-machine="runner"
      data-runner={row.runner}
      className={machineBox.card}
    >
      <CardHead
        icon={LaptopIcon}
        name={name}
        sub={runnerSub(row, hub, now)}
        state={
          row.expired ? (
            <StatePill on={false} label="Expired" />
          ) : (
            <StatePill on={open} label={open ? "Online" : "Offline"} />
          )
        }
        menu={
          <DropdownMenu>
            <DropdownMenuTrigger
              data-slot="runner-menu-trigger"
              render={
                <button
                  type="button"
                  aria-label={`Actions for ${name}`}
                  className={cardMenuTrigger}
                />
              }
            >
              <EllipsisIcon aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-48">
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setRemoving(true)}
              >
                <Trash2Icon aria-hidden />
                Remove from the hub…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      {pending ? (
        <StatsSkeleton />
      ) : failed ? (
        <NoticeRow
          tone="plain"
          action={
            <Button variant="ghost" size="sm" onClick={retry}>
              Try again
            </Button>
          }
        >
          <span data-slot="runner-numbers-failed">
            The numbers did not load.
          </span>
        </NoticeRow>
      ) : (
        <Stats cells={hubMachineCells(hub?.machine ?? null, open)} />
      )}
      {hub !== undefined && needsUpdate(hub, hubVersion) && (
        <NoticeRow tone="attn">
          <span data-slot="runner-update">
            Update this Mac. Its runner speaks protocol v{hub.version}, and the
            hub speaks v{hubVersion}.
          </span>
        </NoticeRow>
      )}
      {hub !== undefined && !open && hub.waiting > 0 && (
        <WaitingCommands runner={hub} />
      )}
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent data-slot="remove-runner-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              Remove {name} from the hub?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Its line closes, and it can open no line again until it pairs
              again. Its threads stay on that Mac.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setRemoving(false)
                remove.mutate(row.runner, {
                  onError: (error) =>
                    toast.add({
                      title: "Could not remove the runner",
                      description:
                        error instanceof Error ? error.message : String(error),
                      timeout: 8_000,
                    }),
                })
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

/**
 * The cards of the paired runners, under the Host card. They come after the
 * cards above, so a late answer moves nothing that shows.
 */
function PairedRunnerCards() {
  const { data, isError, dataUpdatedAt } = useQuery(runnersAccessQuery)
  const hub = useQuery(hubRunnersQuery)
  const client = useQueryClient()
  const now = useNow()
  if (data === undefined && isError) {
    return (
      <section
        data-slot="paired-runners-failed"
        className={cn(machineBox.card, "flex items-center gap-3 px-4 py-3")}
      >
        <p
          role="alert"
          className="grow text-xs leading-4.5 text-muted-foreground"
        >
          The paired machines did not load.
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => refreshRunners(client)}
        >
          Try again
        </Button>
      </section>
    )
  }
  if (data === undefined) return null
  return (
    <>
      {data.map((row) => (
        <PairedRunnerCard
          key={row.runner}
          row={row}
          hub={hub.data?.runners.find((each) => each.id === row.runner)}
          hubVersion={hub.data?.version}
          pending={hub.isPending}
          failed={hub.data === undefined && hub.isError}
          hubNewer={hub.dataUpdatedAt >= dataUpdatedAt}
          retry={() => void hub.refetch()}
          now={now}
        />
      ))}
    </>
  )
}

// --- Removed runners ---------------------------------------------------------

/** "1 thread", "3 threads". */
function threadsWord(count: number): string {
  return count === 1 ? "1 thread" : `${count} threads`
}

/**
 * The card of a runner that the owner removed from the hub, while the hub
 * still holds its threads (hub copy spec 5.9). The copy stays readable until
 * the owner deletes it here. The confirm says how many threads go.
 */
function RemovedRunnerCard({
  runner,
  now,
}: {
  runner: HubRunner
  now: number
}) {
  const [deleting, setDeleting] = React.useState(false)
  const remove = useDeleteRunnerCopy()
  const count = threadsWord(runner.threads)
  return (
    <section
      data-machine="removed-runner"
      data-runner={runner.id}
      className={machineBox.card}
    >
      <CardHead
        icon={LaptopIcon}
        name={runner.name}
        sub={`Last heard ${shortAge(Math.max(0, now - runner.heardAt))} ago`}
        state={<StatePill on={false} label="Removed" />}
      />
      <NoticeRow
        tone="plain"
        action={
          <Button
            variant="outline"
            size="sm"
            data-command="delete-runner-copy"
            disabled={remove.isPending}
            onClick={() => setDeleting(true)}
          >
            Delete its threads from the hub
          </Button>
        }
      >
        The hub keeps {count} of this Mac. They stay readable.
      </NoticeRow>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent data-slot="delete-runner-copy-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              Delete {count} of {runner.name} from the hub?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Each device loses {runner.threads === 1 ? "it" : "them"}. The
              threads stay on that Mac, and come back if it pairs again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDeleting(false)
                remove.mutate(runner.id, {
                  onError: showError("Could not delete the threads"),
                })
              }}
            >
              Delete {count}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

/**
 * The cards of the removed runners whose threads the hub holds, after the
 * paired runners. A failed read shows nothing: the paired runners above say
 * whether the hub answers.
 */
function RemovedRunnerCards() {
  const { data } = useQuery(hubRunnersQuery)
  const now = useNow()
  const removed = (data?.runners ?? []).filter(
    (row) => row.removed && row.threads > 0,
  )
  return (
    <>
      {removed.map((runner) => (
        <RemovedRunnerCard key={runner.id} runner={runner} now={now} />
      ))}
    </>
  )
}

/** "Pair a machine" in the header: the pairing of a runner, in the pane. */
function PairMachine() {
  const settings = useSettings()
  return (
    <Button
      variant="outline"
      size="sm"
      data-slot="pair-machine"
      onClick={() =>
        settings.go({
          kind: "section",
          section: "machines",
          detail: PAIR_DETAIL,
        })
      }
    >
      Pair a machine
    </Button>
  )
}

export function MachinesScreen() {
  return (
    <div data-screen="machines" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Machines">
        {shell && <AddSshMachine />}
        {readsHub && <PairMachine />}
      </PageHeader>
      <WorkspaceColumn className="flex flex-col gap-3">
        {/* The browser build has no runner of its own (spec 5.4). */}
        {shell && <ThisMacCard />}
        {shell && <RemoteMachineCards />}
        {readsHost ? <HostCard /> : <HostPairCard />}
        {readsHub && <PairedRunnerCards />}
        {readsHub && <RemovedRunnerCards />}
      </WorkspaceColumn>
    </div>
  )
}

/** The Machines screen while the host answers: the cards at their size. */
export function MachinesSkeleton() {
  return (
    <div
      data-screen="machines"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Machines" />
      <WorkspaceColumn className="flex flex-col gap-3">
        <HostCardSkeleton />
      </WorkspaceColumn>
    </div>
  )
}

/** The host card while the host answers, at its size. */
function HostCardSkeleton() {
  return (
    <section className={machineBox.card}>
      <div className={machineBox.head}>
        <ServerIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <div className="flex flex-col">
          <h4 className="text-ui leading-5 font-medium">Host</h4>
          <span className="flex h-4 items-center">
            <Skeleton className="h-3 w-28" />
          </span>
        </div>
        <Skeleton className="ml-auto h-5 w-16" />
      </div>
      <div className={machineBox.hostStats}>
        {["Load", "Memory", "Disk"].map((label) => (
          <div key={label} className={machineBox.stat}>
            <span className={machineBox.statLabel}>{label}</span>
            <span className="flex h-5 items-center">
              <Skeleton className="h-3.5 w-14" />
            </span>
          </div>
        ))}
      </div>
      <div className="flex h-9 items-center border-t px-4">
        <Skeleton className="h-3 w-24" />
      </div>
    </section>
  )
}
