// The row menu (desktop shell spec 5.17, issue 11): on ⋯ and on a right-click
// of a thin row or a band. Open, Rename, Copy link, Show folder (a thread with
// no folder), Settle, Snooze, Archive and Delete. The menu is the same on both
// kinds of thread: what the host API cannot do shows, off. The Archived view
// gives Unarchive in place of Archive. The thin sidebar shows it in its
// `rowActions` slot.
import {
  isSnoozed,
  snoozeTimes,
  SourceError,
  titleOf,
  type ListThread,
  type SnoozeId,
} from "@jrnxf/tiller/chat/client"
import {
  isSettled,
  isSnoozeHeld,
  TITLE_MAX,
  titleLength,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { useNavigate } from "@tanstack/react-router"
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckCheckIcon,
  EllipsisIcon,
  FolderOpenIcon,
  GitBranchIcon,
  LinkIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SquareArrowOutUpRightIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { LINK_SCHEME } from "../../../desktop/contract"
import { HOME } from "@/api/other-machines"
import { useOwnMachine } from "@/api/own-machine"
import { sourceClient } from "@/api/protocol-source"
import { useThreadList, useThreadListValue } from "@/app/thread-list"
import {
  filesText,
  SHOW_FOLDER,
  useShowFolder,
  useThreadHome,
} from "@/components/thread-home"
import { useFirstThread } from "@/components/thread/first-thread"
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { useClockValue } from "@/lib/clock"
import { keyLabel, keyRow, type KeyId } from "@/lib/keys"
import { onLongPress } from "@/lib/long-press"
import { shell } from "@/lib/shell"
import { togglePin, usePins } from "@/lib/sidebar-rows"
import { cn } from "@/lib/utils"

/** The link of a thread: the app link in the shell, the page in a browser. */
export function threadLink(thread: string): string {
  const path = `threads/${encodeURIComponent(thread)}`
  return shell ? `${LINK_SCHEME}://${path}` : `${location.origin}/${path}`
}

function failed(what: string, error: unknown) {
  // A runner of an older version does not know the command.
  if (error instanceof SourceError && error.code === "command_unknown") {
    toast.add({
      title: "Update tiller on this machine",
      description: `It runs an older version that cannot ${what}.`,
      timeout: 8_000,
    })
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  toast.add({
    title: `Could not ${what}`,
    description: message,
    timeout: 8_000,
  })
}

/** A toast of 5 seconds with Undo, for an act that takes the row away. */
function undoToast(title: string, thread: ListThread, undo: () => void) {
  const id = toast.add({
    title,
    description: titleOf(thread.summary),
    timeout: 5_000,
    data: { undo: true },
    actionProps: {
      children: "Undo",
      onClick: () => {
        toast.close(id)
        undo()
      },
    },
  })
}

/** The toast of each snooze. */
const SNOOZED: Record<SnoozeId, string> = {
  hour: "Snoozed for 1 hour",
  evening: "Snoozed until this evening",
  tomorrow: "Snoozed until tomorrow",
  "next-week": "Snoozed until next week",
}

/**
 * Whether a turn runs or waits for the owner. A settle would not hold: the
 * next entry of the turn would bring the thread back.
 */
export function inTurn({ state }: ThreadSummary): boolean {
  return state === "running" || state === "waiting"
}

/**
 * The actions of a row, each with its toast. The snooze keys use
 * `toggleSnoozed`, and the settle keys use `toggleSettled`.
 */
export function useRowActions() {
  const list = useThreadList()
  return React.useMemo(() => {
    const actions = {
      /** The time counts from the press, not from when the menu opened. */
      async snooze(thread: ListThread, id: SnoozeId) {
        const choice = snoozeTimes(Date.now()).find((time) => time.id === id)
        if (choice === undefined) {
          toast.add({
            title: "That time is past",
            description: "Choose a later time.",
            timeout: 4_000,
          })
          return
        }
        try {
          await list.snooze(thread.summary.id, choice.at)
          // The snooze ended a settle, so its undo settles again.
          undoToast(SNOOZED[id], thread, () => {
            void (isSettled(thread.summary)
              ? actions.resettle(thread)
              : actions.wake(thread))
          })
        } catch (error) {
          failed("snooze the thread", error)
        }
      },
      async wake(thread: ListThread) {
        try {
          await list.wake(thread.summary.id)
        } catch (error) {
          failed("wake the thread", error)
        }
      },
      toggleSnoozed(thread: ListThread) {
        return isSnoozeHeld(thread.summary, Date.now())
          ? actions.wake(thread)
          : actions.snooze(thread, "tomorrow")
      },
      async settle(thread: ListThread) {
        try {
          await list.settle(thread.summary.id)
          // The settle ended a snooze, so its undo snoozes again.
          const { snooze } = thread.summary
          undoToast("Settled", thread, () => {
            void (snooze !== undefined &&
            isSnoozeHeld(thread.summary, Date.now())
              ? actions.resnooze(thread, snooze.until)
              : actions.unsettle(thread))
          })
        } catch (error) {
          failed("settle the thread", error)
        }
      },
      async resettle(thread: ListThread) {
        try {
          await list.settle(thread.summary.id)
        } catch (error) {
          failed("settle the thread", error)
        }
      },
      async resnooze(thread: ListThread, until: number) {
        try {
          await list.snooze(thread.summary.id, until)
        } catch (error) {
          failed("snooze the thread", error)
        }
      },
      async unsettle(thread: ListThread) {
        try {
          await list.unsettle(thread.summary.id)
        } catch (error) {
          failed("un-settle the thread", error)
        }
      },
      async toggleSettled(thread: ListThread) {
        const { summary } = thread
        if (isSettled(summary)) return actions.unsettle(thread)
        if (summary.archived) return
        if (!inTurn(summary)) return actions.settle(thread)
        toast.add({
          title: "The thread cannot settle yet",
          description: "Its turn did not end.",
          timeout: 4_000,
        })
      },
      async archive(thread: ListThread, archived: boolean) {
        try {
          await list.archive(thread.summary.id, archived)
          if (archived) {
            undoToast("Archived", thread, () => {
              void actions.archive(thread, false)
            })
          }
        } catch (error) {
          failed(
            archived ? "archive the thread" : "unarchive the thread",
            error,
          )
        }
      },
      async remove(thread: ListThread) {
        try {
          await list.remove(thread.summary.id)
        } catch (error) {
          failed("delete the thread", error)
        }
      },
      /** False when the runner took no name. The owner sees why. */
      async rename(thread: ListThread, title: string): Promise<boolean> {
        try {
          await list.rename(thread.summary.id, title)
          return true
        } catch (error) {
          failed("rename the thread", error)
          return false
        }
      },
    }
    return actions
  }, [list])
}

/**
 * What the keys of Settle and Snooze act on: the marked row of the full list,
 * or the open thread. A row menu shows only a key that works on its row.
 */
export const RowKeysContext = React.createContext<{
  fullList: boolean
  openThread: string | undefined
}>({ fullList: false, openThread: undefined })

const labelOfKey = (id: KeyId) => keyLabel(keyRow(id).chord)

/** The labels of the keys that settle and snooze the thread of a row. */
function useRowKeys(thread: string): { settle: string; snooze: string } | null {
  const { fullList, openThread } = React.useContext(RowKeysContext)
  if (fullList)
    return { settle: labelOfKey("settle"), snooze: labelOfKey("snooze") }
  if (thread !== openThread) return null
  return {
    settle: labelOfKey("thread-settle"),
    snooze: labelOfKey("thread-snooze"),
  }
}

/** "Pin" or "Unpin": the pins are on this device. */
function PinItem({ thread }: { thread: string }) {
  const pinned = usePins().includes(thread)
  return (
    <DropdownMenuItem data-command="pin" onClick={() => togglePin(thread)}>
      {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
      {pinned ? "Unpin" : "Pin"}
    </DropdownMenuItem>
  )
}

/** On the content of a menu: a finger gets rows of 44px. */
export const TOUCH_ROWS = "pointer-coarse:**:[[role=menuitem]]:min-h-11"

const MINUTE_MS = 60_000

/**
 * The times of "Snooze until". It mounts when its menu opens, and the times
 * follow the clock while it is open. `shortcut` is the key that snoozes this
 * row until tomorrow.
 */
function SnoozeTimes({
  shortcut,
  onPick,
}: {
  shortcut: string | undefined
  onPick: (id: SnoozeId) => void
}) {
  const minute = useClockValue((now) => Math.floor(now / MINUTE_MS))
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>Snooze until</DropdownMenuLabel>
      {snoozeTimes(minute * MINUTE_MS).map(({ id, label, time }) => (
        <DropdownMenuItem
          key={id}
          data-command={`snooze-${id}`}
          onClick={() => onPick(id)}
        >
          {label}
          <span className="ml-auto pl-6 text-xs text-muted-foreground num">
            {time}
          </span>
          {shortcut !== undefined && (
            // Each row holds the room of the key, so the times line up.
            <DropdownMenuShortcut
              aria-hidden={id !== "tomorrow"}
              className={id === "tomorrow" ? "ml-0" : "invisible ml-0"}
            >
              {shortcut}
            </DropdownMenuShortcut>
          )}
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  )
}

/**
 * The ⋯ button: it covers the status of the row on hover, so it has the
 * color of the sidebar under it.
 */
const triggerClass =
  "inline-flex size-6 items-center justify-center rounded-md bg-sidebar text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-sidebar-accent aria-expanded:text-foreground [&_svg]:size-4"

/** The point of a right-click, as the anchor of the menu. */
function pointAnchor(x: number, y: number) {
  return {
    getBoundingClientRect: () =>
      DOMRect.fromRect({ x, y, width: 0, height: 0 }),
  }
}

/** The longest wait of the menu for the folder of a thread, in ms. */
const HOME_WAIT_MS = 150

type PointAnchor = ReturnType<typeof pointAnchor>

/**
 * The row menu. A list can hold thousands of rows, and a menu with its
 * dialogs costs much to draw, so each row first draws only the ⋯ button.
 * The menu mounts when the pointer enters the row, the focus enters it or
 * a right-click lands on it, and then stays.
 */
export function RowMenu({
  thread,
  pins = true,
}: {
  thread: ListThread
  /** False in a list that shows no pins. */
  pins?: boolean
}) {
  const [armed, setArmed] = React.useState(false)
  const [open, setOpen] = React.useState(false)
  const [point, setPoint] = React.useState<PointAnchor | null>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  /** The plain button had the focus when the menu mounted. */
  const refocus = React.useRef(false)

  React.useEffect(() => {
    const row = trigger.current?.closest(
      '[data-slot="thread-row"], [data-slot="phone-row"]',
    )
    if (!(row instanceof HTMLElement)) return
    // A touch has no hover: its tap on the plain button mounts the menu
    // open, so the button does not change under the finger.
    // A pointer enter is a continuous event, so React draws the swap in a
    // later task. A press that lands before that task goes to the plain
    // button, and its release goes to the new one: the click is lost.
    // flushSync draws the swap before the press can come.
    const onEnter = (event: PointerEvent) => {
      if (event.pointerType !== "touch") flushSync(() => setArmed(true))
    }
    const onFocus = (event: FocusEvent) => {
      const button = trigger.current
      if (event.target === button && button !== null) {
        // A press focuses the button before its click. A swap of the button
        // in the press would lose the click, so the click mounts the menu.
        if (!button.matches(":focus-visible")) return
        refocus.current = true
      }
      setArmed(true)
    }
    const openAt = (x: number, y: number) => {
      setPoint(pointAnchor(x, y))
      setArmed(true)
      setOpen(true)
    }
    // A right-click on the row opens the menu at the pointer.
    const onContext = (event: MouseEvent) => {
      // A finger that opened it already.
      if (event.defaultPrevented) return
      event.preventDefault()
      openAt(event.clientX, event.clientY)
    }
    // A long press does too. It listens first.
    const stopLongPress = onLongPress(row, openAt)
    row.addEventListener("pointerenter", onEnter)
    row.addEventListener("focusin", onFocus)
    row.addEventListener("contextmenu", onContext)
    return () => {
      row.removeEventListener("pointerenter", onEnter)
      row.removeEventListener("focusin", onFocus)
      row.removeEventListener("contextmenu", onContext)
      stopLongPress()
    }
  }, [])

  // The menu button takes the place of the plain one: it keeps the focus.
  React.useLayoutEffect(() => {
    if (!armed || !refocus.current) return
    refocus.current = false
    trigger.current?.focus({ preventScroll: true })
  }, [armed])

  if (!armed) {
    return (
      <button
        ref={trigger}
        type="button"
        data-slot="row-menu-trigger"
        aria-label={`Actions for ${titleOf(thread.summary)}`}
        aria-haspopup="menu"
        aria-expanded={false}
        className={triggerClass}
        onClick={() => {
          setArmed(true)
          setOpen(true)
        }}
      >
        <EllipsisIcon aria-hidden />
      </button>
    )
  }
  return (
    <ArmedRowMenu
      thread={thread}
      pins={pins}
      trigger={trigger}
      open={open}
      setOpen={setOpen}
      point={point}
      setPoint={setPoint}
    />
  )
}

function ArmedRowMenu({
  thread,
  pins,
  trigger,
  open,
  setOpen,
  point,
  setPoint,
}: {
  thread: ListThread
  pins: boolean
  trigger: React.RefObject<HTMLButtonElement | null>
  open: boolean
  setOpen: (open: boolean) => void
  point: PointAnchor | null
  setPoint: (point: PointAnchor | null) => void
}) {
  const navigate = useNavigate()
  const actions = useRowActions()
  const [renaming, setRenaming] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)
  // The dialog opened before the count of files: its line keeps its height,
  // so the buttons do not move when the count comes, or comes as none.
  const [countRoom, setCountRoom] = React.useState(false)
  const { summary } = thread
  const snoozed = useThreadListValue((snapshot) =>
    isSnoozed(thread, snapshot.now),
  )
  const archived = summary.archived
  const first = summary.branchOf?.thread
  const firstThread = useFirstThread(first, {
    machine: thread.source,
    client: () => sourceClient(thread),
    enabled: open,
  })
  const machine = useOwnMachine(thread.source)
  const { home, settled, refresh } = useThreadHome({
    thread: summary.id,
    place: summary.place,
    client: () => sourceClient(thread),
    part: "menu",
  })
  const folder = useShowFolder({
    thread: summary.id,
    home,
    thisMac: thread.source === HOME,
  })
  const known =
    settled &&
    (first === undefined ||
      (firstThread.state !== "asks" && !firstThread.reads))
  // An item that comes into an open menu, or leaves it, moves Delete under the
  // pointer. So the menu waits a moment for the folder and the first thread,
  // and keeps the items that it opened with.
  const [late, setLate] = React.useState(false)
  React.useEffect(() => {
    if (!open || known) return
    const timer = setTimeout(() => setLate(true), HOME_WAIT_MS)
    return () => clearTimeout(timer)
  }, [open, known])
  const shown = open && (known || late)
  const [items, setItems] = React.useState({
    shown: false,
    folder: false,
    first: false,
  })
  if (items.shown !== shown) {
    setItems(
      shown
        ? {
            shown,
            folder: settled && home !== null,
            first: first !== undefined && firstThread.state !== "deleted",
          }
        : { ...items, shown },
    )
  }

  const keys = useRowKeys(summary.id)
  const settleKey = keys && (
    <DropdownMenuShortcut>{keys.settle}</DropdownMenuShortcut>
  )
  const snoozeKey = keys && (
    <DropdownMenuShortcut>{keys.snooze}</DropdownMenuShortcut>
  )
  return (
    <>
      <DropdownMenu
        open={shown}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) refresh()
          else {
            setPoint(null)
            setLate(false)
          }
        }}
      >
        <DropdownMenuTrigger
          ref={trigger}
          data-slot="row-menu-trigger"
          render={
            <button
              type="button"
              aria-label={`Actions for ${titleOf(summary)}`}
              className={triggerClass}
            />
          }
        >
          <EllipsisIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-slot="row-menu"
          align="end"
          {...(point === null ? {} : { anchor: point, align: "start" })}
          className={cn("w-auto min-w-52", TOUCH_ROWS)}
        >
          <DropdownMenuItem
            onClick={() =>
              void navigate({
                to: "/threads/$threadId",
                params: { threadId: summary.id },
              })
            }
          >
            <SquareArrowOutUpRightIcon aria-hidden />
            Open
          </DropdownMenuItem>
          {first !== undefined && items.first && (
            <DropdownMenuItem
              data-command="open-first-thread"
              onClick={() =>
                void navigate({
                  to: "/threads/$threadId",
                  params: { threadId: first },
                })
              }
            >
              <GitBranchIcon aria-hidden />
              Open the first thread
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setRenaming(true)}>
            <PencilIcon aria-hidden />
            Rename…
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              navigator.clipboard.writeText(threadLink(summary.id)).then(
                () => toast.add({ title: "Link copied", timeout: 3_000 }),
                (error: unknown) => failed("copy the link", error),
              )
            }}
          >
            <LinkIcon aria-hidden />
            Copy link
          </DropdownMenuItem>
          {pins && summary.parent === undefined && !archived && (
            <PinItem thread={summary.id} />
          )}
          {home !== null && items.folder && (
            <DropdownMenuItem data-slot={SHOW_FOLDER} onClick={folder.show}>
              <FolderOpenIcon aria-hidden />
              Show folder
              <span className="ml-auto pl-4 text-xs text-muted-foreground num">
                {filesText(home)}
              </span>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {isSettled(summary) ? (
            <DropdownMenuItem onClick={() => void actions.unsettle(thread)}>
              <Undo2Icon aria-hidden />
              Un-settle
              {settleKey}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={archived || inTurn(summary)}
              onClick={() => void actions.settle(thread)}
            >
              <CheckCheckIcon aria-hidden />
              Settle
              {settleKey}
            </DropdownMenuItem>
          )}
          {snoozed ? (
            <DropdownMenuItem onClick={() => void actions.wake(thread)}>
              <AlarmClockOffIcon aria-hidden />
              Wake now
              {snoozeKey}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-command="snooze-until">
                <AlarmClockIcon aria-hidden />
                Snooze until
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                data-slot="snooze-menu"
                className={cn("min-w-56", TOUCH_ROWS)}
              >
                <SnoozeTimes
                  shortcut={keys?.snooze}
                  onPick={(id) => void actions.snooze(thread, id)}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem
            onClick={() => void actions.archive(thread, !archived)}
          >
            {archived ? (
              <ArchiveRestoreIcon aria-hidden />
            ) : (
              <ArchiveIcon aria-hidden />
            )}
            {archived ? "Unarchive" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => {
              setCountRoom(!settled)
              refresh()
              setDeleting(true)
            }}
          >
            <Trash2Icon aria-hidden />
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {folder.dialog}
      <RenameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title={storedNameOf(summary)}
        onRename={(title) => actions.rename(thread, title)}
      />
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent data-slot="delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this thread?</AlertDialogTitle>
            <AlertDialogDescription>
              “{titleOf(summary)}” and its log leave {machine.inline}. You
              cannot undo this.
              {/* The runner deletes the folder with the thread. */}
              {home !== null && home.files > 0 ? (
                <span data-slot="delete-files" className="mt-2 block">
                  This also deletes {filesText(home)} in the folder of this
                  chat.
                </span>
              ) : (
                countRoom && (
                  <span aria-hidden className="mt-2 block">
                    &nbsp;
                  </span>
                )
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDeleting(false)
                void actions.remove(thread)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** The stored name of a thread, with its marks: the start of a rename. */
export function storedNameOf(summary: Pick<ThreadSummary, "title">): string {
  return summary.title?.trim() || "New thread"
}

/**
 * The name that a rename field holds. A name that is too long stays whole in
 * the field: a field that cuts it lost the end of the name with no word.
 */
export function readName(text: string): {
  next: string
  valid: boolean
  /** Why the name cannot go. An empty name has no words. */
  trouble: string | null
} {
  const next = text.trim()
  const length = titleLength(next)
  const long = length > TITLE_MAX
  return {
    next,
    valid: next !== "" && !long,
    trouble: long
      ? `Use ${TITLE_MAX} characters or fewer. This name has ${length}.`
      : null,
  }
}

/**
 * The dialog of Rename, for the row menu and for the palette. It stays open
 * until the runner takes the name, so a refused name keeps its words.
 */
export function RenameDialog({
  open,
  onOpenChange,
  title,
  onRename,
  finalFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The stored title, with its marks. */
  title: string
  /** Gives false when the runner took no name. */
  onRename: (title: string) => Promise<boolean>
  /** The element that takes the focus on a close. Left out, the one before. */
  finalFocus?: () => HTMLElement | boolean
}) {
  const helpId = React.useId()
  const [text, setText] = React.useState(title)
  const [sending, setSending] = React.useState(false)
  const [wasOpen, setWasOpen] = React.useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    setSending(false)
    if (open) setText(title)
  }
  const { next, valid, trouble } = readName(text)
  /** Goes up at each close, so a late answer closes no later dialog. */
  const turn = React.useRef(0)
  React.useLayoutEffect(() => {
    if (!open) turn.current++
  }, [open])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="rename-dialog" finalFocus={finalFocus}>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!valid || sending) return
            if (next === title) {
              onOpenChange(false)
              return
            }
            const sent = turn.current
            setSending(true)
            void onRename(next).then((renamed) => {
              if (sent !== turn.current) return
              if (renamed) onOpenChange(false)
              else setSending(false)
            })
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename the thread</DialogTitle>
            <DialogDescription id={helpId} aria-live="polite">
              {trouble ?? "The name shows in the list and on the thread page."}
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Name"
            aria-invalid={trouble !== null || undefined}
            aria-describedby={helpId}
            readOnly={sending}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onFocus={(event) => event.target.select()}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              focusableWhenDisabled
              disabled={!valid || sending}
            >
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
