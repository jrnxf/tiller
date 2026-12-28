// A fake `electron` module for the unit tests of the main process. The real
// module needs the Electron binary, which no unit test job downloads. Each
// fake records what the shell asked of it, so a test reads the options of
// the window, the IPC handlers and the permission handlers.
//
// Call installElectron() at the top of a test file, then import the code
// under test with `await import(...)`: a static import would load the real
// module first.

import { mock } from "bun:test"

type Listener = (...args: unknown[]) => unknown

class Emitter {
  listeners = new Map<string, Listener[]>()
  on(name: string, listener: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
    return this
  }
  once(name: string, listener: Listener) {
    return this.on(name, listener)
  }
  emit(name: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(name) ?? []) listener(...args)
  }
}

export class FakeWebContents extends Emitter {
  /** The IPC of this web contents only (`webContents.ipc`). */
  ipc = new Emitter()
  windowOpenHandler: Listener | null = null
  send(_channel: string, ..._args: unknown[]) {}
  setWindowOpenHandler(handler: Listener) {
    this.windowOpenHandler = handler
  }
}

export class FakeWindow extends Emitter {
  options: Record<string, unknown>
  webContents = new FakeWebContents()
  loaded: string[] = []
  visible = false
  maximized = false
  background: string | null = null
  constructor(options: Record<string, unknown>) {
    super()
    this.options = options
    electron.windows.push(this)
  }
  async loadURL(url: string) {
    this.loaded.push(url)
  }
  show() {
    this.visible = true
  }
  hide() {
    this.visible = false
  }
  focus() {}
  maximize() {
    this.maximized = true
    this.visible = true
  }
  isMaximized() {
    return this.maximized
  }
  isVisible() {
    return this.visible
  }
  isDestroyed() {
    return false
  }
  setBackgroundColor(color: string) {
    this.background = color
  }
  getNormalBounds() {
    return { x: 0, y: 0, width: 1512, height: 945 }
  }
}

type PermissionRequest = (
  contents: unknown,
  permission: string,
  done: (allowed: boolean) => void,
  details: { requestingUrl?: string; isMainFrame: boolean },
) => void
type PermissionCheck = (
  contents: unknown,
  permission: string,
  origin: string,
  details: { isMainFrame: boolean },
) => boolean

/** An alert that shows nothing. */
export class FakeNotification extends Emitter {
  options: { title?: string; body?: string }
  constructor(options: { title?: string; body?: string }) {
    super()
    this.options = options
  }
  show() {}
}

/** A menu: the template that built it. */
export class FakeMenu {
  constructor(readonly template: unknown[]) {}
  static buildFromTemplate(template: unknown[]) {
    return new FakeMenu(template)
  }
  static setApplicationMenu(menu: FakeMenu | null) {
    electron.appMenu = menu
  }
}

/** An image of `nativeImage`: its bytes, its sizes and its template mark. */
export class FakeImage {
  buffer: Buffer | null = null
  scales: number[] = []
  template = false
  addRepresentation(options: { scaleFactor: number }) {
    this.scales.push(options.scaleFactor)
  }
  setTemplateImage(on: boolean) {
    this.template = on
  }
}

/** A menu bar item: its image, title, menu and listeners. */
export class FakeTray extends Emitter {
  title = ""
  menu: FakeMenu | null = null
  destroyed = false
  constructor(readonly image: FakeImage) {
    super()
    electron.trays.push(this)
  }
  setTitle(title: string) {
    this.title = title
  }
  getTitle() {
    return this.title
  }
  setContextMenu(menu: FakeMenu | null) {
    this.menu = menu
  }
  destroy() {
    this.destroyed = true
  }
}

/** The Dock of macOS: its badge, its menu and its icon. */
const dock = {
  badge: "",
  menu: null as FakeMenu | null,
  icon: null as FakeImage | null,
  hide: () => undefined,
  setMenu(menu: FakeMenu) {
    dock.menu = menu
  },
  setBadge(text: string) {
    dock.badge = text
  },
  setIcon(image: FakeImage) {
    dock.icon = image
  },
  getBadge() {
    return dock.badge
  },
}

class FakeNativeTheme extends Emitter {
  themeSource = "system"
  /** Set by a test: the scheme that the system uses. */
  systemDark = false
  get shouldUseDarkColors(): boolean {
    return (
      this.themeSource === "dark" ||
      (this.themeSource === "system" && this.systemDark)
    )
  }
}
const nativeTheme = new FakeNativeTheme()

const INSTALLED = ["vscode", "vscode-insiders", "cursor", "zed"]

