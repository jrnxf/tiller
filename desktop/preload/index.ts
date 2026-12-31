// The preload: one object on `window`, through contextBridge. Its type is the
// contract (desktop/contract.ts), so a call that the contract marks as built
// and no feature gives fails the type check. A later issue adds its feature
// file here, in the one list below.
//
// The window runs with `sandbox`, so this script can require only `electron`.
// desktop/build.ts bundles it into one file.

import { contextBridge } from "electron"

import { SHELL_GLOBAL, type ShellApi } from "../contract"
import { alertsCalls } from "./alerts"
import { appIconCalls } from "./app-icon"
import { editorCalls } from "./editor"
import { externalCalls } from "./external"
import { folderCalls } from "./folder"
import { loginCalls } from "./login"
import { menusCalls } from "./menus"
import { ownerCalls } from "./owner"
import { remoteCalls } from "./remote"
import { runnerCalls } from "./runner"
import { shortcutCalls } from "./shortcut"
import { themeCalls } from "./theme"
import { trayCalls } from "./tray"
import { updateCalls } from "./update"
import { versionCalls } from "./version"

const api: ShellApi = {
  ...versionCalls,
  ...externalCalls,
  ...themeCalls,
  ...folderCalls,
  ...alertsCalls,
  ...ownerCalls,
  ...runnerCalls,
  ...updateCalls,
  ...menusCalls,
  ...loginCalls,
  ...shortcutCalls,
  ...trayCalls,
  ...appIconCalls,
  ...editorCalls,
  ...remoteCalls,
}

contextBridge.exposeInMainWorld(SHELL_GLOBAL, api)
