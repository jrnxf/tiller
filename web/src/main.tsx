import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import { startShortcut } from "./lib/global-shortcut"
import { shell } from "./lib/shell"
import { AppRouter, router } from "./router"

const root = document.getElementById("root")
if (!root) throw new Error("The page has no #root element")

// The service worker makes the app installable and shows each push (spec
// 5.12). A browser with no support, or a refusal, leaves the app as it was.
// The desktop shell has none: its scheme allows no service worker, and it
// shows its own alerts.
if (!shell && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined)
}

// The desktop shell: the alerts, the Dock badge, and the paths that the main
// process opens (desktop shell issue 12).
if (shell) {
  const api = shell
  void import("./lib/shell-alerts").then(({ startShellAlerts }) =>
    startShellAlerts(api, router),
  )
  void import("./lib/phone-notice").then(({ startPhoneNotice }) =>
    startPhoneNotice(api),
  )
  void import("./lib/reminder-alerts").then(({ startReminderAlerts }) =>
    startReminderAlerts(api),
  )
  // The global shortcut that the owner set in Settings (issue 10). The
  // Settings screen imports the module too, so it comes with the page.
  startShortcut(api)
}

// The first paint waits for the loader of the page, so a load whose data
// comes with the script (the Link header of the page) shows the page at once
// and not a skeleton for one frame. A slow read shows the skeleton after
// firstPaintWaitMs: the router keeps the load that started here.
const firstPaintWaitMs = 1000

void Promise.race([
  router.load().catch(() => undefined),
  new Promise((done) => setTimeout(done, firstPaintWaitMs)),
]).then(() => {
  createRoot(root).render(
    <StrictMode>
      <AppRouter />
    </StrictMode>,
  )
})
