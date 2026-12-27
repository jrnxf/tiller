/* global self, URL */
// The service worker of the web app (spec 5.12). It does two things: it
// shows a notification for every push, and it opens the URL of the payload
// on a tap. Safari removes the permission of an app that gets a push and
// shows nothing, so the push handler always calls showNotification, also for
// an empty or a broken payload.

self.addEventListener("install", () => {
  void self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim())
})

function readPayload(event) {
  try {
    const data = event.data ? event.data.json() : null
    if (data && typeof data === "object") return data
  } catch {
    // A payload that is not JSON still gets a notification.
  }
  return {}
}

// The service sends a declarative push message: { web_push, notification:
// { title, body, navigate } }. Safari 18.4 and later shows it with no push
// event. This handler runs for a browser that does not know that format.
// It still reads the older flat { title, body, url } shape.
function notificationOf(payload) {
  const inner = payload.notification
  if (inner && typeof inner === "object") {
    return { title: inner.title, body: inner.body, url: inner.navigate }
  }
  return payload
}

self.addEventListener("push", (event) => {
  const payload = notificationOf(readPayload(event))
  const title =
    typeof payload.title === "string" && payload.title !== ""
      ? payload.title
      : "tiller"
  const body = typeof payload.body === "string" ? payload.body : ""
  const url = typeof payload.url === "string" ? payload.url : "/"
  // SPIKE: report the push to the runner.
  event.waitUntil(
    fetch("/spike/push/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body, agent: self.navigator.userAgent }),
    }).catch(() => undefined),
  )
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/favicon.svg",
      data: { url },
    }),
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const requested = event.notification.data && event.notification.data.url
  // Only a page of this app opens. A foreign URL goes to the start page.
  let target = new URL("/", self.location.origin)
  try {
    const resolved = new URL(requested || "/", self.location.origin)
    if (resolved.origin === self.location.origin) target = resolved
  } catch {
    // Keep the start page.
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      })
      for (const client of windows) {
        if ("navigate" in client && "focus" in client) {
          // navigate() rejects for a window that this worker does not
          // control. Then the next window, or a new one, opens the page.
          // It gives null when the window went to the page but this worker
          // does not control the page. That is a success too, and only an
          // exception counts as a failure.
          try {
            const moved = await client.navigate(target.href)
            return (moved || client).focus()
          } catch {
            // Try the next window.
          }
        }
      }
      return self.clients.openWindow(target.href)
    })(),
  )
})
