// The preload contract: every call that the shell gives the window, from the
// table of the desktop shell spec, section 5.1. The preload is a security
// surface, so this type is its whole API.
//
// A call without `?` is built. A call with `?` waits for the issue that its
// comment names. That issue adds a feature file in desktop/main/ and in
// desktop/preload/, registers both, and drops the `?` here.
//
// The web app also reads this contract. Keep it to types, plain constants
// and channelOf. The shared link scheme has no dependencies.

/** The theme setting of the web UI (web/src/lib/theme.ts). */
export type Theme = "system" | "light" | "dark"

/**
 * The colors of the dark theme: Ink (near black), Charcoal (one flat grey)
 * or Smoke (a soft grey with a lighter sidebar). index.css holds the tokens.
 */
export const DARK_THEMES = ["ink", "charcoal", "smoke"] as const

export type DarkTheme = (typeof DARK_THEMES)[number]

/** The dark theme when no choice is saved. */
export const DEFAULT_DARK_THEME: DarkTheme = "charcoal"

/**
 * `--page` of each dark theme in index.css, in sRGB: the color of the
 * window behind the panes. The shell paints it before the web UI loads.
 */
export const DARK_PAGE_COLORS: Record<DarkTheme, string> = {
  ink: "#050505",
  charcoal: "#171717",
  smoke: "#202020",
}

/** The most threads that a needs-you set names (the Dock menu shows them). */
export const NEEDS_YOU_THREADS = 5

export type NeedsYou = {
  count: number
  /** At most `NEEDS_YOU_THREADS`. */
  threads: { id: string; title: string }[]
}

export type UpdateState =
  | { state: "none" }
  | { state: "downloading" }
  | { state: "ready"; version: string }

export type RunnerUpdateState =
  | { state: "none" }
  | { state: "waiting-for-turns" }
  | { state: "updating" }

/** The hub state of the runner of this Mac, as its socket answers. */
export type HubRunnerState =
  | { state: "none" }
  | { state: "paired"; url: string; line: boolean }
  | { state: "refused"; url: string; code: string }
  /** The socket does not answer, or gives no hub state. */
  | { state: "unreachable" }

/**
 * The hub of this Mac. `device` is `refused` once the hub answers 401 to
 * the credential: the owner removed this Mac, or the credential expired.
 */
export type HubState =
  | { state: "none"; runner: HubRunnerState }
  | {
      state: "paired"
      url: string
      hub: { id: string; name: string }
      device: "paired" | "refused"
      runner: HubRunnerState
    }

/**
 * The answer of `pairHub`. With `ok`, this Mac holds the pairing, and
 * `runner` says what failed when its runner did not pair.
 */
export type HubPairResult =
  | { ok: true; hub: HubState; runner?: { code: string; message: string } }
  | { ok: false; code: string; message: string }

/**
 * The answer of `readHub`: the name of the hub, so the window asks "Pair
 * with <name>?" before it uses up the code.
 */
export type HubReadResult =
  | { ok: true; hub: { id: string; name: string } }
  | { ok: false; code: string; message: string }

/**
 * The answer of `leaveHub`. This Mac holds no pairing after it. With
 * `hubRemoved` false, the hub may keep the credential: it could not be
 * reached, or it refused the removal. The owner removes the device on the
 * hub then.
 */
export type HubLeaveResult = HubState & { hubRemoved: boolean }

/** Where the app shows: the Dock (the default), the menu bar, or both. */
export const SHOW_IN = ["dock", "menu-bar", "both"] as const

export type ShowIn = (typeof SHOW_IN)[number]

/**
 * The app icon: the dark leaf on the green tile (the default), the green
 * leaf on the dark tile, or the white leaf on the dark tile. The web UI sets
 * the favicon with it. The shell sets the Dock tile, and its Dock tile
 * plug-in draws the tile while the app is closed.
 */
export const APP_ICONS = [
  "dark-on-green",
  "green-on-dark",
  "white-on-dark",
] as const

export type AppIcon = (typeof APP_ICONS)[number]

/** The icon of the bundle, and the tile when no choice is saved. */
export const DEFAULT_APP_ICON: AppIcon = "dark-on-green"

/**
 * An app of "Open in" (desktop shell issue 17): an installed editor, or
 * Finder. `icon` is the app's own icon as a data URL, or null.
 */
export type Editor = { id: string; name: string; icon: string | null }

/**
 * What the window asks "Open in" to open. The main process takes the
 * folder of the thread from the runner of this Mac, never from the window.
 * With no `path` it opens that folder. `path` is relative to the top of the
 * repository (`base: "top"`, a Changes row) or to the folder of the thread
 * (`base: "folder"`, a link in a message), or absolute.
 */
