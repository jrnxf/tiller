// The policy of this page (no server spec 5.7). The `connect-src` comes with
// the page and stays until the next load. So a page from before the owner added
// a machine cannot reach it, and only a new load can.

/** One reload for an origin in this time: a policy that stays makes no loop. */
const AGAIN_MS = 10 * 60_000
const MARK = "tiller-policy-reload:"
/** The event comes just after the failed `fetch`. */
const EVENT_MS = 300
const SAVE_MS = 5000

const blocked = new Set<string>()
const listeners = new Set<(origin: string) => void>()

if (typeof document !== "undefined") {
  document.addEventListener("securitypolicyviolation", (event) => {
    if (event.effectiveDirective !== "connect-src") return
    if (!URL.canParse(event.blockedURI)) return
    const { origin } = new URL(event.blockedURI)
    blocked.add(origin)
    for (const listener of listeners) listener(origin)
  })
}

/** Calls `listener` each time that the policy stops a request. */
export function onBlocked(listener: (origin: string) => void): void {
  listeners.add(listener)
}

/** Whether the policy of this page stops the requests to an origin. */
export async function wasBlocked(origin: string): Promise<boolean> {
  if (!blocked.has(origin)) {
    await new Promise((resolve) => setTimeout(resolve, EVENT_MS))
  }
  return blocked.has(origin)
}

/** Asks the service worker to save the page again, with its policy of now. */
async function savePage(): Promise<void> {
  if (!("serviceWorker" in navigator)) return
  const worker = navigator.serviceWorker.controller
  if (worker === null) return
  const { port1, port2 } = new MessageChannel()
  await new Promise<void>((resolve) => {
    port1.addEventListener("message", () => resolve())
    port1.start()
    setTimeout(resolve, SAVE_MS)
    worker.postMessage({ type: "save-page" }, [port2])
  })
  port1.close()
}

/**
 * Loads the page again to get the policy that allows `origin`. False: it did so
 * just now, and a new load does not help.
 */
export async function reloadPage(origin: string): Promise<boolean> {
  try {
    const last = Number(window.sessionStorage.getItem(MARK + origin) ?? 0)
    if (Math.abs(Date.now() - last) < AGAIN_MS) return false
    window.sessionStorage.setItem(MARK + origin, String(Date.now()))
  } catch {
    // Without the mark, a policy that stays would load the page for ever.
    return false
  }
  await savePage()
  window.location.reload()
  return true
}
