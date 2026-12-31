// "Branch from here" (edit and branch spec 6): the ⋯ menu of a message of the
// owner, the command that makes the new thread, and the message on its way to
// the composer of that thread.
import {
  primeThreadLog,
  type ThreadList,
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

import type { ThreadBranch } from "@jrnxf/tiller/chat/protocol"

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

/** The machine says in this time what a branch holds. */
const LOOK_MS = 1500

/**
 * Whether the owner works in the branch of a command whose answer got lost.
 * The message must not come between, so the next press makes a new branch.
 * `again`: a press of "Try again" ends the first press, so own words in the
 * field do not count, and the message comes before them.
 */
async function inUse(
  client: ProtocolClient,
  thread: string,
  again: boolean,
): Promise<boolean> {
  const draft = appDrafts.read(thread)
  if (!again && (draft.text.trim() !== "" || draft.notes.length > 0)) {
    return true
  }
  const late = new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new Error("No answer.")), LOOK_MS)
  })
  const look = async () => {
    for (const list of ["exclude", "only"] as const) {
      const row = (await client.threads(list)).find(({ id }) => id === thread)
      // The copied entries do not move a branch, so the time of its last work
      // is the time of its start until the owner sends a message there.
      if (row !== undefined) {
        return (
          row.archived || row.turn !== undefined || row.lastAt !== row.firstAt
        )
      }
    }
    return false
  }
  // With no answer, the same command goes again: that never makes two.
  return Promise.race([look(), late]).catch(() => false)
}

/** Makes the thread. Gives its id, or null after a toast that says why not. */
async function makeBranch(
  client: ProtocolClient,
  key: string,
  { source, entry }: Pick<ThreadBranch, "source" | "entry">,
  { again, retry }: { again: boolean; retry: () => void },
): Promise<string | null> {
  let kept = branches.get(key)?.command
  if (kept !== undefined) {
    setBranch(key, { command: kept, busy: true })
    if (await inUse(client, kept.thread, again)) kept = undefined
  }
  const command = kept ?? {
    type: "thread.branch",
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    source,
    entry,
  }
  setBranch(key, { command, busy: true })
  try {
    const answer = await client.command(command)
    if (answer.state === "accepted") return command.thread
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
    const thread = await makeBranch(
      client,
      key,
      { source, entry },
      { again, retry: () => void run(entry, true) },
    )
    if (thread === null) return
    if (handOffMessage(thread, message)) {
      // The owner is in the branch already, and sees the message come.
      setBranch(key, null)
      return
    }
    // The log up to `live`, so the thread draws in its first frame.
    const log = await primeThreadLog(client.thread(thread), PRIME_TIMEOUT_MS)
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
    if (router.state.location.pathname === page) {
      open()
      return
    }
    // The owner went to another page, and stays there.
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
