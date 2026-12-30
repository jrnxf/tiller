// "Show the app in" and the menu bar item (desktop shell spec 5.14 and
// 5.17, issue 16). Dock (the default) and Both set the activation policy
// `regular`. Menu bar sets `accessory`: the app has no Dock icon and no menu
// bar of its own. Menu bar and Both show a `Tray` item with the needs-you
// count and a menu of New thread, the threads that need you, "Show the
// window" and "Quit".
//
// A click on the item opens its menu only. On macOS a `Tray` with a menu
// opens the menu on a click, so a show on `click` would fire under the open
// menu. "Show the window" in the menu shows it.
//
// The main process keeps the value in a file of its own, as the runner keeps
// its removed mark, and applies it at start.
//
// Only a shell that runs for the owner on a Mac touches the menu bar and the
// policy. A hidden check keeps the item in memory, so no icon shows in the
// menu bar of the Mac, and it reads the item through `tillerMenuBar` on the
// global object of the main process.

import {
  app,
  Menu,
  nativeImage,
  Tray,
  type MenuItemConstructorOptions as Item,
  type NativeImage,
} from "electron"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { SHOW_IN, type NeedsYou, type ShowIn } from "../contract"
import { badgeOf, needsYouNow, watchNeedsYou } from "./alerts"
import { showAppIconAgain } from "./app-icon"
import { type Feature, type ShellContext } from "./feature"
import { go, showWindow } from "./go"
import { buildDockMenu, dockMenuTemplate, menuActions } from "./menus"
import { saveSync } from "./save"

const FILE = "show-in.json"

export type Policy = "regular" | "accessory"

export function isShowIn(value: unknown): value is ShowIn {
  return SHOW_IN.some((where) => where === value)
}

/** The setting in the data folder, or `dock` when there is none. */
export function readShowIn(dataDir: string): ShowIn {
  try {
    const held = (
      JSON.parse(readFileSync(join(dataDir, FILE), "utf8")) as {
        showIn?: unknown
      }
    ).showIn
    return isShowIn(held) ? held : "dock"
  } catch {
    return "dock"
  }
}

/** Writes the setting. A quit mid-write keeps the old one whole. */
export function writeShowIn(dataDir: string, where: ShowIn): void {
  saveSync(join(dataDir, FILE), `${JSON.stringify({ showIn: where })}\n`)
}

export function policyOf(where: ShowIn): Policy {
  return where === "menu-bar" ? "accessory" : "regular"
}

export function hasMenuBarItem(where: ShowIn): boolean {
  return where !== "dock"
}

/** What the menu of the item does. A test gives its own. */
export type MenuBarActions = {
  newThread(): void
  go(path: string): void
  showWindow(): void
  quit(): void
}

/**
 * The menu of the item: what the Dock menu holds (New thread and the
 * threads that need you), then "Show the window" and "Quit".
 */
export function menuBarTemplate(
  needsYou: NeedsYou,
  actions: MenuBarActions,
): Item[] {
  return [
    ...dockMenuTemplate(needsYou, {
      send: () => actions.newThread(),
      go: (path) => actions.go(path),
    }),
    { type: "separator" },
    {
      id: "show-window",
      label: "Show the window",
      click: () => actions.showWindow(),
    },
    { id: "quit", label: "Quit", click: () => actions.quit() },
  ]
}

/** The part of a `Tray` that the shell uses. */
export type MenuBarItem = Pick<
  Tray,
  "setTitle" | "getTitle" | "setContextMenu" | "destroy"
>

/** What the setting changes on the Mac. A hidden check gets a memory one. */
export type MenuBarSystem = {
  setPolicy(policy: Policy): void
  makeItem(): MenuBarItem
}

/** The template image of the bundle (desktop/assets), 16 pt with its @2x. */
function trayImage(appPath: string): NativeImage {
  // Read through `fs`, which reads inside the asar archive of the package.
  const dir = join(appPath, "assets")
  const image = nativeImage.createFromBuffer(
    readFileSync(join(dir, "trayTemplate.png")),
    { scaleFactor: 1 },
  )
  image.addRepresentation({
    scaleFactor: 2,
    buffer: readFileSync(join(dir, "trayTemplate@2x.png")),
  })
  image.setTemplateImage(true)
  return image
}