export const electron = {
  windows: [] as FakeWindow[],
  dock,
  /** The IPC handlers by channel. */
  handlers: new Map<string, Listener>(),
  /** What showOpenDialog resolves to. */
  dialogAnswer: { canceled: true, filePaths: [] as string[] },
  /** Each URL given to shell.openExternal. */
  opened: [] as string[],
  /** Each path given to shell.showItemInFolder. */
  shown: [] as string[],
  permissionRequest: null as PermissionRequest | null,
  permissionCheck: null as PermissionCheck | null,
  /** The listener of `webRequest.onBeforeRequest`. */
  beforeRequest: null as Listener | null,
  nativeTheme,
  /** The values of `systemPreferences.setUserDefault`. */
  userDefaults: new Map<string, unknown>(),
  /** The menu of `Menu.setApplicationMenu`. */
  appMenu: null as FakeMenu | null,
  /** The folder of the app: desktop/ holds the template image of the tray. */
  appPath: "/app",
  /** Each `Tray`, the destroyed ones too. */
  trays: [] as FakeTray[],
  /** Each policy of `app.setActivationPolicy`, in order. */
  policies: [] as string[],
  /**
   * The schemes that an installed app opens, for
   * `app.getApplicationInfoForProtocol`: each editor of "Open in" by default.
   */
  installed: new Set(INSTALLED),
  /** The folder of the app of each scheme: `<folder>/<scheme>.app`. */
  appsFolder: "/Applications",
  reset() {
    electron.windows.length = 0
    electron.trays.length = 0
    electron.policies.length = 0
    electron.installed = new Set(INSTALLED)
    electron.appsFolder = "/Applications"
    dock.badge = ""
    dock.menu = null
    dock.icon = null
    electron.appMenu = null
    electron.userDefaults.clear()
    electron.handlers.clear()
    electron.dialogAnswer = { canceled: true, filePaths: [] }
    electron.opened.length = 0
    electron.shown.length = 0
    electron.permissionRequest = null
    electron.permissionCheck = null
    electron.beforeRequest = null
    nativeTheme.themeSource = "system"
    nativeTheme.systemDark = false
    nativeTheme.listeners.clear()
  },
}

const app = Object.assign(new Emitter(), {
  isPackaged: false,
  name: "tiller",
  whenReady: async () => undefined,
  getAppPath: () => electron.appPath,
  getPath: () => "/data",
  setPath: () => undefined,
  exit: () => undefined,
  setActivationPolicy(policy: string) {
    electron.policies.push(policy)
  },
  focus: () => undefined,
  quit: () => undefined,
  getLoginItemSettings: () => ({ openAtLogin: false }),
  async getApplicationInfoForProtocol(url: string) {
    const scheme = url.replace(/:\/\/$/, "")
    if (!electron.installed.has(scheme)) throw new Error("No app opens it")
    const icon = {
      isEmpty: () => false,
      resize: () => icon,
      toDataURL: () => `data:image/png;base64,${scheme}`,
    }
    return {
      name: `App of ${scheme}`,
      path: `${electron.appsFolder}/${scheme}.app`,
      icon,
    }
  },
  setLoginItemSettings: () => undefined,
  dock,
  commandLine: { hasSwitch: () => false, appendSwitch: () => undefined },
})

const fake = {
  app,
  BrowserWindow: FakeWindow,
  Notification: FakeNotification,
  Menu: FakeMenu,
  Tray: FakeTray,
  nativeImage: {
    createFromBuffer(buffer: Buffer, options: { scaleFactor: number }) {
      const image = new FakeImage()
      image.buffer = buffer
      image.addRepresentation(options)
      return image
    },
  },
  nativeTheme,
  systemPreferences: {
    setUserDefault(key: string, _type: string, value: unknown) {
      electron.userDefaults.set(key, value)
    },
    postNotification: () => undefined,
  },
  ipcMain: {
    handle(channel: string, handler: Listener) {
      if (electron.handlers.has(channel)) {
        throw new Error(`A second handler for ${channel}`)
      }
      electron.handlers.set(channel, handler)
    },
  },
  dialog: {
    showOpenDialog: async () => electron.dialogAnswer,
  },
  shell: {
    openExternal: async (url: string) => {
      electron.opened.push(url)
    },
    showItemInFolder: (path: string) => {
      electron.shown.push(path)
    },
  },
  protocol: {
    registerSchemesAsPrivileged: () => undefined,
    handle: () => undefined,
  },
  session: {
    defaultSession: {
      setPermissionRequestHandler(handler: PermissionRequest) {
        electron.permissionRequest = handler
      },
      setPermissionCheckHandler(handler: PermissionCheck) {
        electron.permissionCheck = handler
      },
      webRequest: {
        onBeforeRequest(_filter: unknown, listener: Listener) {
          electron.beforeRequest = listener
        },
      },
    },
  },
  powerMonitor: new Emitter(),
  screen: {
    getAllDisplays: () => [
      { workArea: { x: 0, y: 0, width: 1512, height: 945 } },
    ],
  },
  globalShortcut: {
    register: () => true,
    unregister: () => undefined,
  },
  // The hub feature (hub.ts) imports it. No unit test pairs a hub, and each
  // use fails, so no test can reach the Keychain.
  safeStorage: {
    getSelectedStorageBackend: () => "unknown",
    isAsyncEncryptionAvailable: async () => false,
    encryptStringAsync: async () => {
      throw new Error("The unit tests keep no secret.")
    },
    decryptStringAsync: async () => {
      throw new Error("The unit tests keep no secret.")
    },
  },
  contextBridge: { exposeInMainWorld: () => undefined },
  ipcRenderer: { invoke: async () => undefined, on: () => undefined },
}

/** Puts the fake in place of `electron` for this test run. */
export function installElectron(): typeof electron {
  void mock.module("electron", () => ({ ...fake, default: fake }))
  return electron
}
