// The Machines section of the settings dialog (desktop shell spec 5.13), in
// the shell: a card for This Mac and one for each machine added over SSH,
// with its live threads or the state of its connection. "Add over SSH" adds
// a machine (spec 5.26). A machine that answers shows its live runs, its load,
// its memory and its disk, from its runner (issue 24).
import { type ListThread, projectTop, titleOf } from "@jrnxf/tiller/chat/client"
import { useQuery, useSuspenseQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  ChevronRightIcon,
  EllipsisIcon,
  HourglassIcon,
  LaptopIcon,
  RotateCwIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import { HOME, machineKey } from "@/api/other-machines"
import { protocolInfoQuery } from "@/api/protocol-source"
import {
  appVersionQuery,
  remoteMachinesQuery,
  useRemoteLinks,
  useReconnectMachine,
  useReinstallMachine,
  useRemoveMachine,
} from "@/api/remote-machines"
import { hostName } from "@/api/shell-machines"
import { useThreadListSnapshot } from "@/app/thread-list"
import { MachineNumbersRow } from "@/components/machines/machine-numbers"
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { WorkspaceColumn } from "@/components/workspace/parts"
import { shell } from "@/lib/shell"
import { cn } from "@/lib/utils"

import type { RemoteLink, RemoteMachine } from "../../../desktop/contract"

/** The id of the detail of This Mac in the dialog. */
export const MAC_DETAIL = "this-mac"
/** The id of the step of Machines in the dialog (settings dialog 5.3). */
export const ADD_SSH_DETAIL = "add-over-ssh"

/** The parts of a machine card. */
const machineBox = {
  card: "overflow-hidden rounded-xl border bg-card",
  head: "flex items-center gap-3 px-4 py-3",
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

/** One thread of a machine with an open turn: it works, or it waits for you. */
function RunLine({
  thread,
  title,
  waiting,
  mark,
  machine,
}: {
  /** The id of the thread. */
  thread: string
  title: string
  /** The turn waits for an answer of the owner. */
  waiting: boolean
  mark: { label: string; repository: string | undefined } | null
  /** The key of the machine that runs it. */
  machine: string
}) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread }}
      data-slot="machine-run"
      className="flex h-9 min-w-0 items-center gap-2.5 rounded-md px-2 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {waiting ? (
        <HourglassIcon aria-hidden className="size-2.5 shrink-0 text-attn" />
      ) : (
        <span
          aria-hidden
          className="size-2.5 shrink-0 animate-spin-slow status-ring rounded-full text-live motion-reduce:animate-none"
        />
      )}
      {mark !== null && (
        <RepoMark
          label={mark.label}
          repository={mark.repository}
          machine={machine}
        />
      )}
      <span className="min-w-0 flex-1 truncate text-ui">{title}</span>
      {/* The summary has no start of the turn, so no time shows. */}
      <span
        className={cn(
          "shrink-0 meta-size",
          waiting ? "text-attn" : "text-live",
        )}
      >
        {waiting ? "Waiting" : "Working"}
      </span>
    </Link>
  )
}

// --- This Mac ---------------------------------------------------------------

/**
 * The threads of this Mac with an open turn, also one that waits for an
 * approval. "Live runs" on the card counts this list. The count of the runner
 * can be higher: it includes an archived thread whose turn is still open.
 */
function macThreads(threads: readonly ListThread[]): ListThread[] {
  return threads.filter(
    ({ place, summary }) =>
      place === "mac" &&
      (summary.state === "running" || summary.state === "waiting"),
  )
}

export function ThisMacCard() {
  const runner = useRunnerView()
  const { data: info } = useQuery(protocolInfoQuery)
  const snapshot = useThreadListSnapshot()
  const live = macThreads(snapshot.threads)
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
      {on && <MachineNumbersRow machine={HOME} runs={live.length} />}
      {live.length === 0 ? (
        <NoRuns />
      ) : (
        <div className={machineBox.runs}>
          {live.map((thread) => {
            const label =
              thread.summary.place.repository ??
              projectTop(thread.summary.place) ??
              ""
            return (
              <RunLine
                key={thread.summary.id}
                thread={thread.summary.id}
                title={titleOf(thread.summary)}
                waiting={thread.summary.state === "waiting"}
                machine={thread.source}
                mark={
                  label === ""
                    ? null
                    : {
                        label: label.split("/").at(-1) ?? label,
                        repository: thread.summary.place.repository,
                      }
                }
              />
            )
          })}
        </div>
      )}
    </section>
  )
}

// --- Machines over SSH ------------------------------------------------------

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
      {link?.state === "up" && link.runnerId !== null && (
        <MachineNumbersRow machine={machineKey(link.runnerId)} />
      )}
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

const cardMenuTrigger =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-accent aria-expanded:text-foreground [&_svg]:size-4"

/**
 * The Machines screen of the shell. A page from the door of a runner shows
 * `DoorMachines`, and a page with no machine has no cards.
 */
export function MachinesScreen() {
  if (shell === undefined) return null
  return (
    <div data-screen="machines" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Machines">
        <AddSshMachine />
      </PageHeader>
      <WorkspaceColumn className="flex flex-col gap-3">
        <ThisMacCard />
        <RemoteMachineCards />
      </WorkspaceColumn>
    </div>
  )
}
