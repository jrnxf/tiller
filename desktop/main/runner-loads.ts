// The load lock of the runner paths (desktop shell spec, section 5.3, item
// 4). An answer of a runner, such as an HTML attachment, must never load as a
// page, a frame, a script, a style or a worker of the app origin.
//
// Chromium sends no `Sec-Fetch-Dest` header on the `app` scheme (Electron
// 45.7, found in issue 02), so the bridge cannot read what loads an answer.
// The session can: `webRequest` gives the resource type of each request,
// before the scheme handler runs. A runner path loads only as a fetch
// (`xhr`), an image or a media file. Each other type is canceled, so the
// request never reaches the socket. The bridge keeps its own check of the
// header, for a Chromium that sends it.

//
// A lock, not a feature: shell.ts starts it with the other locks, before the
// window loads. A session keeps only one `onBeforeRequest` listener (a new
// call replaces the old one), so no other code may set one on the default
// session. A later need for one adds its check here.

import { type Session } from "electron"

import { isRunnerUrl } from "./scheme"

const ALLOWED: ReadonlySet<string> = new Set(["xhr", "image", "media"])

/** True when a request of this resource type may load this URL. */
export function allowsLoad(url: string, resourceType: string): boolean {
  return !isRunnerUrl(url) || ALLOWED.has(resourceType)
}

/** Cancels each load of a runner path that is not a fetch or a media file. */
export function lockRunnerLoads(session: Session): void {
  session.webRequest.onBeforeRequest(
    { urls: ["app://app/*"] },
    (details, done) => {
      const allowed = allowsLoad(details.url, details.resourceType)
      if (!allowed) {
        console.warn(
          `[bridge] refused a load of type ${details.resourceType} on a runner path`,
        )
      }
      done({ cancel: !allowed })
    },
  )
}
