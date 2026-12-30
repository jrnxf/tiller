// The new threads that wait on this device for the machine (no server spec
// 5.5): the group over the thread list, and the page of one of them. The
// machine did not make the thread yet, so no log and no summary exist.
import {
  folderItem,
  heldMessageOf,
  NO_FOLDER,
  pickOfWorktree,
  outboxDelivery,
  repositoryLabel,
  type OutboxAnswer,
  type Outgoing,
  type UnsentFields,
} from "@jrnxf/tiller/chat/client"
import {
  fileLink,
  mapFileLinks,
  plainLinks,
  plainTitle,
} from "@jrnxf/tiller/chat/protocol"
import { Link, useNavigate, useRouter } from "@tanstack/react-router"
import * as React from "react"

import { PendingMessage } from "./thread-composer"
import {
  outboxAt,
  useAllWaiting,
  useOutbox,
  waitingThreads,
  type WaitingThread,
} from "@/api/outbox"
import { useOwnMachine } from "@/api/own-machine"
import { unsentStore } from "@/api/unsent-threads"
import { newThreadTo } from "@/components/nav"
import { PageHeader } from "@/components/page"
import { PhoneHeader } from "@/components/thread/thread-phone"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

const titleOf = ({ command }: WaitingThread) =>
  plainTitle(plainLinks(command.message.text).trim().split("\n")[0]) ??
  "New thread"

/**
 * The words and the picks of a new thread, as a draft. This device gave its
 * files to the machine, so the draft has their names only, and says so.
 */
function draftOf({ machine, command }: WaitingThread): UnsentFields {
  const { place, message } = command
  const { folder, repository } = place
  // The id of an attachment is its hash: two files can have the same one.
  const files = (message.attachments ?? []).map((file) => ({
    ...file,
    key: crypto.randomUUID(),
  }))
  return {
    text: mapFileLinks(message.text, ({ file: id, name }) => {
      const same = files.filter((file) => file.id === id)
      const file = same.find((one) => one.name === name) ?? same[0]
      return file === undefined ? name : fileLink({ file: file.key, name })
    }),
    files: files.map(({ key, name, kind, bytes }) => ({
      key,
      name,
      type: kind === "image" ? "image/png" : "",
      bytes,
    })),
    machine,
    folder:
      folder === undefined
        ? NO_FOLDER
        : repository === undefined
          ? folderItem(folder)
          : {
              folder,
              repository,
              label: repositoryLabel(place) ?? repository,
            },
    // A default is no pick: the page finds the place again.
    branch:
      command.expects?.picked === false
        ? null
        : pickOfWorktree(command.worktree),
    provider: command.provider,
    model: command.model,
    effort: command.effort ?? null,
    mode: command.permissionMode ?? null,
  }
}

/** What the heading of the group does not say, or null. */
const stateOf = ({ row }: WaitingThread) =>
  row.state === "refused"
    ? "Not started"
    : row.starts > 0
      ? "No answer yet"
      : null

