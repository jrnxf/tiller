// "Branch from here" (edit and branch spec 6): the ⋯ menu of a message of the
// owner, the command that makes the new thread, and the message on its way to
// the composer of that thread.
import {
  primeThreadLog,
  type ThreadList,
  type ThreadLog,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { useRouter } from "@tanstack/react-router"
import { CopyIcon, EllipsisIcon, GitBranchIcon } from "lucide-react"
import * as React from "react"

import { handOffMessage } from "./branch-handover"
import { useCanBranch, useThreadActions } from "./thread-actions"
import { handOffPrimedLog } from "./thread-composer"
import { HOME } from "@/api/other-machines"
import { ProtocolError } from "@/api/protocol-client"
import { appDrafts } from "@/api/thread-drafts"
import { useMachineKey } from "@/app/machine"
import { useThreadList } from "@/app/thread-list"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { onLongPress } from "@/lib/long-press"

import type {
  ThreadBranch,
  ThreadUpdateEvent,
} from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

type OwnMessage = ThreadTurn["messages"][number]

/** The longest wait for the log of the new thread, in ms. */
const PRIME_TIMEOUT_MS = 1500

/**
 * The branches on their way, by machine, thread and message. They outlive the
 * page, so a second press never makes a second thread: a press after a lost
 * answer sends the same command, and the runner does each command once.
 */
const branches = new Map<string, { command: ThreadBranch; busy: boolean }>()
const listeners = new Set<() => void>()

function setBranch(
  key: string,
  branch: { command: ThreadBranch; busy: boolean } | null,
) {
  if (branch === null) branches.delete(key)
  else branches.set(key, branch)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Why no answer came, in words that say what to do. */
function reasonOf(error: unknown): string {
  if (error instanceof ProtocolError && error.status < 500) return error.message
  // A failure of the browser has no words for the owner.
  if (error instanceof Error && !/^(Type|Protocol)Error$/.test(error.name)) {
    return error.message
  }
  return "The machine did not answer. Try again."
}

/** Says why there is no branch. `again`: a second press can make it. */
function fail(description: string, again: (() => void) | null): null {
  const id = toast.add({
    title: "Could not make the branch",
    description,
    timeout: 8_000,
    // The message can stand under the toast, so the toast has the press.
    ...(again === null
      ? {}
      : {
          actionProps: {
            children: "Try again",
            onClick: () => {
              toast.close(id)
              again()
            },
          },
        }),
  })
  return null
}

/** The longest wait for the log of a branch that can be in use, in ms. */
const LOOK_MS = 10_000

/**
 * Whether the owner used the branch before the answer came: a message there,
 * or an archive. `made` is the `seq` of the last entry that the runner wrote
 * with the branch.
 */
function inUse({ entries, state }: ThreadLog, made: number): boolean {
  const since = entries.filter(({ seq }) => seq > made)
  const archived = since.findLast(
    ({ event }) =>
      event.type === "thread.update" &&
      (event as ThreadUpdateEvent).archived !== undefined,
  )?.event as ThreadUpdateEvent | undefined
  return (
    since.some(({ turn }) => turn !== null) ||
    (state?.queued.length ?? 0) > 0 ||
    archived?.archived === true
  )
}

/**
 * Whether own words stand in the field of a branch whose answer got lost. The
 * message must not come between, so a press in the menu makes a new branch.
 */
function hasDraft(thread: string): boolean {
  const { text, notes } = appDrafts.read(thread)
  return text.trim() !== "" || notes.length > 0
}

type Branch = {
  thread: string
  /** Its log, or null when it did not come in time. */
  log: ThreadLog | null
}

/**
 * Makes the thread. Gives null after a toast that says why there is none.
 * `again`: a press of "Try again" ends the first press, so own words in the
 * field do not count, and the message comes before them.
 */
async function makeBranch(
  client: ProtocolClient,
  key: string,
  { source, entry }: Pick<ThreadBranch, "source" | "entry">,
  { again, retry }: { again: boolean; retry: () => void },
): Promise<Branch | null> {
  const last = branches.get(key)?.command
  const kept =
    last === undefined || (!again && hasDraft(last.thread)) ? null : last
  const command = kept ?? {
    type: "thread.branch",
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    source,
    entry,
  }
  const { thread } = command
  setBranch(key, { command, busy: true })
  try {
    const answer = await client.command(command)
    if (answer.state === "accepted") {
      // The log up to `live`, so the thread draws in its first frame.
      const log = await primeThreadLog(
        client.thread(thread),
        kept === null ? PRIME_TIMEOUT_MS : LOOK_MS,
      )
      if (log === null && kept !== null) {
        // It can hold the message already: the next press asks again.
        setBranch(key, { command, busy: false })
        return fail("The machine did not answer. Try again.", retry)
      }
      if (log === null || !inUse(log, answer.seq ?? entry - 1))
        return { thread, log }
      branches.delete(key)
      return await makeBranch(client, key, { source, entry }, { again, retry })
    }
    // The runner keeps a refusal for its command, so the next press sends a
    // new one.
    setBranch(key, null)
    if (answer.state !== "refused") {
      return fail("The machine did not answer. Try again.", retry)
    }
    const { code, message } = answer.reason
    return fail(message, code === "branch_failed" ? retry : null)
  } catch (error) {
    // The thread can be there: the next press asks with the same command.
    setBranch(key, { command, busy: false })
    return fail(reasonOf(error), retry)
  }
}

/** The id of the runner of a machine, for a link to a thread of it. */
function runnerOf(list: ThreadList, machine: string): string | undefined {
  return list.snapshot().sources.find(({ config }) => config.key === machine)
    ?.info?.id
}

export type BranchAction = { busy: boolean; start: () => void }

/**
 * "Branch from here" of a message: `entry` is the `seq` of its entry, or null
 * for a message with no exact point. Null: the message has no such item.
 */
export function useBranchMessage(
  message: OwnMessage,
  entry: number | null,
): BranchAction | null {
  const can = useCanBranch(entry)
  const actions = useThreadActions()
  const machine = useMachineKey()
  const list = useThreadList()
  const router = useRouter()
  const source = actions?.threadId ?? ""
  const key = `${machine} ${source} ${entry}`
  const busy = React.useSyncExternalStore(
    subscribe,
    () => branches.get(key)?.busy === true,
  )
  if (!can || actions === null || entry === null) return null
  const { client } = actions

  async function run(entry: number, again = false) {
    if (branches.get(key)?.busy === true) return
    const page = router.state.location.pathname
    // Words of the owner in any field since the press. Another page in the
    // middle of a word sends the rest of it to the wrong field.
    let wrote = false
    const press = new AbortController()
    // A field that takes a paste itself sends no "beforeinput" for it.
    for (const type of ["beforeinput", "paste"]) {
      window.addEventListener(type, () => (wrote = true), {
        capture: true,
        signal: press.signal,
      })
    }
    const made = await makeBranch(
      client,
      key,
      { source, entry },
      { again, retry: () => void run(entry, true) },
    )
    press.abort()
    if (made === null) return
    const { thread, log } = made
    if (handOffMessage(thread, message)) {
      // The owner is in the branch already, and sees the message come.
      setBranch(key, null)
      return
    }
    if (log !== null) handOffPrimedLog(thread, log)
    setBranch(key, null)
    const runner = machine === HOME ? undefined : runnerOf(list, machine)
    const open = () =>
      void router.navigate({
        to: "/threads/$threadId",
        params: { threadId: thread },
        // No list names the new thread yet, so the link names its machine.
        search: runner === undefined ? {} : { machine: runner },
      })
    if (router.state.location.pathname === page && !wrote) {
      open()
      return
    }
    // The owner writes, or went to another page, and stays there.
    const id = toast.add({
      title: "The branch is ready",
      description: "Your message is in its field.",
      timeout: 8_000,
      actionProps: {
        children: "Open",
        onClick: () => {
          toast.close(id)
          open()
        },
      },
    })
  }
  return { busy, start: () => void run(entry) }
}

/** The point of a long press, as the anchor of the menu. */
const pointAnchor = (x: number, y: number) => ({
  getBoundingClientRect: () => DOMRect.fromRect({ x, y, width: 0, height: 0 }),
})

/** The branch of a message, and the bubble that a long press opens it on. */
export type MessageMenuOf = {
  branch: BranchAction
  bubble: React.RefObject<HTMLElement | null>
}

/**
 * The ⋯ button of a message, and its menu. A long press on `bubble` opens the
 * same menu under the finger. While the branch is in work, a mark that turns
 * stands in the box of the button, so nothing moves.
 */
export function MessageMenu({
  text,
  branch,
  bubble,
  className,
}: MessageMenuOf & {
  /** What "Copy message" copies. Empty for a message of files alone. */
  text: string
  className?: string
}) {
  const [open, setOpen] = React.useState(false)
  const [point, setPoint] = React.useState<ReturnType<
    typeof pointAnchor
  > | null>(null)
  React.useEffect(() => {
    const element = bubble.current
    if (element === null) return
    return onLongPress(element, (x, y) => {
      setPoint(pointAnchor(x, y))
      setOpen(true)
    })
  }, [bubble])
  const { busy } = branch
  const label = busy ? "Making the branch" : "Message actions"
  return (
    <DropdownMenu
      open={open && !busy}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setPoint(null)
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            variant="quiet"
            size="icon-xs"
            className={className}
            aria-label={label}
            title={label}
            aria-busy={busy}
            aria-disabled={busy}
            data-command="message-actions"
          />
        }
      >
        {busy ? (
          <Spinner aria-hidden role="presentation" />
        ) : (
          <EllipsisIcon aria-hidden />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-slot="message-menu"
        align="end"
        {...(point === null ? {} : { anchor: point, align: "start" })}
        className="w-auto min-w-44 pointer-coarse:**:[[role=menuitem]]:min-h-11"
      >
        <DropdownMenuItem
          data-command="branch-from-here"
          onClick={() => {
            setOpen(false)
            branch.start()
          }}
        >
          <GitBranchIcon aria-hidden />
          Branch from here
        </DropdownMenuItem>
        {text !== "" && (
          <DropdownMenuItem
            data-command="copy-message"
            onClick={() => {
              navigator.clipboard.writeText(text).then(
                () => toast.add({ title: "Message copied", timeout: 3_000 }),
                () =>
                  toast.add({
                    title: "Could not copy the message",
                    description:
                      "This browser gave no access to the clipboard.",
                    timeout: 8_000,
                  }),
              )
            }}
          >
            <CopyIcon aria-hidden />
            Copy message
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