export type OpenInEditorRequest = {
  thread: string
  editor: string
  path?: string
  line?: number
  base?: "top" | "folder"
}

/** The answer of `openInEditor`. `code` says why nothing opened. */
export type OpenInEditorResult = { ok: true } | { ok: false; code: string }

/** A step of the add of a machine over SSH (desktop shell spec 5.26). */
export type RemoteStepName = "connect" | "check" | "download" | "start"

/**
 * Why a step over SSH failed. The first four come from ssh itself.
 * `unsupported`: no runner exists for the host, or it lacks a tool.
 * `no-release`: no release of this version holds the runner. `checksum`:
 * the download does not match SHA256SUMS. `missing`: the runner binary is
 * not on the host.
 */
export type RemoteFaultKind =
  | "unknown-key"
  | "changed-key"
  | "no-sign-in"
  | "unreachable"
  | "unsupported"
  | "no-release"
  | "download"
  | "checksum"
  | "missing"
  | "start"
  | "stop"
  /** Another runner serves the host than the one that the app knows. */
  | "replaced"
  /** The runner is the one of another card, or the one of this Mac. */
  | "duplicate"
  /** The runner is too old or too new for this app. */
  | "version"
  | "other"

export type RemoteFault = {
  kind: RemoteFaultKind
  step: RemoteStepName
  message: string
  /** The line of ssh or of the host that says why, as it was written. */
  line: string | null
}

/** A host key that ssh showed, for the owner to compare. */
export type RemoteHostKey = { type: string; fingerprint: string }

/** A machine that the app added over SSH, with its last connect result. */
export type RemoteMachine = {
  id: string
  /** As the owner typed it: a host, `user@host` or an alias of ssh. */
  host: string
  os: string
  cpu: string
  /** The version of the runner on the host. */
  version: string
  /** The id of the runner there. A failed connect keeps the last one. */
  runnerId: string | null
  /** The name that the runner gives itself, or null before the first read. */
  name: string | null
  /** `removed`: the runner binaries left the host, and the card stays. */
  state: "up" | "down" | "removed"
  /** `other`: a runner that the app did not start serves the host. */
  managed: "plain" | "other" | null
  agents: string[]
  /** The host ends the processes of a session at logout (logind). */
  stopsAtLogout: boolean
  /**
   * Where the start that started the runner put it: in a user scope with
   * linger on (`kept`), or in the session scope with linger off
   * (`no-linger`). Null: it runs in the
   * session scope of the ssh login, or not on Linux.
   */
  logoutScope: "kept" | "no-linger" | null
  /**
   * What a reboot of the host does to its automations, at the last connect.
   * `starts`: the runner is a service there, so they go on. `stops`: they
   * wait for the next connect. Null: the host has no active automation.
   */
  atReboot: "starts" | "stops" | null
  /**
   * The names of the variables of the runner that a service there would not
   * have. With one, the runner makes no service, and `atReboot` is `stops`.
   */
  lostEnv: string[]
  /**
   * Whether the runner signs its pushes with the key of this Mac, so one
   * subscription of a phone takes them. `own`: it keeps its own key, because a
   * device of that host has notifications with it. Null: the key did not
   * reach it yet.
   */
  pushKey: "shared" | "own" | null
  /**
   * The runner version on the host that was told of this Mac, so that host can
   * hold the push key of this Mac. Null: it was told nothing, or it forgot.
   */
  homeVersion: string | null
  fault: RemoteFault | null
  /** When the app last connected, in ms since the epoch. */
  checkedAt: number
}

/**
 * The connection of the app to the runner of an added machine (no-server
 * issue 22). The window reads that runner at `app://app/remote/<runnerId>`.
 * It gets no socket path and no detail of ssh.
 */
export type RemoteLink = {
  /** The id of the card (`RemoteMachine`). */
  id: string
  /** Null: the app does not know the runner there yet, so it reads nothing. */
  runnerId: string | null
  /**
   * `connecting`: the first try, or a new try after a connection that worked.
   * `up`: the runner answers. `away`: no answer, and the app tries again.
   * `stopped`: the app does not try again before a Reconnect, a Reinstall or
   * a wake of this Mac, and `fault` says why.
   */
  state: "connecting" | "up" | "away" | "stopped"
  fault: RemoteFault | null
}

export type RemoteProbe = {
  os: string
  cpu: string
  asset: string
  agents: string[]
  stopsAtLogout: boolean
}

