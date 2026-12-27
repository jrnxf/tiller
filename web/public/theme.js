/* global document, localStorage, window */
// Sets the theme, the chat width and the favicon before the first paint, so
// a dark page never flashes light, the thread column never jumps, and the
// tab never shows the default icon in place of the chosen one.
// It is a file and not an inline script, because the CSP blocks inline
// scripts. src/lib/theme.ts, src/lib/chat-width.ts and src/lib/app-icon.ts own
// the same keys and keep them current after load.
;(function () {
  var choice = "system"
  try {
    var held = localStorage.getItem("theme")
    if (held === "light" || held === "dark") choice = held
  } catch {
    // A blocked storage leaves the system theme.
  }
  var dark =
    choice === "dark" ||
    (choice === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches)
  var root = document.documentElement
  root.classList.toggle("dark", dark)
  // The dark theme, from DARK_THEMES of desktop/contract.ts. Charcoal is the
  // default (DEFAULT_DARK_THEME). src/theme.test.ts fails when the lists
  // differ.
  var darkTheme = "charcoal"
  try {
    var heldDark = localStorage.getItem("dark-theme")
    if (heldDark === "ink" || heldDark === "smoke") darkTheme = heldDark
  } catch {
    // A blocked storage leaves the default dark theme.
  }
  root.dataset.darkTheme = darkTheme
  try {
    var width = localStorage.getItem("chat-width")
    if (width === "wide" || width === "full") root.dataset.chatWidth = width
  } catch {
    // A blocked storage leaves the default width.
  }
  // The boot frame of index.html shows the thin sidebar. The first frame of
  // the app has none when the owner hid the sidebar (HIDDEN_KEY of
  // src/components/shell.tsx), and the desktop shell (SHELL_GLOBAL of
  // desktop/contract.ts) puts the corner after its traffic lights, so the
  // frame stays off there.
  try {
    if (
      window.agentsShell !== undefined ||
      localStorage.getItem("agents:sidebar-hidden") === "true"
    ) {
      root.dataset.boot = "off"
    }
  } catch {
    // A blocked storage leaves the sidebar shown, as the app does.
  }
  // The key of the search row in the boot frame, as keyLabel of
  // src/lib/keys.ts writes it.
  if (window.navigator && /mac|iphone|ipad/i.test(window.navigator.platform)) {
    root.dataset.keys = "mac"
  }
  try {
    var icon = localStorage.getItem("app-icon")
    var link = document.querySelector('link[rel="icon"]')
    // The icons but the default, from APP_ICONS of desktop/contract.ts. A
    // script with no build step cannot import it: src/theme.test.ts fails
    // when the two lists differ.
    if (link && (icon === "green-on-dark" || icon === "white-on-dark")) {
      link.href = "/favicon-" + icon + ".svg"
    }
  } catch {
    // A blocked storage leaves the default icon.
  }
})()