/** The group over the thread list. With no thread that waits, nothing. */
export function WaitingThreads({
  phone = false,
  selected,
  onNavigate,
}: {
  phone?: boolean
  selected?: string | undefined
  onNavigate?: (() => void) | undefined
}) {
  const waiting = waitingThreads(useAllWaiting())
  if (waiting.length === 0) return null
  return (
    <section
      data-slot="waiting-threads"
      className={cn("flex shrink-0 flex-col", phone ? "mt-0.5" : "gap-0.5")}
    >
      <h2
        className={cn(
          "flex h-7 items-center gap-2 text-xs font-semibold text-muted-foreground",
          !phone && "px-2",
        )}
      >
        Waiting
        <span className="meta-size font-normal num">{waiting.length}</span>
      </h2>
      {waiting.map((one) => (
        <Link
          key={one.command.thread}
          to="/threads/$threadId"
          params={{ threadId: one.command.thread }}
          onClick={onNavigate}
          data-slot="waiting-row"
          data-thread={one.command.thread}
          data-selected={selected === one.command.thread || undefined}
          className={cn(
            "flex min-w-0 shrink-0 items-center gap-2 outline-none",
            phone
              ? "border-b py-2.5 text-base/5.5 last:border-b-0 focus-visible:bg-muted active:bg-muted"
              : "rounded-md px-2 py-2 text-sm hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 data-selected:bg-sidebar-accent",
          )}
        >
          <span className="min-w-0 truncate">{titleOf(one)}</span>
          <span
            className={cn(
              "ml-auto shrink-0 text-xs",
              one.row.state === "refused"
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {stateOf(one)}
          </span>
        </Link>
      ))}
    </section>
  )
}

/** The page of a new thread that waits. It ends when the machine makes it. */
export function WaitingThreadPage({
  threadId,
  machine: key,
}: {
  threadId: string
  /** The key of the machine that it waits for. */
  machine: string
}) {
  const { ended } = useOutbox(key)
  const one = waitingThreads(useAllWaiting()).find(
    ({ machine, command }) => machine === key && command.thread === threadId,
  )
  const outbox = outboxAt(key)
  const machine = useOwnMachine(key).inline
  const phone = useIsPhone()
  const navigate = useNavigate()
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // The owner drops it here, so the page leaves by itself.
  const leaving = React.useRef(false)
  const gone = one === undefined
  // The machine made it, or another tab dropped it: the route looks again.
  // The page keeps its words until the thread takes its place.
  const [last, setLast] = React.useState(one)
  if (one !== undefined && one.row !== last?.row) setLast(one)
  const end = last === undefined ? undefined : ended.get(last.row.id)
  React.useEffect(() => {
    if (!gone || leaving.current) return
    if (end === "taken_back" || end === "removed") {
      void navigate({ to: "/", replace: true })
    } else void router.invalidate()
  }, [gone, end, router, navigate])
  const shown = one ?? last
  if (shown === undefined) return null
  const { row, command } = shown
  const message = heldMessageOf(command)
  if (message === null) return null

  /** Runs an act on the thread, and says why it failed. */
  const act = async (work: () => Promise<OutboxAnswer | void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "It did not work. Try again.",
      )
    } finally {
      setBusy(false)
    }
  }

  /** The words go back to the new thread page, as a draft. No thread is left. */
  const leave = () => {
    const draft = crypto.randomUUID()
    unsentStore.write(draft, draftOf(shown))
    void navigate({
      to: newThreadTo(phone),
      search: { draft },
      replace: true,
    })
  }

  const drop = (work: () => Promise<boolean>) =>
    act(async () => {
      leaving.current = true
      const dropped = await work().catch((failure: unknown) => {
        leaving.current = false
        throw failure
      })
      // False: it left for the machine in the meantime, and its line says so.
      if (dropped) leave()
      else leaving.current = false
    })

  const refused = row.state === "refused"
  const outgoing: Outgoing = {
    command: message,
    state: refused ? "refused" : "held",
    reason: row.reason?.message ?? null,
    code: row.reason?.code ?? null,
  }
  const delivery = refused || gone ? null : outboxDelivery(row, machine)
  const place = command.place.folder?.split("/").findLast(Boolean)
  return (
    <div
      data-slot="waiting-thread"
      data-state={row.state}
      className="flex h-full min-h-0 flex-col"
    >
      {phone ? (
        <PhoneHeader title={titleOf(shown)} />
      ) : (
        <PageHeader title={titleOf(shown)} />
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4.5">
        {/* At the foot, where the thread shows the message once it starts. */}
        <div className="mx-auto mt-auto flex w-full max-w-(--chat-width) flex-col gap-4">
          {!refused && place !== undefined && (
            <p className="text-center text-xs text-muted-foreground">
              The thread starts in{" "}
              {command.worktree === undefined
                ? "the checkout"
                : "a new worktree"}{" "}
              of {place}.
            </p>
          )}
          <PendingMessage
            message={outgoing}
            delivery={delivery}
            takeBack={
              delivery?.kind === "waiting"
                ? {
                    label: "Take back",
                    pending: busy,
                    run: () =>
                      void drop(
                        async () => (await outbox?.takeBack(row.id)) === true,
                      ),
                  }
                : undefined
            }
            onRetry={() => void act(async () => outbox?.retry(row.id))}
            onRemove={() =>
              void drop(async () => {
                await outbox?.remove(row.id)
                return true
              })
            }
          />
          {error !== null && (
            <p role="alert" className="self-end text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
