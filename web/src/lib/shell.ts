// The desktop shell (desktop/). In the shell, the preload puts one object on
// `window`, with the calls of desktop/contract.ts. In a browser it is absent,
// so each caller checks it first.

import { PAGE_FROM_RUNNER, PAGE_SOURCE_META } from "@shared/page/source"

import { SHELL_GLOBAL, type ShellApi } from "../../../desktop/contract"

export const shell: ShellApi | undefined =
  typeof window === "undefined"
    ? undefined
    : (window as unknown as Record<string, ShellApi | undefined>)[SHELL_GLOBAL]

/**
 * A runner serves this page at its door (no server spec 5.4): the page reads
 * that runner at its own origin, and it calls no hub. The door says so with a
 * tag in the HTML.
 */
export const atDoor: boolean =
  shell === undefined &&
  typeof document !== "undefined" &&
  document.querySelector<HTMLMetaElement>(`meta[name="${PAGE_SOURCE_META}"]`)
    ?.content === PAGE_FROM_RUNNER

/**
 * The app may read the host API. The shell sends nothing to the hub until
 * the sign-in spec lands (desktop shell spec 5.4), so it reads none. The
 * browser build reads it as today. A runner has no host API.
 */
export const readsHost: boolean = shell === undefined && !atDoor

// The title bar is hidden in the shell, so index.css makes room for the
// traffic lights and marks the drag area under this attribute.
if (shell) document.documentElement.dataset.shell = ""
