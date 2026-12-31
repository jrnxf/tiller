import {
  familyChildrenOf,
  isSnoozed,
  type ListThread,
} from "@jrnxf/tiller/chat/client"
import { isSettled } from "@jrnxf/tiller/chat/protocol"
import {
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router"
import * as React from "react"

import { type MenuCommand } from "../../../desktop/contract"
import { useAutomationChanges } from "@/api/automations"
import { useDevicePush, useMachinePushes } from "@/api/device-push"
import { keepAutomations } from "@/api/keep-automations"
import { HOME } from "@/api/other-machines"
import { useOutboxWake } from "@/api/outbox"
import { hasProtocolSource } from "@/api/protocol-source"
import {
  ThreadListProvider,
  useThreadList,
  useThreadListSnapshot,
} from "@/app/thread-list"
import { ArchivedView } from "@/components/archived-view"
import { bandsOpenMs, useFullList } from "@/components/full-list"
import { KeyList } from "@/components/key-list"
import { newThreadTo, screens } from "@/components/nav"
import { SidebarHiddenContext, SidebarSheetContext } from "@/components/page"
import { Palette, type PaletteActions } from "@/components/palette"
import { PhoneHomeContext } from "@/components/phone-home"
import { DrawerSized } from "@/components/review/drawer-sized"
import {
  inTurn,
  RenameDialog,
  RowKeysContext,
  storedNameOf,
  RowMenu,
  useRowActions,
} from "@/components/row-menu"
import { useRunnerSlots } from "@/components/runner-state"
import { SettingsDialog } from "@/components/settings/settings-dialog"
import { useSettings } from "@/components/settings/use-settings"
import { ThinSidebar } from "@/components/thin-sidebar"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet"
import { Toaster } from "@/components/ui/toast"
import { UpdateRow } from "@/components/update-row"
import { WidthEdge } from "@/components/width-edge"
import { WindowCorner } from "@/components/window-bar"
import {
  OpenGroupContext,
  QuotaButton,
  flashGroup,
} from "@/components/workspace/parts"
import { isPhoneNow, WIDE_QUERY } from "@/hooks/use-media-query"
import { useOpenInEditor } from "@/lib/editor"
import {
  isKey,
  keyTable,
  matchesChord,
  matchesKey,
  menuKeys,
  type KeyRow,
} from "@/lib/keys"
import { ChatTakesLetters } from "@/lib/new-thread-key"
import { keepAskingForOwner } from "@/lib/owner-here"
import { markWhenRead } from "@/lib/quiet-reads"
import {
  BESIDE_FROM,
  drawerNow,
  expandDrawer,
  inDrawer,
  keysGoTo,
  leaveDrawer,
  measureRoom,
  setAppFrame,
  setDrawerHost,
  useDrawer,
} from "@/lib/review-drawer"
import { reviewFocus, useThreadChanged } from "@/lib/review-entry"
import { useReviewRoute } from "@/lib/review-route"
import { atDoor, shell } from "@/lib/shell"
import { openLayer, shortcutKey } from "@/lib/shortcut"
import {
  clampWidth,
  closesAt,
  cssWidth,
  readWidth,
  SIDEBAR,
  SIDEBAR_ROOM_CSS,
  sidebarRoom,
  writeWidth,
} from "@/lib/side-width"
import {
  terminalField,
  terminalShows,
  toggleTerminal,
  useHasTerminal,
} from "@/lib/terminal"
import { useThreadAtEnd } from "@/lib/thread-at-end"
import {
  nextThreadView,
  openThreadId,
  toggleFamilySubagents,
  useThreadView,
} from "@/lib/thread-views"
import { cn } from "@/lib/utils"

/** A value of this device, read before the first paint, so nothing moves. */
function readKept(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeKept(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // No storage: the value lasts until a reload.
  }
}

const HIDDEN_KEY = "tiller:sidebar-hidden"

/** The sidebar that ⌘B hides on a wide window, kept on this device. */
function useSidebarHidden() {
  const [hidden, setHidden] = React.useState(
    () => readKept(HIDDEN_KEY) === "true",
  )
  const set = React.useCallback((next: boolean) => {
    setHidden(next)
    writeKept(HIDDEN_KEY, String(next))
  }, [])
  // One object until `hidden` changes: the context of the sidebar state
  // depends on it, and a new value draws each row of the list again.
  return React.useMemo(() => ({ hidden, set }), [hidden, set])
}

const sidebarCss = (width: number) => cssWidth(SIDEBAR, width, SIDEBAR_ROOM_CSS)

/** The room of the sidebar in a window of this width. */
const roomNow = (windowWidth: number): number =>
  // The review beside the chat keeps its place: a drag cannot push it over
  // the app.
  Math.min(
    sidebarRoom(windowWidth),
    drawerNow().beside ? windowWidth - BESIDE_FROM : windowWidth,
  )

/**
 * The width of the sidebar and its edge. A drag writes the width to the
 * window box and not to the state, so no move draws the rows of the list
 * again. A drag to the edge of the window hides the sidebar, and the same drag
 * back shows it. A hidden sidebar has no edge, and it keeps the width it had
 * before the drag.
 */
function useSidebarWidth(
  { hidden, set }: { hidden: boolean; set: (hidden: boolean) => void },
  box: React.RefObject<HTMLDivElement | null>,
) {
  const [width, setWidth] = React.useState(() => readWidth(SIDEBAR))
  // What the drag shows now, between renders.
  const live = React.useRef({ width, hidden })
  React.useEffect(() => {
    live.current.hidden = hidden
  }, [hidden])
  const show = (next: number) => {
    live.current.width = next
    box.current?.style.setProperty("--sidebar-width", sidebarCss(next))
  }
  const keep = (next: number) => {
    show(next)
    setWidth(next)
    writeWidth(SIDEBAR, next)
  }
  const edge = (
    <WidthEdge
      slot="sidebar-edge"
      label="Width of the sidebar"
      side="left"
      width={hidden ? 0 : width}
      min={SIDEBAR.min}
      maxAt={(room) => clampWidth(SIDEBAR, SIDEBAR.max, roomNow(room))}
      measure={() => clampWidth(SIDEBAR, width, roomNow(window.innerWidth))}
      onDrag={(next) => {
        const close = closesAt(SIDEBAR, next)
        show(
          close ? width : clampWidth(SIDEBAR, next, roomNow(window.innerWidth)),
        )
        if (close === live.current.hidden) return
        live.current.hidden = close
        set(close)
      }}
      onDone={() => {
        if (live.current.width !== width) keep(live.current.width)
      }}
      onReset={() => keep(SIDEBAR.initial)}
      className={cn(
        "z-30 hidden md:block",
        // While a drag hides the sidebar, the edge waits at the side of the
        // window, under the window corner.
        hidden
          ? "top-13 left-0 cursor-e-resize after:left-0 after:translate-x-0"
          : "left-[calc(var(--sidebar-width)-0.25rem)]",
      )}
    />
  )
  return { css: sidebarCss(width), edge, width }
}

const FOCUS_EVENTS = ["focus", "blur", "pageshow", "pagehide"] as const

function subscribeFocus(listener: () => void): () => void {
  for (const name of FOCUS_EVENTS) window.addEventListener(name, listener)
  document.addEventListener("visibilitychange", listener)
  return () => {
    for (const name of FOCUS_EVENTS) window.removeEventListener(name, listener)
    document.removeEventListener("visibilitychange", listener)
  }
}

/** The window shows and has the focus. */
function useWindowFocused(): boolean {
  return React.useSyncExternalStore(
    subscribeFocus,
    () => document.visibilityState === "visible" && document.hasFocus(),
    () => false,
  )
}

/**
 * The owner saw the open thread of this Mac up to its last entry: the view
 * is open, the window has the focus and the last entry is in view
 * (protocol 5.16). A window in the background writes no mark. The window of
 * the Mac app also waits until the owner is at the Mac, and until they make an
 * input after the entry came (quiet-reads.ts): a mark with nobody there keeps
 * the push from the phone. A browser cannot tell. The store writes to the
 * source at most once each 2s for each thread.
 */
function useMarkSeen(thread: string | undefined) {
  const list = useThreadList()
  const snapshot = useThreadListSnapshot()
  const focused = useWindowFocused()
  // A review over the thread hides its end. One beside it does not.
  const beside = useDrawer((drawer) => drawer.beside && !drawer.full)
  const covered = useReviewRoute(thread).review !== null && !beside
  const atEnd = useThreadAtEnd(thread) && !covered
  const open =
    thread === undefined
      ? undefined
      : snapshot.threads.find((row) => row.summary.id === thread)
  const seq = open?.summary.seq
  // A stop of the runner can change the state with no new entry.
  const asks = open?.summary.state !== "running"
  const reads = focused && atEnd
  React.useEffect(() => {
    if (shell === undefined || !reads) return undefined
    return keepAskingForOwner(shell)
  }, [reads])
  React.useEffect(() => {
    if (thread === undefined || seq === undefined) return undefined
    if (!reads) return undefined
    if (shell !== undefined) {
      return markWhenRead({ list, shell, thread, asks })
    }
    list.markSeen(thread).catch(() => {
      // The local mark is kept. Only a source write can fail.
    })
    return undefined
  }, [list, seq, asks, thread, reads])
}

/**
 * The list hears of the open thread: its page stream counts in the cap of
 * the tail streams, and it gets no tail stream (spec 5.10).
 */
function useOpenThread(thread: string | undefined) {
  const list = useThreadList()
  React.useEffect(() => {
    list.setOpenThread(thread ?? null)
  }, [list, thread])
  React.useEffect(() => () => list.setOpenThread(null), [list])
}

/** The "Needs you" row that shows: the one of the sidebar or of the sheet. */
function visibleNeedsYouRow(): HTMLElement | null {
  const rows = document.querySelectorAll<HTMLElement>(
    '[data-slot="needs-you-row"]',
  )
  return [...rows].find((row) => row.checkVisibility()) ?? null
}

/** The row menu of a thin row (spec 5.17). */
function rowMenuOf(thread: ListThread) {
  return <RowMenu thread={thread} />
}

/**
 * A layer over the page that takes the keys: a dialog, a confirm, a menu,
 * the palette or the key list. The sheet of the sidebar in a narrow window
 * is the sidebar, not a layer over it. `but` names a layer that does not count.
 */
function layerOpen(but?: (layer: Element) => boolean): boolean {
  return [...document.querySelectorAll(openLayer)].some(
    (layer) =>
      layer.getAttribute("data-slot") !== "sidebar-sheet" &&
      but?.(layer) !== true,
  )
}

/** The command of a key press with a menu key of the table, or null. */
function menuCommandOf(event: KeyboardEvent): MenuCommand | null {
  for (const row of keyTable as readonly KeyRow[]) {
    if (row.shellOnly === true && !shell) continue
    if (row.menu !== undefined && matchesChord(event, row.chord)) {
      return row.menu
    }
  }
  return null
}

/**
 * The thread after (or before) the open one, in the order of the sidebar:
 * its groups, with the filter on and the folded groups left out, or the
 * rows of the Archived view when it shows. With no open thread, the first
 * one (or the last).
 */
function threadAfter(open: string | undefined, step: 1 | -1): string | null {
  const ids = [
    ...document.querySelectorAll<HTMLElement>(
      '[data-slot="sidebar-aside"] :is([data-slot="thin-row"], [data-slot="need-card"], [data-slot="archived-row"])',
    ),
  ]
    .map((row) => row.dataset.thread)
    .filter((id) => id !== undefined)
  const at = open === undefined ? -1 : ids.indexOf(open)
  const next = at === -1 ? (step === 1 ? 0 : ids.length - 1) : at + step
  return ids[next] ?? null
}

function ShellBody() {
  // A page from the door of a runner posts its push subscription again on each
  // load, to that runner and to each other machine. So the row of each one
  // stays the one of this browser.
  useDevicePush()
  useMachinePushes()
  useAutomationChanges(keepAutomations)
  useOutboxWake()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const openId = openThreadId(pathname)
  const sidebar = useSidebarHidden()
  const box = React.useRef<HTMLDivElement>(null)
  const appBox = React.useCallback((element: HTMLDivElement | null) => {
    box.current = element
    setAppFrame(element)
  }, [])
  const drawerFull = useDrawer((drawer) => drawer.full)
  const drawerMoving = useDrawer((drawer) => drawer.moving)
  const drawerBeside = useDrawer((drawer) => drawer.beside && !drawer.full)
  const sidebarWidth = useSidebarWidth(sidebar, box)
  const navigate = useNavigate()
  const router = useRouter()
  const settingsDialog = useSettings()
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  // The "Needs you" filter of the sidebar and of the sheet: one state, so
  // the palette item sets it for both.
  const [needsOnly, setNeedsOnly] = React.useState(false)
  // The Archived view, in place of the thin sidebar (spec 5.17).
  const [archivedOpen, setArchivedOpen] = React.useState(false)
  // The key list (⌘/).
  const [keysOpen, setKeysOpen] = React.useState(false)
  const openSheet = React.useCallback(() => setSheetOpen(true), [])
  useMarkSeen(openId)
  useOpenThread(openId)
  const fullList = useFullList()
  const { shrink: shrinkFullList, full: fullListOpen } = fullList
  const closeSheet = React.useCallback(() => setSheetOpen(false), [])

  // Another page shrinks the full list: the page opens under it.
  const shownPath = React.useRef(pathname)
  React.useEffect(() => {
    if (shownPath.current === pathname) return
    shownPath.current = pathname
    shrinkFullList()
  }, [pathname, shrinkFullList])

  const hiddenValue = React.useMemo(
    () => ({ hidden: sidebar.hidden, show: () => sidebar.set(false) }),
    [sidebar],
  )

  const rowActions = useRowActions()
  const snapshot = useThreadListSnapshot()
  const openThread =
    openId === undefined
      ? undefined
      : (snapshot.all.find((row) => row.summary.id === openId) ??
        snapshot.archived.find((row) => row.summary.id === openId))

  // The views of the open thread (thread family spec 5.2). A thread with no
  // child thread has only its chat.
  const { view: threadView, show: showThreadView } = useThreadView(openId)
  const {
    review,
    open: openReview,
    close: closeReview,
  } = useReviewRoute(openId)
  const reviewing = review !== null
  const hasChanges = useThreadChanged(openId)
  const hasViews =
    openId !== undefined &&
    familyChildrenOf(
      snapshot.all.map(({ summary }) => summary),
      openId,
    ).length > 0

  // What the palette does to the open thread. Each command has a row only
  // while it can run.
  /**
   * The thread that the open Rename dialog names, or null while it is closed.
   * Back can show another thread under the dialog. The dialog then closes, so
   * a name never goes to a thread that the owner did not pick.
   */
  const [renaming, setRenaming] = React.useState<ListThread | null>(null)
  if (renaming !== null && renaming.summary.id !== openId) setRenaming(null)
  /** What had the focus before the palette, which is gone at the close. */
  const renamedFrom = React.useRef<HTMLElement | null>(null)
  const hasTerminal = useHasTerminal(openId)
  const { current: editor, openLast: openFolder } = useOpenInEditor(
    openId ?? "",
  )
  // The folder is on this Mac, and only the shell opens it (desktop shell 17).
  const hasFolder =
    editor !== undefined &&
    openThread?.source === HOME &&
    openThread.summary.place.folder !== undefined
  const snoozed =
    openThread !== undefined && isSnoozed(openThread, snapshot.now)
  const threadCommands = React.useMemo((): PaletteActions => {
    if (openThread === undefined) return {}
    const { summary } = openThread
    const settled = isSettled(summary)
    const canSettle = !settled && !summary.archived && !inTurn(summary)
    return {
      "rename-thread": (from) => {
        renamedFrom.current = from
        setRenaming(openThread)
        return false
      },
      ...(hasFolder ? { "open-folder": () => openFolder() } : {}),
      ...(settled
        ? { "unsettle-thread": () => void rowActions.unsettle(openThread) }
        : {}),
      ...(canSettle
        ? { "settle-thread": () => void rowActions.settle(openThread) }
        : {}),
      ...(snoozed
        ? { "wake-thread": () => void rowActions.wake(openThread) }
        : {
            "snooze-thread": () =>
              void rowActions.snooze(openThread, "tomorrow"),
          }),
      ...(summary.archived
        ? {
            "unarchive-thread": () =>
              void rowActions.archive(openThread, false),
          }
        : {
            "archive-thread": () => void rowActions.archive(openThread, true),
          }),
    }
  }, [openThread, snoozed, hasFolder, openFolder, rowActions, setRenaming])

  /**
   * A command that shows a part of the app needs the app in view: the review
   * over it goes back to its side, or closes where it has no room there.
   */
  const showApp = React.useCallback(() => {
    const { full, fits } = drawerNow()
    if (!full) return
    if (fits) expandDrawer(false, false)
    else leaveDrawer(false, closeReview)
  }, [closeReview])
  const { width: sidebarPx } = sidebarWidth
  /** Shows the sidebar, also when the review then has no room beside. */
  const showSidebar = React.useCallback(() => {
    showApp()
    if (!sidebar.hidden) return
    if (drawerNow().beside && window.innerWidth - sidebarPx < BESIDE_FROM)
      leaveDrawer(false, closeReview)
    sidebar.set(false)
  }, [showApp, sidebar, sidebarPx, closeReview])

  /** Shows the "Needs you" filter in the sidebar, or in the sheet. */
  const showNeedsYou = React.useCallback(() => {
    setNeedsOnly(true)
    setArchivedOpen(false)
    if (window.matchMedia(WIDE_QUERY).matches) showSidebar()
    else openSheet()
  }, [showSidebar, openSheet])

  /**
   * The commands of the key table and of the menus of the main process: a
   * key and its menu item run the same code (spec 5.16 and 5.17).
   */
  const runCommand = React.useCallback(
    (command: MenuCommand) => {
      switch (command) {
        case "new-thread":
          // The phone opens it above its home list (issue 09).
          void navigate({
            to: newThreadTo(isPhoneNow()),
            state: { startFocus: true },
          })
          return
        case "new-thread-no-folder":
          // The phone page has no "No project" yet (no-folder threads spec,
          // open question 2): it opens as New thread.
          void navigate({
            to: newThreadTo(isPhoneNow()),
            state: { startFocus: true, noFolder: true },
          })
          return
        case "settings":
          // The dialog opens over the page, at its last section.
          settingsDialog.open()
          return
        case "sidebar":
          if (fullList.full) {
            fullList.shrink()
            return
          }
          // Under an expanded review the sidebar is out of view, so the key
          // shows it. A review with no room beside can get it from the
          // sidebar.
          if (sidebar.hidden || drawerNow().expanded) showSidebar()
          else sidebar.set(true)
          return
        case "full-list":
          // A wide window only. It shows the sidebar that ⌘B hid.
          if (!window.matchMedia(WIDE_QUERY).matches) return
          setArchivedOpen(false)
          showSidebar()
          fullList.toggle()
          return
        case "needs-you":
          if (needsOnly) setNeedsOnly(false)
          else showNeedsYou()
          return
        case "automations":
          // The page can be open already, under the full list or the sheet.
          fullList.shrink()
          closeSheet()
          void navigate({ to: screens.automations.to })
          return
        case "next-thread":
        case "previous-thread": {
          const id = threadAfter(openId, command === "next-thread" ? 1 : -1)
          if (id !== null) {
            void navigate({
              to: "/threads/$threadId",
              params: { threadId: id },
            })
          }
          return
        }
        case "back":
          router.history.back()
          return
        case "forward":
          router.history.forward()
          return
        case "key-list":
          setKeysOpen((on) => !on)
          return
        case "terminal":
          // Only a thread of this Mac has a drawer: elsewhere it does nothing.
          if (openId === undefined) return
          showApp()
          toggleTerminal(openId)
          return
      }
    },
    [
      navigate,
      router,
      settingsDialog,
      openId,
      fullList,
      sidebar,
      showSidebar,
      showApp,
      needsOnly,
      showNeedsYou,
      closeSheet,
    ],
  )

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.repeat) {
        // A held key runs its command once. On a Mac the menu bar owns the
        // key too, and a repeat that the page lets through runs the menu
        // item on each repeat: the page takes the repeat and drops it.
        if (
          menuCommandOf(event) !== null ||
          matchesKey(event, "palette") ||
          matchesKey(event, "review") ||
          matchesKey(event, "review-expand") ||
          matchesKey(event, "thread-settle") ||
          matchesKey(event, "thread-snooze")
        ) {
          event.preventDefault()
        }
        return
      }
      // The keys with ⌘ work from a field too.
      if (matchesKey(event, "palette")) {
        event.preventDefault()
        // Another layer keeps the keys: the palette does not open over it.
        if (!menuOpen && layerOpen()) return
        closeSheet()
        setMenuOpen((on) => !on)
        return
      }
      const command = menuCommandOf(event)
      if (command !== null) {
        event.preventDefault()
        // Under an open layer a ⌘ key does nothing, so it cannot change the
        // page behind a dialog. Only the key list opens over a layer.
        if (command !== "key-list" && layerOpen()) return
        runCommand(command)
        return
      }
      // The same chord opens and closes the review of the open thread.
      if (matchesKey(event, "review")) {
        if (!reviewing && !hasChanges) return
        event.preventDefault()
        if (layerOpen()) return
        // A review on its way out comes back.
        if (reviewing && !drawerNow().leaving) leaveDrawer(false, closeReview)
        else openReview()
        return
      }
      if (matchesKey(event, "review-expand")) {
        const { thread, leaving, fits, full } = drawerNow()
        if (thread === null) return
        event.preventDefault()
        // An open note goes along with its words.
        if (leaving || !fits || fullListOpen || layerOpen(inDrawer)) return
        expandDrawer(!full, false)
        return
      }
      // The open thread settles and snoozes from its field too. A second
      // press takes the thread back, or wakes it. The full list covers the
      // thread, so its own keys work there.
      const settles = matchesKey(event, "thread-settle")
      if (settles || matchesKey(event, "thread-snooze")) {
        event.preventDefault()
        if (openThread === undefined || fullListOpen || layerOpen()) return
        if (settles) void rowActions.toggleSettled(openThread)
        else void rowActions.toggleSnoozed(openThread)
        return
      }
      const key = shortcutKey(event)
      if (key === null) return
      // Esc closes the top layer (spec 5.16). Base UI closes a dialog, a
      // menu and the palette, and the full list takes its own Esc first.
      if (isKey(key, "escape")) {
        const keys = keysGoTo()
        // The review closes its own layers first. An expanded one goes back
        // to its side, and the next press closes it.
        if (reviewing && keys === "review") {
          event.preventDefault()
          const { expanded, fits } = drawerNow()
          if (expanded && fits) expandDrawer(false, false)
          else leaveDrawer(false, closeReview)
        } else if (archivedOpen) {
          event.preventDefault()
          setArchivedOpen(false)
        } else if (needsOnly) {
          event.preventDefault()
          setNeedsOnly(false)
        } else if (reviewing && keys === null) {
          // The phone, or a review on its way out.
          event.preventDefault()
          leaveDrawer(false, closeReview)
        }
        return
      }
      // V goes from Tree or Timeline to the next view of the open thread, as
      // its switch does. In the chat the field takes the letter, and in the
      // review V marks the file.
      if (
        isKey(key, "thread-view-next") &&
        hasViews &&
        (!reviewing || keysGoTo() === "chat")
      ) {
        event.preventDefault()
        showThreadView(nextThreadView(threadView))
        return
      }
      // The one-key N is for the browser, where ⌘N opens a window. The
      // shell has ⌘N (the key table).
      if (!shell && isKey(key, "new-thread-key")) {
        event.preventDefault()
        runCommand("new-thread")
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [
    menuOpen,
    runCommand,
    archivedOpen,
    needsOnly,
    openThread,
    fullListOpen,
    rowActions,
    closeSheet,
    hasViews,
    threadView,
    showThreadView,
    reviewing,
    hasChanges,
    openReview,
    closeReview,
  ])

  const runCommandRef = React.useRef(runCommand)
  React.useEffect(() => {
    runCommandRef.current = runCommand
  }, [runCommand])
  // The menus of the main process: their keys come from the key table, and
  // a click on an item runs its command here.
  React.useEffect(() => {
    if (!shell) return
    void shell.setMenuKeys(menuKeys())
    return shell.onMenu((command) => {
      // A command of the key table that comes through onMenu does nothing
      // under an open layer, as its key does, so it cannot change the page
      // behind a dialog. The key list still opens. A Go screen or a Dock
      // thread comes through onGo, and this check does not cover it.
      if (command !== "key-list" && layerOpen()) return
      runCommandRef.current(command)
    })
  }, [])

  // The sheet is for a narrow window. It closes when the window gets wide.
  React.useEffect(() => {
    const wide = window.matchMedia(WIDE_QUERY)
    const onChange = () => {
      if (wide.matches) closeSheet()
      else shrinkFullList()
    }
    wide.addEventListener("change", onChange)
    return () => wide.removeEventListener("change", onChange)
  }, [shrinkFullList, closeSheet])

  const openMenu = React.useCallback(() => setMenuOpen(true), [])
  // The phone home list: search opens the palette (thread screens issue
  // 09).
  const phoneHome = React.useMemo(() => ({ openSearch: openMenu }), [openMenu])
  // "Open" on a repository row (spec 5.13): the full list on a wide window,
  // the thread list in the sheet on a narrow one, then a flash on the group.
  const [flash, setFlash] = React.useState<{ key: string } | null>(null)
  const { grow: growFullList } = fullList
  const openGroup = React.useCallback(
    (key: string) => {
      // The filter would hide a group with no thread that needs the owner.
      setNeedsOnly(false)
      if (window.matchMedia(WIDE_QUERY).matches) {
        showSidebar()
        growFullList()
      } else openSheet()
      setFlash({ key })
    },
    [growFullList, showSidebar, openSheet],
  )
  React.useEffect(() => {
    if (flash === null) return
    // The bands of the list open, or the sheet slides in, before the group
    // can scroll. A frame more lets the last band settle.
    const timer = setTimeout(() => {
      flashGroup(flash.key)
      setFlash(null)
    }, bandsOpenMs() + 16)
    return () => clearTimeout(timer)
  }, [flash])
  const paletteActions = React.useMemo<PaletteActions>(
    () => ({
      "needs-you": () => {
        showNeedsYou()
        // The row of the filter takes the focus, so it does not stay behind
        // the sheet.
        return () => visibleNeedsYouRow()
      },
      "full-list": () => {
        if (!fullList.full) runCommand("full-list")
      },
      // Only a window with a thread source starts a thread with no folder.
      ...(hasProtocolSource()
        ? { "new-thread-no-folder": () => runCommand("new-thread-no-folder") }
        : {}),
      // The review takes the focus, not the part that the palette covered.
      ...(hasChanges && !reviewing
        ? {
            review: () => {
              openReview()
              return reviewFocus
            },
          }
        : {}),
      ...(hasViews
        ? {
            "thread-view-chat": () => showThreadView("chat"),
            "thread-view-tree": () => showThreadView("tree"),
            "thread-view-timeline": () => showThreadView("timeline"),
            ...(threadView === "chat"
              ? {}
              : { "family-subagents": toggleFamilySubagents }),
          }
        : {}),
      ...threadCommands,
      ...(hasTerminal && openId !== undefined
        ? {
            terminal: () => {
              runCommand("terminal")
              // The shown terminal takes the focus. A hidden one that had it
              // gives it to the composer.
              if (terminalShows(openId)) return false
              return (from) =>
                from?.checkVisibility() === true ? from : terminalField(openId)
            },
          }
        : {}),
      settings: () => settingsDialog.open(),
      ...(atDoor ? {} : { machines: () => settingsDialog.open("machines") }),
      usage: () => settingsDialog.open("usage"),
      repositories: () => settingsDialog.open("repositories"),
      archived: () => {
        fullList.shrink()
        setArchivedOpen(true)
        if (window.matchMedia(WIDE_QUERY).matches) {
          showSidebar()
        } else setSheetOpen(true)
        // The back button of the view that shows: the sidebar or the sheet.
        return () =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '[data-slot="archived-view"] [data-slot="archived-back"]',
            ),
          ].find((button) => button.checkVisibility()) ?? null
      },
    }),
    [
      showNeedsYou,
      fullList,
      runCommand,
      showSidebar,
      settingsDialog,
      hasViews,
      threadView,
      showThreadView,
      hasChanges,
      reviewing,
      openReview,
      threadCommands,
      hasTerminal,
      openId,
    ],
  )
  // The runner states (desktop shell spec 5.5). The browser build shows none.
  const runnerSlots = useRunnerSlots()
  const rowKeys = React.useMemo(
    () => ({ fullList: fullListOpen, openThread: openId }),
    [fullListOpen, openId],
  )
  const sidebarProps = {
    needsOnly,
    onNeedsOnly: setNeedsOnly,
    selectedThread: openId,
    onSearch: openMenu,
    // The runner states (spec 5.5) and the update row of the app (spec
    // 5.21).
    slots: {
      ...runnerSlots,
      foot: <UpdateRow />,
      // The quota of the plan week, beside Settings (settings dialog spec
      // 5.2). Nothing with no sample.
      quota: <QuotaButton provider={openThread?.summary.provider} />,
      openArchived: () => {
        paletteActions.archived?.(null)
      },
      rowActions: rowMenuOf,
    },
  }
  const body = (
    <OpenGroupContext.Provider value={openGroup}>
      <SidebarSheetContext.Provider value={openSheet}>
        <SidebarHiddenContext.Provider value={hiddenValue}>
          {/* The full list grows over the page from the left edge of this box. */}
          <DrawerSized
            ref={appBox}
            data-slot="app-frame"
            data-pushed={drawerFull ? "" : undefined}
            data-moving={drawerMoving ? "" : undefined}
            inert={drawerFull}
            className="relative flex h-full min-w-0"
            style={
              {
                "--sidebar-width": sidebarWidth.css,
              } as React.CSSProperties
            }
          >
            <WindowCorner
              hidden={sidebar.hidden}
              onToggle={() => {
                if (sidebar.hidden) {
                  showSidebar()
                  return
                }
                fullList.shrink()
                sidebar.set(true)
              }}
            />
            <aside
              data-slot="sidebar-aside"
              className={cn(
                "hidden w-(--sidebar-width) shrink-0 border-r",
                !sidebar.hidden && "md:flex",
              )}
            >
              {archivedOpen ? (
                <ArchivedView
                  selectedThread={openId}
                  onBack={() => setArchivedOpen(false)}
                  className="w-full"
                />
              ) : (
                <ThinSidebar
                  {...sidebarProps}
                  fullList={fullList}
                  className="w-full"
                />
              )}
            </aside>
            {!fullList.mounted && sidebarWidth.edge}
            {/* The full list covers the page: no focus, no click, no key. */}
            <div
              data-slot="main-column"
              ref={measureRoom}
              inert={fullList.full}
              className="flex min-w-0 flex-1 flex-col"
            >
              <main data-slot="main" className="min-h-0 min-w-0 flex-1">
                <PhoneHomeContext.Provider value={phoneHome}>
                  <Outlet />
                </PhoneHomeContext.Provider>
              </main>
            </div>
          </DrawerSized>
          {/* The review of a wide window. The full list goes over it. */}
          <div
            ref={setDrawerHost}
            data-slot="drawer-host"
            inert={fullList.full}
            className="pointer-events-none fixed inset-0 z-10 overflow-clip"
          />
          <Sheet
            open={sheetOpen}
            onOpenChange={(next) => (next ? openSheet() : closeSheet())}
          >
            <SheetContent
              side="left"
              showCloseButton={false}
              data-slot="sidebar-sheet"
              className="max-w-[calc(100%-3.5rem)] gap-0 bg-sidebar data-[side=left]:w-64"
            >
              <SheetTitle className="sr-only">Menu</SheetTitle>
              <SheetDescription className="sr-only">
                The threads by repository, and Settings.
              </SheetDescription>
              {archivedOpen ? (
                <ArchivedView
                  selectedThread={openId}
                  onBack={() => setArchivedOpen(false)}
                  onNavigate={closeSheet}
                  className="h-full"
                />
              ) : (
                <ThinSidebar
                  {...sidebarProps}
                  slots={{
                    ...sidebarProps.slots,
                    quota: (
                      <QuotaButton
                        provider={openThread?.summary.provider}
                        onOpen={closeSheet}
                      />
                    ),
                  }}
                  onSearch={() => {
                    closeSheet()
                    openMenu()
                  }}
                  onNavigate={closeSheet}
                  className="h-full"
                />
              )}
            </SheetContent>
          </Sheet>
          <Palette
            open={menuOpen}
            onOpenChange={setMenuOpen}
            actions={paletteActions}
          />
          <RenameDialog
            open={renaming !== null}
            onOpenChange={(open) => {
              if (!open) setRenaming(null)
            }}
            title={storedNameOf(renaming?.summary ?? {})}
            onRename={async (title) =>
              renaming !== null && (await rowActions.rename(renaming, title))
            }
            // Back can take the field away with its page, or no field had the
            // focus. The body then gives the focus to the first button of the
            // window, and the Enter that was for the dialog presses it.
            finalFocus={() => {
              const from = renamedFrom.current
              return from?.isConnected === true && from !== document.body
                ? from
                : false
            }}
          />
          <KeyList open={keysOpen} onOpenChange={setKeysOpen} />
          <SettingsDialog />
        </SidebarHiddenContext.Provider>
      </SidebarSheetContext.Provider>
    </OpenGroupContext.Provider>
  )
  // The full list and a review over the app cover the chat, and Tree and
  // Timeline take its place.
  const chatTakesLetters =
    openId !== undefined &&
    threadView === "chat" &&
    (!reviewing || drawerBeside) &&
    !fullListOpen
  return (
    <ChatTakesLetters.Provider value={chatTakesLetters}>
      <RowKeysContext.Provider value={rowKeys}>{body}</RowKeysContext.Provider>
    </ChatTakesLetters.Provider>
  )
}

/** The sidebar and the page. */
export function Shell() {
  return (
    <div data-slot="shell" className="h-dvh text-sm">
      <Toaster>
        <ThreadListProvider>
          <ShellBody />
        </ThreadListProvider>
      </Toaster>
    </div>
  )
}