export type RemoteTrustResult = { ok: true } | { ok: false; fault: RemoteFault }

export type RemoteAddResult =
  | { ok: true; machine: RemoteMachine }
  | {
      ok: false
      fault: RemoteFault
      machine: RemoteMachine | null
      /** With `unknown-key`: the key that ssh showed, for the trust step. */
      key: RemoteHostKey | null
    }

export type RemoteStep = {
  host: string
  step: RemoteStepName
  state: "running" | "done" | "failed"
  /** On the end of the check: what the host has. */
  probe?: RemoteProbe
}

export type RemoteRemoveResult =
  /** `left`: what the removal could not end, each a sentence for the owner. */
  { ok: true; left: string[] } | { ok: false; fault: RemoteFault }

/** Ends a subscription of an `on…` call. */
export type Unsubscribe = () => void

export type ShellApi = {
  // Issue 01.
  /** The version of the app. */
  version(): Promise<string>
  /** Opens an `https:` or `mailto:` link in the browser. False when refused. */
  openExternal(url: string): Promise<boolean>
  /**
   * Writes the theme and the dark theme to the copy of the main process
   * (spec section 5.20). A shell from before the dark themes ignores `dark`.
   */
  setTheme(theme: Theme, dark: DarkTheme): Promise<void>
  /** The native folder dialog, as a sheet on the window. Null on cancel. */
  chooseFolder(): Promise<string | null>

  // Issue 12.
  /**
   * Shows an alert (spec section 5.18). A click opens the thread, or the
   * section of the settings dialog.
   */
  notify(
    alert: { title: string; line: string } & (
      | { thread: string }
      | { settings: string }
    ),
  ): Promise<void>
  /** Sets the Dock badge to the count, with no badge at 0. */
  setNeedsYou(needsYou: NeedsYou): Promise<void>
  /** The main process asks the window to open a path. */
  onGo(callback: (path: string) => void): Unsubscribe

  // Issue 11.
  /** An item of the app menu or the Dock menu asks the window to act. */
  onMenu(callback: (command: MenuCommand) => void): Unsubscribe
  /**
   * The keys of the menu items, from the key table of the web UI, as
   * Electron accelerators ("CmdOrCtrl+Shift+L"). The main process builds
   * the menu again with them.
   */
  setMenuKeys(keys: MenuKeys): Promise<void>

  // Issue 03 adds the call, issue 15 makes it start the launch agent. Each
  // runner call does nothing in a build with no runner binary (spec 5.6).
  /** "Start the runner" and "Install the runner" of the banners (5.5). */
  startRunner(): Promise<void>
  // Issue 15. Settings (issue 10) draws their buttons.
  /** "Stop the runner": it stays down, at the next login too. */
  stopRunner(): Promise<void>
  /** "Remove the runner", after the confirm of the window. The store stays. */
  removeRunner(): Promise<void>
  getRunnerUpdate(): Promise<RunnerUpdateState>
  onRunnerUpdate(callback: (state: RunnerUpdateState) => void): Unsubscribe
  /** "Update now": the update stops its wait for the running turns. */
  updateRunnerNow(): Promise<void>
  /** "Show in Finder" of the runner log. */
  showRunnerLog(): Promise<void>

  // Issue 10.
  /** "Open the app at login", as the system reads it now. */
  getOpenAtLogin(): Promise<boolean>
  setOpenAtLogin(on: boolean): Promise<void>
  /**
   * The global shortcut: an Electron accelerator ("Alt+Command+Space"), or
   * "" for off. It frees the key before. `ok` is false when the system
   * refused the key: another app holds it, and the shortcut stays off.
   */
  setShortcut(key: string): Promise<{ ok: boolean }>

  // Issue 16.
  /** "Show the app in", as the main process holds it. */
  getShowIn(): Promise<ShowIn>
  /** Sets "Show the app in": the Dock, the menu bar item, or both. */
  setShowIn(where: ShowIn): Promise<void>

  // Sign-in issue 10. Sign-in issue 11 draws the screens. No answer holds
  // the credential of the hub: the main process keeps it (sign-in 5.7).
  /** The hub of this Mac, and the hub state of its runner. */
  getHub(): Promise<HubState>
  /** Reads the name of a hub from its https URL. No credential goes. */
  readHub(url: string): Promise<HubReadResult>
  /**
   * Pairs this Mac with a hub: the https URL of the hub, or its pairing
   * link, and the code. Then pairs the runner of this Mac with it too.
   */
  pairHub(url: string, code: string): Promise<HubPairResult>
  /** Removes the hub from this Mac and from its runner. */
  leaveHub(): Promise<HubLeaveResult>

  // Issue 14. The app menu items "Restart to update" and "Check for
  // updates" come with issue 11.
  getUpdate(): Promise<UpdateState>
  onUpdate(callback: (state: UpdateState) => void): Unsubscribe
  restartToUpdate(): Promise<void>

  // The app icon setting (desktop shell spec 5.25).
  /** Sets the Dock tile to the icon, and keeps it for the next start. */
  setAppIcon(icon: AppIcon): Promise<void>

  // Issue 17.
  /** The apps of "Open in" on this Mac, in the order of the menu. */
  listEditors(): Promise<Editor[]>
  /** Opens the folder of a thread, or one file in it, in an app. */
  openInEditor(request: OpenInEditorRequest): Promise<OpenInEditorResult>
  /**
   * Shows the own folder of a thread with no folder in Finder (no-folder
   * threads spec 4.3). The main process takes the path from the runner.
   */
  showThreadHome(thread: string): Promise<OpenInEditorResult>

  // Issue 19: a machine over SSH (spec 5.26).
  /** The machines that the app added over SSH. */
  remoteMachines(): Promise<RemoteMachine[]>
  /** Lets ssh store the host key that the owner saw. */
  trustRemoteHost(host: string, fingerprint: string): Promise<RemoteTrustResult>
  /**
   * Connects, checks the host, installs and starts the runner, and keeps the
   * machine. An unknown host key comes back with the key.
   */
  addRemoteMachine(host: string): Promise<RemoteAddResult>
  /** Each step of an add, a reinstall or a reconnect, as it goes. */
  onRemoteAddStep(callback: (step: RemoteStep) => void): Unsubscribe
  /** Starts the runner of a machine once more. */
  reconnectRemoteMachine(id: string): Promise<RemoteAddResult>
  /**
   * `mac`: stops the runner as it can, then forgets the machine. `runner`:
   * stops the runner and removes its binaries from the host, and the card
   * stays.
   */
  removeRemoteMachine(
    id: string,
    what: "mac" | "runner",
  ): Promise<RemoteRemoveResult>
  // No-server issue 22: the runner of an added machine.
  /** The connection of each added machine. */
  remoteLinks(): Promise<RemoteLink[]>
  /** The whole list, after each change of one. */
  onRemoteLinks(callback: (links: RemoteLink[]) => void): Unsubscribe
}

