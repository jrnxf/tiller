// The dialogs of the owner's git buttons (owner git spec 5.2 to 5.4): the
// commit of the ticked files, and the pull request of the branch. Each one
// asks for a draft when it opens. The draft comes back in the `gitDraft`
// field of the session, and the dialog takes only the draft of its own ask.
import {
  commitTitle,
  draftLine,
  modelLabelOf,
  splitPath,
  type ChangedFile,
  committable,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"

import type { Command, GitDraft } from "@jrnxf/tiller/chat/protocol"

import type { CommandAnswer } from "@/api/protocol-client"

/** Sends one command of the thread and gives its answer. */
export type SendGit = (command: Command) => Promise<CommandAnswer>

const HOOKS_LINE =
  "Repository hooks do not run for an owner commit. An agent can edit them. CI runs your checks after the push."
const UNSIGNED_LINE = "This commit is not signed."

// The layout of both dialogs, as the start dialog has it: the header and
// the footer stay, and only the body scrolls, so the title and Cancel stay
// in view on a short screen.
const DIALOG =
  "max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg"
// The body scrolls from edge to edge of the dialog. Its padding keeps the
// focus ring of the first field (4px) and the hit area of the Draft switch
// (8px under it) inside, so the body does not scroll when all of it fits.
// No part of it shrinks, so a skeleton keeps the height of its field.
const BODY =
  "-mx-4 -mt-1 -mb-2 flex min-h-0 flex-col gap-4 overflow-y-auto px-4 pt-1 pb-2 [&>*]:shrink-0"

/**
 * The floor of the file list: two rows, or one row for one file. A scroll
 * box can shrink to 0px, so with no floor the only row would go before the
 * body scrolls.
 */
function listFloor(count: number): string {
  if (count > 1) return "min-h-14"
  return count === 1 ? "min-h-7" : ""
}

/**
 * A refusal or the waits line, in the pinned footer: the owner presses the
 * button there, so the line shows in view even when the body scrolls. It
 * sits above the buttons on a narrow screen, and on their left on a wide
 * one. It wraps a long path, so it never makes the footer wider than the
 * dialog. The footer centres the buttons on it when it takes more lines.
 */
function FooterAlert({ line }: { line: string | null }) {
  if (line === null) return null
  return (
    <p
      role="alert"
      className="min-w-0 text-xs wrap-anywhere text-fail sm:order-first sm:mr-auto"
    >
      {line}
    </p>
  )
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * How long the dialog waits for a draft: a bit past the 15s limit of the
 * runner. A draft that another device asked for later, or one that a
 * restart dropped, never names this ask, so the box opens after it.
 */
const DRAFT_DEADLINE_MS = 20_000

/**
 * One ask of the dialog: the id of the `git.draft` command that it sent,
 * and how the ask ended before a draft came. `running` until the hub
 * refuses it or the deadline passes. Only the last ask counts.
 */
export type Ask = { id: string; end: "running" | "refused" | "late" }

/**
 * Ends the ask `id` as `end`. An answer of an earlier ask changes nothing:
 * its fetch can end after "Rewrite" sent the next one.
 */
export function endAsk(
  ask: Ask | null,
  id: string,
  end: "refused" | "late",
): Ask | null {
  if (ask === null || ask.id !== id || ask.end !== "running") return ask
  return { id, end }
}

/**
 * The state of the draft of an ask. Until the session field names the ask,
 * the draft runs. A refused ask fails at once, and a late one fails at the
 * deadline.
 */
export function draftState(
  draft: GitDraft | undefined,
  ask: Ask | null,
): GitDraft["state"] | null {
  if (ask === null) return null
  if (ask.end === "refused") return "failed"
  const state = draft?.command === ask.id ? draft.state : "drafting"
  return state === "drafting" && ask.end === "late" ? "failed" : state
}

/**
 * Sends `git.draft` once when the dialog opens, and again on "Rewrite".
 * The ref keeps a second effect run (React strict mode) from a second ask.
 */
function useAsk(
  thread: string,
  send: SendGit,
  body: () => { kind: "commit" | "pr"; paths?: string[] },
) {
  const [current, setCurrent] = React.useState<Ask | null>(null)
  // No clear on unmount: React strict mode runs that cleanup after the
  // first ask, and a late set on a closed dialog does nothing.
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const ask = React.useCallback(() => {
    const { kind, paths } = body()
    // With no file ticked, nothing can draft: the owner writes the text.
    if (paths !== undefined && paths.length === 0) return
    const id = crypto.randomUUID()
    const end = (how: "refused" | "late") =>
      setCurrent((last) => endAsk(last, id, how))
    setCurrent({ id, end: "running" })
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => end("late"), DRAFT_DEADLINE_MS)
    send({
      id,
      thread,
      type: "git.draft",
      kind,
      ...(paths === undefined ? {} : { paths }),
    }).then(
      (answer) => {
        if (answer.state === "refused") end("refused")
      },
      () => end("refused"),
    )
  }, [thread, send, body])
  const first = React.useRef(false)
  React.useEffect(() => {
    if (first.current) return
    first.current = true
    ask()
  }, [ask])
  return { current, ask }
}

/** The skeleton of a message: a subject line, a blank line, two body lines. */
function MessageSkeleton({ subject }: { subject: boolean }) {
  return (
    <div
      data-slot="git-draft-skeleton"
      className="flex h-48 flex-col gap-2 rounded-lg border border-input px-2.5 py-2.5"
    >
      {subject && <Skeleton className="h-3.5 w-3/5" />}
      <Skeleton className={subject ? "mt-3 h-3 w-11/12" : "h-3 w-11/12"} />
      <Skeleton className="h-3 w-4/5" />
      <Skeleton className="h-3 w-2/5" />
    </div>
  )
}

function DraftNote({
  kind,
  paths,
  draft,
  state,
  onAgain,
  canAgain,
}: {
  kind: GitDraft["kind"]
  /** The ticked paths of a commit draft, for the shape of its skeleton. */
  paths?: readonly string[]
  draft: GitDraft | undefined
  state: GitDraft["state"] | null
  onAgain: () => void
  canAgain: boolean
}) {
  const line =
    state === "ready" && draft !== undefined
      ? draftLine(draft, modelLabelOf)
      : state === "failed"
        ? draftLine({ kind, state }, modelLabelOf)
        : null
  // The skeleton has the shape of the line that comes: the same words,
  // with no text color, so the line takes the same rows on a narrow
  // dialog. The model is the one of the last draft, if any.
  const coming = draftLine(
    {
      kind,
      state: "ready",
      ...(paths === undefined ? {} : { paths }),
      ...(draft?.model === undefined ? {} : { model: draft.model }),
    },
    modelLabelOf,
  )
  return (
    // Under 10rem of room the line takes the whole width and "Rewrite"
    // goes under it, at the right: beside it, the line was one word wide.
    <div className="flex min-h-7 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <p
        data-slot="git-draft-line"
        role={state === "failed" ? "alert" : undefined}
        className="min-w-0 flex-1 basis-40"
      >
        {state === "drafting" ? (
          <Skeleton render={<span />} className="box-decoration-clone">
            <span className="invisible">{coming}</span>
          </Skeleton>
        ) : (
          line
        )}
      </p>
      <Button
        variant="ghost"
        size="xs"
        className="ml-auto"
        onClick={onAgain}
        disabled={!canAgain || state === "drafting"}
      >
        Rewrite
      </Button>
    </div>
  )
}

function messageOf(draft: GitDraft): string {
  const subject = draft.subject ?? ""
  const body = draft.body?.trim() ?? ""
  return body === "" ? subject : `${subject}\n\n${body}`
}

// --- Commit --------------------------------------------------------------------

function CommitForm({
  thread,
  files: liveFiles,
  more,
  head: liveHead,
  draft,
  waits,
  send,
  onDone,
}: {
  thread: string
  files: readonly ChangedFile[]
  more: number
  head: string
  draft: GitDraft | undefined
  waits: string | null
  send: SendGit
  onDone: () => void
}) {
  // The files and the head the owner looks at: a later change makes the
  // runner refuse with head_moved, so the commit holds what was reviewed.
  const [files] = React.useState(liveFiles)
  const [head] = React.useState(liveHead)
  // A name that is not valid text cannot go in a command, and git cannot
  // stat a file in a folder that it cannot search (it refuses the whole
  // commit): both stay out, and the note counts them. A staged removal in
  // a closed folder needs no stat, so it stays in.
  const listed = React.useMemo(() => files.filter(committable), [files])
  // A file in a closed folder gets its own note. In a terminal, only a
  // `git commit` with no paths takes its staged change: a path commit of a
  // staged edit records a deletion.
  const closed = files.filter(
    (file) => !file.unreadable && !committable(file),
  ).length
  const left = more + files.length - listed.length - closed
  const [ticked, setTicked] = React.useState<ReadonlySet<string>>(
    () => new Set(listed.map((file) => file.path)),
  )
  const paths = React.useMemo(
    () => listed.map((file) => file.path).filter((path) => ticked.has(path)),
    [listed, ticked],
  )
  const body = React.useCallback(
    () => ({ kind: "commit" as const, paths }),
    [paths],
  )
  const { current, ask } = useAsk(thread, send, body)
  const state = draftState(draft, current)
  const [message, setMessage] = React.useState("")
  // The ask whose text is in the box: a new ready draft fills it once.
  const [filled, setFilled] = React.useState<string | null>(null)
  if (state === "ready" && draft !== undefined && filled !== draft.command) {
    setFilled(draft.command)
    setMessage(messageOf(draft))
  }
  const [failure, setFailure] = React.useState<string | null>(null)
  const [pending, setPending] = React.useState(false)
  const canCommit =
    waits === null && !pending && paths.length > 0 && /\S/.test(message)

  const commit = () => {
    if (!canCommit) return
    setPending(true)
    setFailure(null)
    send({
      id: crypto.randomUUID(),
      thread,
      type: "git.commit",
      paths,
      message: message.trim(),
      head,
    })
      .then(
        (answer) => {
          if (answer.state === "refused") setFailure(answer.reason.message)
          else onDone()
        },
        (error: unknown) => setFailure(errorText(error)),
      )
      .finally(() => setPending(false))
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{commitTitle(paths.length, listed.length)}</DialogTitle>
        <DialogDescription className="sr-only">
          Pick the files of the commit and write its message.
        </DialogDescription>
      </DialogHeader>
      <div data-slot="git-commit-body" className={BODY}>
        {/* The list gives up its room first on a short screen, down to two
          rows (one row for one file), so the body scrolls only when even
          that does not fit. */}
        <ul
          data-slot="git-commit-files"
          className={`-mx-1 flex max-h-48 shrink! flex-col overflow-y-auto ${listFloor(listed.length)}`}
        >
          {listed.map((file) => {
            const { name, folder } = splitPath(file.path)
            return (
              <li key={file.path}>
                {/* The hit area of the checkbox is taller than the row. Cut
                    at the row, it gives a short list no scrollbar. */}
                <label className="flex h-7 cursor-default items-center gap-2 overflow-hidden rounded-md px-1 hover:bg-muted">
                  <Checkbox
                    aria-label={file.path}
                    checked={ticked.has(file.path)}
                    onCheckedChange={(on) =>
                      setTicked((before) => {
                        const next = new Set(before)
                        if (on) next.add(file.path)
                        else next.delete(file.path)
                        return next
                      })
                    }
                  />
                  <span className="min-w-0 truncate">
                    {name}
                    {folder !== "" && (
                      <span className="ml-1.5 text-muted-foreground">
                        {folder}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
        {(left > 0 || closed > 0) && (
          <div
            data-slot="git-commit-left"
            className="-mt-2 flex flex-col gap-1 text-xs text-muted-foreground"
          >
            {left > 0 && (
              <p>
                {left === 1
                  ? "1 more file is not in this list. Commit it from a terminal."
                  : `${left} more files are not in this list. Commit them from a terminal.`}
              </p>
            )}
            {closed > 0 && (
              <p>
                {closed === 1
                  ? "1 more file is not in this list: its folder is not readable."
                  : `${closed} more files are not in this list: their folders are not readable.`}
              </p>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1">
          {state === "drafting" ? (
            <MessageSkeleton subject />
          ) : (
            <Textarea
              aria-label="Commit message"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              className="field-sizing-fixed h-48 resize-none"
            />
          )}
          <DraftNote
            kind="commit"
            paths={paths}
            draft={draft}
            state={state}
            onAgain={ask}
            canAgain={paths.length > 0 && waits === null}
          />
        </div>
        <div className="flex flex-col gap-1 text-sm text-pretty text-muted-foreground">
          <p>{HOOKS_LINE}</p>
          <p>{UNSIGNED_LINE}</p>
        </div>
      </div>
      <DialogFooter className="sm:items-center">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button onClick={commit} disabled={!canCommit}>
          Commit
        </Button>
        <FooterAlert line={failure ?? waits} />
      </DialogFooter>
    </>
  )
}

/**
 * The commit dialog (owner git spec 5.2). `files` is the uncommitted view
 * of the place, each one ticked first. `waits` is the line of a turn that
 * started while the dialog is open: "Commit" is then off.
 */
export function CommitDialog({
  open,
  onOpenChange,
  onSent,
  ...form
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  thread: string
  files: readonly ChangedFile[]
  more: number
  head: string
  draft: GitDraft | undefined
  waits: string | null
  send: SendGit
  /** The runner took the command. */
  onSent?: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="git-commit-dialog" className={DIALOG}>
        <CommitForm
          {...form}
          onDone={() => {
            onSent?.()
            onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

// --- Pull request -------------------------------------------------------------

function PullRequestForm({
  thread,
  head: liveHead,
  base,
  branch,
  draft,
  waits,
  send,
  onDone,
}: {
  thread: string
  head: string
  base: string | null
  branch: string | null
  draft: GitDraft | undefined
  waits: string | null
  send: SendGit
  onDone: () => void
}) {
  const [head] = React.useState(liveHead)
  const body = React.useCallback(() => ({ kind: "pr" as const }), [])
  const { current, ask } = useAsk(thread, send, body)
  const state = draftState(draft, current)
  const [title, setTitle] = React.useState("")
  const [text, setText] = React.useState("")
  const [isDraft, setIsDraft] = React.useState(false)
  const [filled, setFilled] = React.useState<string | null>(null)
  if (state === "ready" && draft !== undefined && filled !== draft.command) {
    setFilled(draft.command)
    setTitle(draft.title ?? "")
    setText(draft.body ?? "")
  }
  const [failure, setFailure] = React.useState<string | null>(null)
  const [pending, setPending] = React.useState(false)
  const canCreate = waits === null && !pending && /\S/.test(title)
  const switchId = React.useId()

  const create = () => {
    if (!canCreate) return
    setPending(true)
    setFailure(null)
    send({
      id: crypto.randomUUID(),
      thread,
      type: "pr.create",
      title: title.trim(),
      body: text,
      draft: isDraft,
      head,
    })
      .then(
        (answer) => {
          if (answer.state === "refused") setFailure(answer.reason.message)
          else onDone()
        },
        (error: unknown) => setFailure(errorText(error)),
      )
      .finally(() => setPending(false))
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Create a pull request</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {branch !== null && base !== null
            ? `${branch} into ${base}`
            : "The current branch into its base branch"}
        </DialogDescription>
      </DialogHeader>
      <div data-slot="git-pr-body" className={BODY}>
        <div className="flex flex-col gap-2">
          {state === "drafting" ? (
            <>
              <Skeleton data-slot="git-draft-skeleton" className="h-8 w-full" />
              <MessageSkeleton subject={false} />
            </>
          ) : (
            <>
              <Input
                aria-label="Title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
              <Textarea
                aria-label="Body"
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="field-sizing-fixed h-48 resize-none"
              />
            </>
          )}
          <DraftNote
            kind="pr"
            draft={draft}
            state={state}
            onAgain={ask}
            canAgain={waits === null}
          />
        </div>
        <label htmlFor={switchId} className="flex items-center gap-2 text-sm">
          <Switch
            id={switchId}
            checked={isDraft}
            onCheckedChange={setIsDraft}
          />
          Draft
        </label>
      </div>
      <DialogFooter className="sm:items-center">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button onClick={create} disabled={!canCreate}>
          Create PR
        </Button>
        <FooterAlert line={failure ?? waits} />
      </DialogFooter>
    </>
  )
}

/** The pull request dialog (owner git spec 5.3). */
export function PullRequestDialog({
  open,
  onOpenChange,
  onSent,
  ...form
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  thread: string
  head: string
  base: string | null
  branch: string | null
  draft: GitDraft | undefined
  waits: string | null
  send: SendGit
  /** The runner took the command. */
  onSent?: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="git-pr-dialog" className={DIALOG}>
        <PullRequestForm
          {...form}
          onDone={() => {
            onSent?.()
            onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
