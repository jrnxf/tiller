// The ports of the new thread page (thread screens issue 06): the settings
// of the app and the folder dialog. The settings live in the window until
// desktop shell issue 10. The trust marks live on the runner (issue 12).
import {
  storedSettings,
  type AppSettings,
  type RunsOn,
  type SettingsPort,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { shell } from "../lib/shell"
import { windowStorage } from "./thread-sources"

/** The settings of the app: where new threads run, the mode of a repository. */
export const appSettings: SettingsPort = storedSettings(windowStorage)

/** The settings of the app, as a React store. */
export function useAppSettings(): AppSettings {
  return React.useSyncExternalStore(appSettings.subscribe, appSettings.read)
}

/** The name of each place where a new thread runs. */
export const RUNS_ON_LABELS: Readonly<Record<RunsOn, string>> = {
  mac: "This Mac",
  host: "Host",
}

/**
 * No host runner speaks the protocol yet (decision 0014, item 4), so "Host"
 * of "Where a new thread runs" counts as This Mac.
 */
export const HOST_SPEAKS = false

/** Opens the native folder dialog. Null on cancel. */
export type ChooseFolder = () => Promise<string | null>

/** The folder of the fake dialog of a dev build in the browser. */
export const FAKE_FOLDER = "/home/user/code/sketches"

/**
 * The folder dialog of the window: the preload call of the desktop shell.
 * A dev build in the browser gets a fake that gives one folder, so the
 * fake source can start a thread there. A browser app has none.
 */
export const appChooseFolder: ChooseFolder | null = shell
  ? shell.chooseFolder.bind(shell)
  : import.meta.env.DEV
    ? () => Promise.resolve(FAKE_FOLDER)
    : null