/**
 * The commands that a menu item of the main process sends to the window
 * (spec section 5.17). The web UI does each one, with the same code as its
 * key in the key table.
 */
export const MENU_COMMANDS = [
  "new-thread",
  "new-thread-no-folder",
  "settings",
  "sidebar",
  "full-list",
  "needs-you",
  "automations",
  "next-thread",
  "previous-thread",
  "back",
  "forward",
  "key-list",
  "terminal",
] as const

export type MenuCommand = (typeof MENU_COMMANDS)[number]

/** The accelerator of each menu command that has a key. */
export type MenuKeys = Partial<Record<MenuCommand, string>>

// oxlint-disable-next-line tiller/chat-wall, tiller/desktop-wall -- the sandboxed preload needs just this constant without importing the protocol barrel
export { LINK_SCHEME } from "../chat/protocol/link-scheme"

/** The name of the preload object on `window`. */
export const SHELL_GLOBAL = "tillerShell"

/** The origin of the web build in the shell. */
export const APP_ORIGIN = "app://app"

/**
 * The path of the app origin under which the main process serves the hub
 * (sign-in spec 5.7). The window reads the hub at `app://app/hub`.
 */
export const HUB_BRIDGE_PATH = "/hub"

/**
 * The path of the app origin under which the main process serves the runners
 * of the added machines, each at `/remote/<runner id>` (no-server issue 22).
 */
export const REMOTE_BRIDGE_PATH = "/remote"

/**
 * The `sandbox` attribute of each frame of agent HTML (spec section 5.3, and
 * notes spec 5.5): `allow-scripts` and never `allow-same-origin`. The frame
 * has an opaque origin, which the bridge refuses. The document of the frame
 * lets only the page layer run (web/src/components/notes/page-document.ts).
 * The page frame of the web UI sets it, and the hidden Electron check builds
 * its frame from it.
 */
export const AGENT_FRAME_SANDBOX = "allow-scripts"

/**
 * The message that the preload sends as the page subscribes to `onGo`. The
 * main process holds each path until it comes (desktop/main/go.ts).
 */
export const GO_READY = "shell:goReady"

/** The IPC channel of a call. */
export function channelOf(call: keyof ShellApi): string {
  return `shell:${call}`
}
