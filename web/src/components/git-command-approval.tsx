// "Approve this git command?" (runner spec 5.11): a git config can hold a
// setting that makes git run a shell command, outside the thread sandbox.
// The runner refuses a thread with `git_command_unapproved` until the owner
// approves the exact text, on this Mac. The screen shows each command in
// full, the files it names and what the runner checks each time. Only the
// socket of the Mac answers the paths, so a hub or the phone gets no
// "Review" action (`useGitCommandReview`).
import {
  asksApproval,
  beforeRows,
  commandParts,
  RepositoryRefusal,
  shortAge,
  shortPath,
  shownCommands,
  type BeforeRow,
  type CommandPart,
} from "@jrnxf/tiller/chat/client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { FileIcon, FolderIcon, ShieldAlertIcon } from "lucide-react"
import * as React from "react"

import { gitCommandApprovalsQuery } from "@/api/git-commands"
import { useOwnMachine } from "@/api/own-machine"
import { useMachineKey } from "@/app/machine"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useClockValue } from "@/lib/clock"
import { atDoor } from "@/lib/shell"
import { cn } from "@/lib/utils"

import type { GitCommand, GitCommandFile } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** The paths of the approvals that the screen reads. */
export type GitCommandClient = Pick<
  ProtocolClient,
  "gitCommands" | "approveGitCommands" | "gitCommandApprovals"
>

// Two machines can have the same path, and each one has its own commands.
const listKey = (machine: string, folder: string) =>
  ["git-commands", machine, "folder", folder] as const
const approvalsKey = (machine: string) =>
  ["git-commands", machine, "approvals"] as const

function listQuery(client: GitCommandClient, machine: string, folder: string) {
  return {
    queryKey: listKey(machine, folder),
    queryFn: () => client.gitCommands(folder),
    retry: false,
  }
}

/**
 * True when a refusal with the code can offer "Review": the source answers
 * the path of the approvals. A hub and an older runner answer 404 (null),
 * and the phone reads the hub, so they show the refusal text only. `active`
 * is false when no refusal with the code shows: then it reads nothing. The
 * door of the runner keeps the path closed, so its page never asks.
 */
export function useGitCommandReview(
  client: GitCommandClient | null,
  folder: string | null | undefined,
  active: boolean,
): boolean {
  const machine = useMachineKey()
  const on = active && !atDoor && client !== null && Boolean(folder)
  const { data } = useQuery({
    queryKey: listKey(machine, folder ?? ""),
    queryFn: () =>
      client === null || !folder ? null : client.gitCommands(folder),
    retry: false,
    enabled: on,
    // A refusal can follow an approval on another screen: read it again.
    refetchOnMount: "always",
  })
  return on && data !== undefined && data !== null
}

/** The text of a refusal or a failed request. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The runner did not answer."
}

/** The last part of a path, as the label of a repository. */
function nameOf(folder: string): string {
  return folder.split("/").findLast((part) => part !== "") ?? folder
}

