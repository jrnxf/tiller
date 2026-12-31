// The one list of the features of the main process. A later issue adds its
// feature here, with the preload half in desktop/preload/index.ts.

import { alertsFeature } from "./alerts"
import { appIconFeature } from "./app-icon"
import { editorFeature } from "./editor"
import { externalFeature } from "./external"
import { type Feature } from "./feature"
import { folderFeature } from "./folder"
import { goFeature } from "./go"
import { loginFeature } from "./login"
import { menusFeature } from "./menus"
import { ownerFeature } from "./owner"
import { remoteFeature } from "./remote"
import { runnerFeature } from "./runner"
import { shortcutFeature } from "./shortcut"
import { themeFeature } from "./theme"
import { trayFeature } from "./tray"
import { updateFeature } from "./update"
import { versionFeature } from "./version"

export const features: readonly Feature[] = [
  versionFeature,
  externalFeature,
  themeFeature,
  folderFeature,
  editorFeature,
  alertsFeature,
  ownerFeature,
  runnerFeature,
  updateFeature,
  goFeature,
  menusFeature,
  loginFeature,
  shortcutFeature,
  trayFeature,
  // After the tray: the Dock icon goes on the tile that the policy left.
  appIconFeature,
  remoteFeature,
]
