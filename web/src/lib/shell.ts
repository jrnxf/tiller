// The desktop shell (desktop/). In the shell, the preload puts one object on
// `window`, with the calls of desktop/contract.ts. In a browser it is absent,
// so each caller checks it first.

import { PHONE_APP_AGENT } from "@shared/page/phone-app"
import { PAGE_FROM_RUNNER, PAGE_SOURCE_META } from "@shared/page/source"

import { SHELL_GLOBAL, type ShellApi } from "../../../desktop/contract"

export const shell: ShellApi | undefined =
  typeof window === "undefined"
    ? undefined
    : (window as unknown as Record<string, ShellApi | undefined>)[SHELL_GLOBAL]

/**
 * A runner serves this page at its door (no server spec 5.4): the page reads
 * that runner at its own origin, and the door says so with a tag in the HTML.
 */
export const atDoor: boolean =
  shell === undefined &&
  typeof document !== "undefined" &&
  document.querySelector<HTMLMetaElement>(`meta[name="${PAGE_SOURCE_META}"]`)
    ?.content === PAGE_FROM_RUNNER

/**
 * The native phone app shows this page under its own bar. That bar has Back and
 * the name of the screen, so the page does not draw them again.
 */
export const inPhoneApp: boolean =
  typeof navigator !== "undefined" &&
  navigator.userAgent.includes(PHONE_APP_AGENT)

// The page fills the phone down to its edge there. Only with this word does
// WebKit give `env(safe-area-inset-bottom)`, the room of the home bar.
if (inPhoneApp) {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      "content",
      "width=device-width, initial-scale=1.0, viewport-fit=cover",
    )
}

// The title bar is hidden in the shell, so index.css makes room for the
// traffic lights and marks the drag area under this attribute.
if (shell) document.documentElement.dataset.shell = ""