/** The menu bar and the Dock of the Mac. */
export function macSystem(appPath: string): MenuBarSystem {
  return {
    setPolicy: (policy) => app.setActivationPolicy(policy),
    makeItem: () => new Tray(trayImage(appPath)),
  }
}

/** An item that only holds its title: the hidden check and a non-Mac run. */
function memorySystem(): MenuBarSystem {
  return {
    setPolicy: () => undefined,
    makeItem() {
      let title = ""
      return {
        setTitle: (next) => {
          title = next
        },
        getTitle: () => title,
        setContextMenu: () => undefined,
        destroy: () => undefined,
      }
    },
  }
}

/** The item as it is now, with the menu that it holds. */
export type MenuBarNow = { item: MenuBarItem; menu: Menu }

/** Applies the setting and draws the item from the needs-you set. */
export class MenuBar {
  private item: MenuBarItem | null = null
  private menu: Menu | null = null

  constructor(
    private readonly system: MenuBarSystem,
    private readonly actions: MenuBarActions,
  ) {}

  apply(where: ShowIn, needsYou: NeedsYou): void {
    this.system.setPolicy(policyOf(where))
    if (!hasMenuBarItem(where)) {
      this.remove()
      return
    }
    this.item ??= this.system.makeItem()
    this.draw(needsYou)
  }

  /** The title is the count, with no title at 0. The icon stays. */
  draw(needsYou: NeedsYou): void {
    if (this.item === null) return
    this.item.setTitle(badgeOf(needsYou.count))
    this.menu = Menu.buildFromTemplate(menuBarTemplate(needsYou, this.actions))
    this.item.setContextMenu(this.menu)
  }

  now(): MenuBarNow | null {
    return this.item === null || this.menu === null
      ? null
      : { item: this.item, menu: this.menu }
  }

  remove(): void {
    this.item?.destroy()
    this.item = null
    this.menu = null
  }
}

let bar: MenuBar | null = null
let showIn: ShowIn = "dock"
let stopWatch: (() => void) | null = null

/** The item of the shell now, or null with Dock. */
export function menuBarNow(): MenuBarNow | null {
  return bar?.now() ?? null
}

const actions: MenuBarActions = {
  newThread: () => menuActions.send("new-thread"),
  go,
  showWindow,
  quit: () => app.quit(),
}

function setShowIn(context: ShellContext, where: unknown): void {
  if (!isShowIn(where)) {
    throw new Error("The app shows in the Dock, the menu bar, or both.")
  }
  const window = context.window()
  const visible = window?.isVisible() ?? false
  // The file keeps the place only once the item and the policy took it.
  bar?.apply(where, needsYouNow())
  writeShowIn(context.dataDir, where)
  const before = showIn
  showIn = where
  if (context.hidden || policyOf(before) === policyOf(where)) return
  // A new Dock tile starts with no badge, no menu and the icon of the
  // bundle, and a change of the policy can send the window behind other apps.
  if (policyOf(where) === "regular") {
    app.dock?.setBadge(badgeOf(needsYouNow().count))
    buildDockMenu(needsYouNow())
    showAppIconAgain()
  }
  if (visible) showWindow()
}

export const trayFeature: Feature = {
  name: "tray",
  handlers: {
    getShowIn: () => showIn,
    setShowIn,
  },
  start(context) {
    // A second start (a test) replaces the item of the first.
    bar?.remove()
    stopWatch?.()
    const onMac = !context.hidden && process.platform === "darwin"
    bar = new MenuBar(
      onMac ? macSystem(app.getAppPath()) : memorySystem(),
      actions,
    )
    showIn = readShowIn(context.dataDir)
    try {
      bar.apply(showIn, needsYouNow())
    } catch (error) {
      // A menu bar item that fails to start must not hide the app: keep the
      // Dock tile, which needs no item.
      console.warn(
        `[tray] could not show the app in ${showIn}: ${String(error)}`,
      )
      showIn = "dock"
      bar.apply(showIn, needsYouNow())
    }
    const started = bar
    stopWatch = watchNeedsYou((needsYou) => started.draw(needsYou))
    if (context.hidden) Object.assign(globalThis, { tillerMenuBar: menuBarNow })
  },
}
