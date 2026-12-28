/* global fetch, self, URL */
// The service worker of the web app (spec 5.12). It shows a notification for
// every push, tells the runner that sent it that it came, and opens the URL
// of the payload on a tap. Safari removes the permission of an app that gets a
// push and shows nothing, so the push handler shows one also for an empty or a
// broken payload.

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
// { title, body, navigate } }. Safari 18.4 and later shows it by itself. This
// is for a browser that does not know that format.
// It still reads the older flat { title, body, url } shape.
function notificationOf(payload) {
  const inner = payload.notification
  if (inner && typeof inner === "object") {
    const { title, body, navigate: url, data: send } = inner
    return { title, body, url, send }
  }
  return payload
}

// Tells the runner that a push came (no server spec 5.6), so Settings can say
// when. `send` names the push and the runner that sent it: another machine of
// the owner sends to this subscription too, and only the runner of this page
// gets the report. A push of the hub has no id. A report that fails is lost:
// the alert is what counts.
async function report(send) {
  if (!send || typeof send.id !== "string") return
  try {
    await fetch("/v1/push/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: send.id, runner: send.runner }),
    })
  } catch {
    // The device is not on the network of the runner.
  }
}

self.addEventListener("push", (event) => {
  // Safari read the declarative message by itself, and it shows the alert
  // when this handler shows none. The event then has no data.
  if (event.notification) {
    const { data } = event.notification
    event.waitUntil(report(data))
    return
  }
  const payload = notificationOf(readPayload(event))
  const title =
    typeof payload.title === "string" && payload.title !== ""
      ? payload.title
      : "tiller"
  const body = typeof payload.body === "string" ? payload.body : ""
  const url = typeof payload.url === "string" ? payload.url : "/"
  event.waitUntil(
    self.registration
      .showNotification(title, { body, icon: "/favicon.svg", data: { url } })
      .then(() => report(payload.send)),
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

// --- The page files (no server spec 5.5) ------------------------------------
// The installed app opens while the machine that serves it does not answer.
//
// The build writes the list of its files in front of this script
// (web/page-files.ts), so a new build is a new script. The browser then runs
// `install`, which saves the whole build. When one file fails, the install
// fails, and the worker and the files of the old build stay. The switch to the
// new build is the one step that the browser makes after the install.
//
// Only `saveBuild` writes to the cache, and only files of that list. So no
// answer of `/v1/`, no pairing and no credential can enter it.
//
// A dev server has no list, and then this part does nothing.

const build = self.tillerBuild
const cachePrefix = "tiller-page-"
const cacheName = build && cachePrefix + build.id

// How long the page waits for a machine that says nothing, such as one that
// sleeps. After this, the saved page opens.
const answerWaitMs = 2000

// The older builds that stay. A tab of an old build can still ask for a script
// that it did not need before, and the machine no longer has that script. Each
// build is about 4 MB.
const oldBuilds = 2

/** The page of this build, as the machine serves it. */
async function fetchPage() {
  const answer = await self.fetch("/", { cache: "no-store" })
  const html = await answer.text()
  // The machine can get a new build in the middle of the install.
  if (!answer.ok || !html.includes(build.tag)) {
    throw new Error("The page is of another build.")
  }
  const headers = new Headers(answer.headers)
  // They tell how the bytes came, and which reads to start with them.
  for (const name of ["content-encoding", "content-length", "link"]) {
    headers.delete(name)
  }
  return new Response(html, { headers })
}

/** A file of this build. A body with another hash rejects. */
async function fetchFile(path, integrity) {
  const answer = await self.fetch(path, { integrity })
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}.`)
  return answer
}

async function saveBuild() {
  // The page first: a machine with another build has no use for the rest.
  const page = await fetchPage()
  // Each file is here before the first one is saved.
  const files = await Promise.all(
    Object.entries(build.files).map(async ([path, integrity]) => [
      path,
      await fetchFile(path, integrity),
    ]),
  )
  files.push(["/", page])
  try {
    const cache = await self.caches.open(cacheName)
    await Promise.all(files.map(([path, answer]) => cache.put(path, answer)))
  } catch (error) {
    // A full disk. Part of a build is of no use.
    await self.caches.delete(cacheName)
    throw error
  }
}

async function install() {
  try {
    await saveBuild()
  } catch (error) {
    // The worker of the old build stays, with its files. With no such worker,
    // this one starts without files, because a push needs a worker.
    if (self.registration.active) throw error
  }
}

let savedAgain = false

/**
 * Saves the build again after the browser lost it or could not read it. One
 * try in the life of this worker, because a disk can stay full. The browser
 * starts a worker anew when the app opens after a pause.
 */
async function saveAgain() {
  if (savedAgain) return
  savedAgain = true
  // With no copy, the machine still serves the page.
  await saveBuild().catch(() => undefined)
}

/** Saves only the page again. The policy in its header can change. */
async function savePage() {
  try {
    const page = await fetchPage()
    await (await self.caches.open(cacheName)).put("/", page)
  } catch {
    // The saved page stays, or the machine has a new build, which saves its own.
  }
}

/** The page names the machines that it may connect to in this header. */
const policyOf = (answer) => answer.headers.get("content-security-policy")

async function removeOldBuilds() {
  // The names come in the order in which the caches were made.
  const old = await otherBuilds()
  await Promise.all(
    old.slice(0, -oldBuilds).map((name) => self.caches.delete(name)),
  )
}

/**
 * A saved file, or undefined when there is none or the browser cannot read it.
 * It reads the whole body here: an answer that breaks on its way to the page
 * leaves the page blank.
 */
async function readSaved(path, name) {
  try {
    const saved = await self.caches.match(path, {
      cacheName: name,
      ignoreVary: true,
    })
    return saved && new Response(await saved.arrayBuffer(), saved)
  } catch {
    return undefined
  }
}

/** The names of the caches of the other builds. */
async function otherBuilds() {
  const names = await self.caches.keys().catch(() => [])
  return names.filter(
    (name) => name.startsWith(cachePrefix) && name !== cacheName,
  )
}

/** The answer of the machine, or the saved file when it gives none. */
async function machineFirst(request, path) {
  const stop = new AbortController()
  const answer = self.fetch(request, { signal: stop.signal })
  // A late failure has no reader.
  answer.catch(() => undefined)
  const wait = new Promise((resolve) => {
    setTimeout(resolve, answerWaitMs)
  })
  try {
    const first = await Promise.race([answer, wait])
    // A front answers 502 for a machine that is not there.
    if (first && first.status < 500) return first
  } catch {
    // No connection.
  }
  const saved = await readSaved(path, cacheName)
  if (!saved) return answer
  // Chromium holds the next request of a URL while an older one waits. So a
  // reload after the machine wakes would show the saved page again.
  stop.abort()
  return saved
}

/**
 * The page. An open that the machine answers also checks the saved page: it can
 * be gone, or have the policy from before the owner added a machine.
 */
function openPage(event) {
  const answer = machineFirst(event.request, "/")
  event.respondWith(answer)
  event.waitUntil(
    answer.then(
      async (page) => {
        if (!page.ok) return
        const saved = await readSaved("/", cacheName)
        if (!saved) await saveAgain()
        else if (policyOf(saved) !== policyOf(page)) await savePage()
      },
      () => undefined,
    ),
  )
}

/** A file with a hash in its name is the same in each build that has it. */
async function savedFirst(event, path) {
  const saved = await readSaved(path, cacheName)
  if (saved) return saved
  for (const name of await otherBuilds()) {
    const older = await readSaved(path, name)
    if (older) return older
  }
  const answer = await self.fetch(event.request)
  if (answer.ok && Object.hasOwn(build.files, path)) {
    event.waitUntil(saveAgain())
  }
  return answer
}

if (build) {
  self.addEventListener("install", (event) => {
    event.waitUntil(install())
  })

  self.addEventListener("activate", (event) => {
    event.waitUntil(removeOldBuilds())
  })

  // The page asks for this before it loads again to reach a new machine.
  self.addEventListener("message", (event) => {
    if (event.data?.type !== "save-page") return
    event.waitUntil(savePage().then(() => event.ports[0]?.postMessage("done")))
  })

  self.addEventListener("fetch", (event) => {
    const { request } = event
    const { origin, pathname } = new URL(request.url)
    if (request.method !== "GET" || origin !== self.location.origin) return
    if (/^\/(?:v1|api|hooks)(?:\/|$)/.test(pathname)) return
    if (pathname.startsWith("/assets/")) {
      event.respondWith(savedFirst(event, pathname))
    } else if (Object.hasOwn(build.files, pathname)) {
      event.respondWith(machineFirst(request, pathname))
    } else if (request.mode === "navigate" && !/\.[^/.]+$/.test(pathname)) {
      // Each path of the app is the one page, as the server has it.
      openPage(event)
    }
  })
}
