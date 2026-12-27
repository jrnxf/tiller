// The menus that the main process builds (desktop shell spec 5.17, issue
// 11): the menu bar of the app and the Dock menu. Every other menu is a web
// menu in the window.
//
// The keys come from the one key table of the web UI (web/src/lib/keys.ts),
// which this side cannot import. The window sends them with setMenuKeys(),
// and the menu shows them. The web UI handles each key itself, and a click
// on the item sends its command to the window through `onMenu`.
//
// An item with a key from the table sets `registerAccelerator: false`, as
// VS Code does. Electron reads that only on Linux and Windows. On a Mac the
// menu still owns the key, so the web UI calls `preventDefault` on each key
// press that it handles, a held key's repeats too: a key that the page
// prevents does not reach the menu, so one press does its action once.

import { app, Menu, type MenuItemConstructorOptions as Item } from "electron"

import {
  channelOf,
  MENU_COMMANDS,
  type MenuCommand,
  type MenuKeys,
  type NeedsYou,
  type UpdateState,
} from "../contract"
import { needsYouNow, threadPath, watchNeedsYou } from "./alerts"
import { type Feature, type ShellContext } from "./feature"
import { go, showWindow } from "./go"
import {
  checkForUpdates,
  restartToUpdate,
  updateNow,
  watchUpdate,
} from "./update"

/**
 * The screens of the Go menu with no key: Agents only. Automations has one,
 * so it is a command. The sections of the settings dialog open from ⌘, and
 * the palette (settings dialog spec 5.2).
 */
export const GO_SCREENS = [{ label: "Agents", path: "/agents" }] as const

/** What the menus do. A test gives its own. */
export type MenuActions = {
  /** Sends a command to the window. */
  send(command: MenuCommand): void
  /** Opens a path in the window. */
  go(path: string): void
  checkForUpdates(): void
  restartToUpdate(): void
}

/**
 * An accelerator of the key table: ⌘, then Alt and Shift if any, then one
 * key. A key with no ⌘ would take a plain key from the page on a Mac. The
 * one Control key, ⌃` for the terminal, is no plain key either, as in VS
 * Code.
 */
const ACCELERATOR =
  /^(CmdOrCtrl\+(Alt\+)?(Shift\+)?([A-Z0-9]|[,./[\]])|Ctrl\+`)$/

/** The keys of the window, checked: an unknown command or key is dropped. */
export function readMenuKeys(value: unknown): MenuKeys {
  if (typeof value !== "object" || value === null) return {}
  const keys: MenuKeys = {}
  for (const command of MENU_COMMANDS) {
    const key = (value as Record<string, unknown>)[command]
    if (typeof key === "string" && ACCELERATOR.test(key)) keys[command] = key
  }
  return keys
}

/** An item that the web UI does, with its key from the table. */
function command(
  label: string,
  name: MenuCommand,
  keys: MenuKeys,
  actions: MenuActions,
): Item {
  const accelerator = keys[name]
  return {
    id: name,
    label,
    ...(accelerator === undefined
      ? {}
      : { accelerator, registerAccelerator: false }),
    click: () => actions.send(name),
  }
}

/** The menu bar: app, File, Edit, View, Go, Window and Help. */
export function appMenuTemplate(options: {
  name: string
  keys: MenuKeys
  update: UpdateState
  /** A dev build: Reload and the developer tools show. */
  dev: boolean
  actions: MenuActions
}): Item[] {
  const { keys, actions } = options
  const item = (label: string, name: MenuCommand) =>
    command(label, name, keys, actions)
  return [
    {
      label: options.name,
      submenu: [
        { role: "about" },
        {
          id: "check-for-updates",
          label: "Check for updates…",
          enabled: options.update.state === "none",
          click: () => actions.checkForUpdates(),
        },
        ...(options.update.state === "ready"
          ? [
              {
                id: "restart-to-update",
                label: "Restart to update",
                click: () => actions.restartToUpdate(),
              },
            ]
          : []),
        { type: "separator" },
        item("Settings…", "settings"),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        item("New thread", "new-thread"),
        item("New thread with no project", "new-thread-no-folder"),
        { type: "separator" },
        { role: "close", label: "Close window" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        item("Hide the sidebar", "sidebar"),
        item("Full list", "full-list"),
        item("Needs you", "needs-you"),
        item("Terminal", "terminal"),
        { type: "separator" },
        ...(options.dev
          ? ([
              { role: "reload" },
              { role: "toggleDevTools" },
              { type: "separator" },
            ] satisfies Item[])
          : []),
        { role: "resetZoom", label: "Actual size" },
        { role: "zoomIn" },
        { role: "zoomOut" },
      ],
    },
    {
      label: "Go",
      submenu: [
        item("Next thread", "next-thread"),
        item("Previous thread", "previous-thread"),
        { type: "separator" },
        item("Back", "back"),
        item("Forward", "forward"),
        { type: "separator" },
        item("Automations", "automations"),
        ...GO_SCREENS.map(({ label, path }): Item => ({
          id: `go:${path}`,
          label,
          click: () => actions.go(path),
        })),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [item("Keyboard shortcuts", "key-list")],
    },
  ]
}

/** The Dock menu: New thread, then the threads that need you (at most 5). */
export function dockMenuTemplate(
  needsYou: NeedsYou,
  actions: Pick<MenuActions, "send" | "go">,
): Item[] {
  return [
    {
      id: "new-thread",
      label: "New thread",
      click: () => actions.send("new-thread"),
    },
    ...(needsYou.threads.length === 0
      ? []
      : [
          { type: "separator" } satisfies Item,
          ...needsYou.threads.map(({ id, title }): Item => ({
            id: `thread:${id}`,
            label: title,
            click: () => actions.go(threadPath(id)),
          })),
        ]),
  ]
}

let keys: MenuKeys = {}
let context: ShellContext | null = null
let watching: (() => void)[] = []

/** What the menus of the shell do: the Dock menu and the menu bar item. */
export const menuActions: MenuActions = {
  send(name) {
    showWindow()
    context?.window()?.webContents.send(channelOf("onMenu"), name)
  },
  go,
  checkForUpdates,
  restartToUpdate,
}

function buildAppMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate({
        name: app.name,
        keys,
        update: updateNow(),
        dev: !app.isPackaged,
        actions: menuActions,
      }),
    ),
  )
}

/** The Dock menu from a needs-you set. */
export function buildDockMenu(needsYou: NeedsYou): void {
  app.dock?.setMenu(
    Menu.buildFromTemplate(dockMenuTemplate(needsYou, menuActions)),
  )
}

export const menusFeature: Feature = {
  name: "menus",
  handlers: {
    setMenuKeys(_context, value) {
      keys = readMenuKeys(value)
      buildAppMenu()
    },
  },
  start(started) {
    context = started
    buildAppMenu()
    buildDockMenu(needsYouNow())
    // A second start (a test) replaces the watchers of the first.
    for (const stop of watching) stop()
    watching = [watchUpdate(buildAppMenu), watchNeedsYou(buildDockMenu)]
  },
}
