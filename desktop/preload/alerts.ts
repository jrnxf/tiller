import { ipcRenderer } from "electron"

import { GO_READY, type ShellApi } from "../contract"
import { invoke, listen } from "./invoke"

export const alertsCalls: Pick<ShellApi, "notify" | "setNeedsYou" | "onGo"> = {
  notify: (alert) => invoke("notify", alert) as Promise<boolean>,
  setNeedsYou: (needsYou) => invoke("setNeedsYou", needsYou) as Promise<void>,
  onGo(callback) {
    const stop = listen("onGo", (path) => {
      if (typeof path === "string") callback(path)
    })
    // A message with no listener is lost, so the main process holds each
    // path until the page says that it listens.
    ipcRenderer.send(GO_READY)
    return stop
  },
}
