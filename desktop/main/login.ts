// "Open the app at login" (desktop shell spec 5.6 and 5.14, issue 10): the
// login item of the app, not of the runner. Off by default. On macOS the
// call "may silently fail" for an app that is not signed (spec section 2),
// so the window reads the setting again after each write.
//
// Only a package that runs for the owner changes the login items of the
// Mac. A dev build would add the bare Electron binary, and a hidden check
// must leave the Mac as it was. Both get a setting in memory.

import { app } from "electron"

import { type Feature } from "./feature"

export type LoginItem = {
  get(): boolean
  set(on: boolean): void
}

function systemLoginItem(): LoginItem {
  return {
    get: () => app.getLoginItemSettings().openAtLogin,
    set: (on) => app.setLoginItemSettings({ openAtLogin: on }),
  }
}

function memoryLoginItem(): LoginItem {
  let on = false
  return {
    get: () => on,
    set: (next) => {
      on = next
    },
  }
}

function loginItemOf(hidden: boolean): LoginItem {
  const own =
    app.isPackaged && !hidden && process.env.TILLER_DESKTOP_DATA === undefined
  return own ? systemLoginItem() : memoryLoginItem()
}

let item: LoginItem | null = null

export const loginFeature: Feature = {
  name: "login",
  handlers: {
    getOpenAtLogin: () => item?.get() ?? false,
    setOpenAtLogin(_context, on) {
      if (typeof on !== "boolean") throw new Error("A switch is on or off.")
      item?.set(on)
    },
  },
  start(context) {
    item = loginItemOf(context.hidden)
  },
}