export function GitCommandApproval({
  client,
  folder,
  thread,
  onApproved,
  onCancel,
}: {
  client: GitCommandClient
  /** The folder of the refused thread. Null: the screen is closed. */
  folder: string | null
  /** The thread that waits: "New thread", or its title. */
  thread: React.ReactNode
  /** No command waits now: the caller starts or retries the thread. */
  onApproved: () => void
  /** "Not now": the screen closes, and the draft stays. */
  onCancel: () => void
}) {
  // The folder and the thread line stay while the screen closes, so its
  // text does not jump.
  const [shown, setShown] = React.useState(folder)
  if (folder !== null && folder !== shown) setShown(folder)
  const [shownThread, setShownThread] = React.useState(thread)
  if (folder !== null && thread !== shownThread) setShownThread(thread)
  const open = folder !== null
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
    >
      <AlertDialogContent
        data-slot="git-command-approval"
        className="flex max-h-[calc(100dvh-2rem)] flex-col data-[size=default]:sm:max-w-lg"
      >
        {shown !== null && (
          <ApprovalBody
            client={client}
            folder={shown}
            thread={shownThread}
            open={open}
            onApproved={onApproved}
          />
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ApprovalBody({
  client,
  folder,
  thread,
  open,
  onApproved,
}: {
  client: GitCommandClient
  folder: string
  thread: React.ReactNode
  open: boolean
  onApproved: () => void
}) {
  const queries = useQueryClient()
  const machine = useMachineKey()
  const { inline: machineName } = useOwnMachine()
  const list = useQuery({
    ...listQuery(client, machine, folder),
    enabled: open,
    refetchOnMount: "always",
  })
  // The times of the texts approved before. A failed read shows no time.
  const approvals = useQuery({
    queryKey: approvalsKey(machine),
    queryFn: () => client.gitCommandApprovals(),
    enabled: open,
    retry: false,
  })
  const [approving, setApproving] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const data = list.data ?? null
  const commands = data === null ? [] : shownCommands(data)
  const waiting = commands.filter(asksApproval)

  async function approve(picked: readonly GitCommand[]) {
    if (data === null || approving !== null || picked.length === 0) return
    setApproving(picked.map(idOf).join("\n"))
    setError(null)
    try {
      const next = await client.approveGitCommands(data.folder, picked)
      queries.setQueryData(listKey(machine, folder), next)
      void queries.invalidateQueries({ queryKey: approvalsKey(machine) })
      // Settings lists the approvals too, under its own key.
      void queries.invalidateQueries({
        queryKey: gitCommandApprovalsQuery.queryKey,
      })
      // The thread starts when no command waits, and none is blocked.
      if (shownCommands(next).length === 0) onApproved()
    } catch (failure) {
      // The config changed, or a command is blocked now: read it again,
      // so the screen shows what the runner holds.
      if (failure instanceof RepositoryRefusal && failure.status < 500) {
        void list.refetch()
      }
      setError(reasonOf(failure))
    } finally {
      setApproving(null)
    }
  }

  const loading = list.isPending
  const failed = !loading && (list.isError || data === null)
  const one = waiting.length === 1 ? waiting[0] : undefined
  const head = headOf(commands, waiting)

  return (
    <>
      <AlertDialogHeader className="shrink-0">
        <AlertDialogMedia tone="attn" className="mb-0">
          <ShieldAlertIcon aria-hidden />
        </AlertDialogMedia>
        <AlertDialogTitle>{head.title}</AlertDialogTitle>
        <AlertDialogDescription>{head.line}</AlertDialogDescription>
      </AlertDialogHeader>
      <div
        data-slot="git-command-approval-body"
        // The ring of a focused button inside stays in the box.
        className="-mx-1 grid min-h-0 gap-3.5 overflow-y-auto px-1"
      >
        {loading ? (
          <ApprovalSkeleton />
        ) : failed ? (
          <p
            role="alert"
            data-slot="git-command-approval-failed"
            className="flex flex-wrap items-center gap-2 text-sm text-destructive"
          >
            The commands did not load.
            <Button
              size="xs"
              variant="outline"
              onClick={() => void list.refetch()}
            >
              Try again
            </Button>
          </p>
        ) : (
          <>
            <dl className={FACTS}>
              <dt className="text-muted-foreground">Repository</dt>
              <dd className="min-w-0 wrap-anywhere">
                {nameOf(folder)}{" "}
                <span className="font-mono text-xs text-muted-foreground">
                  {folder}
                </span>
              </dd>
              <dt className="text-muted-foreground">Thread</dt>
              <dd className="min-w-0 truncate">{thread}</dd>
              {commands.length === 1 && commands[0] !== undefined && (
                <CommandFacts
                  command={commands[0]}
                  folder={data?.folder ?? folder}
                />
              )}
            </dl>
            {commands.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Each command has your yes now.
              </p>
            ) : (
              commands.map((command) => (
                <CommandBlock
                  key={idOf(command)}
                  command={command}
                  folder={data?.folder ?? folder}
                  before={beforeRows(command, approvals.data)}
                  facts={commands.length > 1}
                  // Each command approves on its own when more than one waits.
                  approve={
                    waiting.length > 1 && asksApproval(command)
                      ? {
                          pending: approving === idOf(command),
                          disabled: approving !== null,
                          run: () => void approve([command]),
                        }
                      : null
                  }
                />
              ))
            )}
            {waiting.length > 0 && (
              <p className="text-ui text-soft-foreground">
                Approve lets git run this exact text in a shell on {machineName}
                , outside the thread sandbox. A new text asks again.
              </p>
            )}
          </>
        )}
        {error !== null && (
          <p
            role="alert"
            data-slot="git-command-approval-error"
            className="text-sm text-destructive"
          >
            {error}
          </p>
        )}
      </div>
      <AlertDialogFooter className="mt-0.5 shrink-0 sm:items-center">
        <span className="text-xs text-muted-foreground sm:mr-auto">
          {one !== undefined && one.before.length > 0
            ? "Approve replaces the text you approved before."
            : "Settings lists each approval, to remove it later."}
        </span>
        <AlertDialogCancel autoFocus>Not now</AlertDialogCancel>
        {one !== undefined && (
          <Button
            data-slot="git-command-approve"
            disabled={approving !== null}
            onClick={() => void approve([one])}
          >
            Approve
          </Button>
        )}
        {!loading && !failed && commands.length === 0 && (
          <Button data-slot="git-command-continue" onClick={onApproved}>
            Continue
          </Button>
        )}
      </AlertDialogFooter>
    </>
  )
}

const FACTS =
  "m-0 grid grid-cols-[minmax(4.5rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui"

/** One command of a folder: its file, its key and its text. */
function idOf(command: GitCommand): string {
  return `${command.file}\n${command.key}\n${command.value}`
}

/** The title and the line under it, for what the screen lists. */
function headOf(
  commands: readonly GitCommand[],
  waiting: readonly GitCommand[],
): { title: string; line: React.ReactNode } {
  const one = waiting.length === 1 ? waiting[0] : undefined
  if (waiting.length > 1) {
    return {
      title: `Approve ${waiting.length} git commands?`,
      line: "The thread waits. tiller cannot check these commands, so each one needs your yes once.",
    }
  }
  if (one !== undefined && one.before.length > 0) {
    return {
      title: "Approve the changed git command?",
      line: (
        <>
          The text of <code className="font-mono">{one.key}</code> is not the
          text you approved, so tiller asks again.
        </>
      ),
    }
  }
  if (one?.state === "changed") {
    return {
      title: "Approve this git command again?",
      line: (
        <>
          A file that <code className="font-mono">{one.key}</code> names changed
          after your yes. A thread may have written it, so read the file before
          you approve.
        </>
      ),
    }
  }
  if (one === undefined && commands.length > 0) {
    return {
      title:
        commands.length === 1
          ? "This git command cannot run"
          : "These git commands cannot run",
      line: "No approval can take it. Remove it from the config to start the thread.",
    }
  }
  return {
    title: "Approve this git command?",
    line: "The thread waits. tiller cannot check this command, so it needs your yes once.",
  }
}

function CommandFacts({
  command,
  folder,
}: {
  command: GitCommand
  folder: string
}) {
  return (
    <>
      <dt className="text-muted-foreground">File</dt>
      <dd className="min-w-0 wrap-anywhere">
        <code className="font-mono text-xs" title={command.file}>
          {shortPath(command.file, folder)}
        </code>
      </dd>
      <dt className="text-muted-foreground">Key</dt>
      <dd className="min-w-0 wrap-anywhere">
        <code className="font-mono text-xs">{command.key}</code>
      </dd>
    </>
  )
}

function CommandBlock({
  command,
  folder,
  before,
  facts,
  approve,
}: {
  command: GitCommand
  folder: string
  before: readonly BeforeRow[]
  /** More than one command: each block names its own file and key. */
  facts: boolean
  /** Its own "Approve", when more than one command waits. */
  approve: { pending: boolean; disabled: boolean; run: () => void } | null
}) {
  const last = before.at(-1)?.value
  return (
    <section
      data-slot="git-command"
      data-key={command.key}
      data-state={command.state}
      className={cn("grid gap-3", facts && "border-t pt-3.5")}
    >
      {facts && (
        <div className="flex items-start gap-3">
          <dl className={cn(FACTS, "min-w-0 flex-1")}>
            <CommandFacts command={command} folder={folder} />
          </dl>
          {approve !== null && (
            <Button
              size="sm"
              variant="outline"
              data-slot="git-command-approve"
              disabled={approve.disabled}
              onClick={approve.run}
            >
              Approve
            </Button>
          )}
        </div>
      )}
      {before.map((row) => (
        <div key={row.value}>
          <CommandLabel
            label="You approved"
            end={row.approvedAt === null ? null : <Ago at={row.approvedAt} />}
          />
          <CommandText parts={commandParts(row.value)} before />
        </div>
      ))}
      <div>
        <CommandLabel
          label={before.length > 0 ? "Now" : "Command"}
          end="as git runs it"
        />
        <CommandText parts={commandParts(command.value, last)} />
      </div>
      {command.state === "blocked" ? (
        <p data-slot="git-command-blocked" className="text-ui text-destructive">
          tiller cannot tell which files this command runs, so no approval can
          take it. It may run a file that a thread can write, read code from the
          folder where it runs, or hide a command in a word.
        </p>
      ) : (
        <Checks command={command} />
      )}
    </section>
  )
}

function Ago({ at }: { at: number }) {
  const age = useClockValue((now) => shortAge(now - at))
  return <>{age} ago</>
}

function CommandLabel({ label, end }: { label: string; end: React.ReactNode }) {
  return (
    <p className="mb-1.5 flex items-baseline gap-2 text-xs text-muted-foreground">
      {label}
      {end !== null && <span className="ml-auto num">{end}</span>}
    </p>
  )
}

/**
 * The whole text of a command: never cut, it scrolls. A word breaks only at
 * a space, never after a hyphen. A character that a reader cannot see shows
 * as its code, marked.
 */
function CommandText({
  parts,
  before = false,
}: {
  parts: readonly CommandPart[]
  before?: boolean
}) {
  return (
    <pre
      data-slot={before ? "git-command-before" : "git-command-text"}
      className={cn(
        "m-0 max-h-60 overflow-auto rounded-lg px-2.5 py-2 font-mono text-xs/5 whitespace-pre-wrap",
        before
          ? "border border-dashed border-border-strong text-muted-foreground"
          : "bg-muted text-foreground",
      )}
    >
      {parts.map((part, index) => (
        <span
          // The parts are a fixed list for one text: the index is their key.
          key={index}
          className={cn(
            part.added && "rounded-sm bg-pass/20",
            part.hidden &&
              "rounded-sm bg-attn-soft px-0.5 whitespace-nowrap text-attn",
          )}
        >
          {part.hidden ? part.text : <Words text={part.text} />}
        </span>
      ))}
    </pre>
  )
}

/** Each word in a span that does not wrap, so it breaks only at a space. */
function Words({ text }: { text: string }) {
  return text.split(/(\s+)/).map((word, index) =>
    word === "" || /^\s+$/.test(word) ? (
      word
    ) : (
      // The words are a fixed list for one text: the index is their key.
      <span key={index} className="whitespace-nowrap">
        {word}
      </span>
    ),
  )
}

/** What the runner checks each time a thread starts, even after a yes. */
function Checks({ command }: { command: GitCommand }) {
  const rows = command.files.length + command.placeholders.length
  return (
    <div
      data-slot="git-command-checks"
      className="overflow-hidden rounded-lg border"
    >
      <p className="border-b bg-subtle px-2.5 py-2 text-xs text-muted-foreground">
        tiller checks these each time a thread starts, even after a yes
      </p>
      {rows > 0 && (
        <ul className="m-0 list-none py-1">
          {command.files.map((file) => (
            <li
              key={`${file.word}\n${file.path}`}
              className="flex min-w-0 flex-wrap items-center gap-x-2 px-2.5 py-1 text-xs"
            >
              {file.kind === "folder" ? (
                <FolderIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              ) : (
                <FileIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              )}
              <code
                className="min-w-0 font-mono wrap-anywhere"
                title={file.path}
              >
                {file.word}
              </code>
              <span
                className={cn(
                  "ml-auto pl-1 text-muted-foreground",
                  file.changed && "text-destructive",
                )}
              >
                {fileLine(file)}
              </span>
            </li>
          ))}
          {command.placeholders.map((word) => (
            <li
              key={word}
              className="flex min-w-0 flex-wrap items-center gap-x-2 px-2.5 py-1 text-xs"
            >
              <FileIcon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <code className="min-w-0 font-mono">{word}</code>
              <span className="ml-auto pl-1 text-muted-foreground">
                a file of the work tree, not pinned
              </span>
            </li>
          ))}
        </ul>
      )}
      <p
        className={cn(
          "px-2.5 pb-2 text-xs text-muted-foreground",
          rows === 0 && "pt-2",
        )}
      >
        A file that a thread can write is pinned to what you approve. A
        placeholder file and a program found on the runner PATH are not.
      </p>
    </div>
  )
}

/** What the runner checks of one file, after its word. */
function fileLine(file: GitCommandFile): string {
  if (file.changed) return "changed after your yes"
  if (file.kind === "absent") return "absent now, checked each time"
  if (file.watched) return "pinned, a thread can write it"
  return "outside each thread folder"
}

function ApprovalSkeleton() {
  return (
    <div data-slot="git-command-approval-skeleton" className="grid gap-3.5">
      <div className={FACTS}>
        <Skeleton className="my-1 h-3 w-16" />
        <Skeleton className="my-1 h-3 w-48" />
        <Skeleton className="my-1 h-3 w-12" />
        <Skeleton className="my-1 h-3 w-40" />
        <Skeleton className="my-1 h-3 w-8" />
        <Skeleton className="my-1 h-3 w-24" />
        <Skeleton className="my-1 h-3 w-8" />
        <Skeleton className="my-1 h-3 w-20" />
      </div>
      <div>
        <Skeleton className="mb-1.5 h-3 w-16" />
        <Skeleton className="h-9 w-full" />
      </div>
      <Skeleton className="h-24 w-full" />
    </div>
  )
}
