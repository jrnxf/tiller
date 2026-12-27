// The repository marks of the sidebar (needs-you sidebar, issue 06): the
// list, the image, and the upload of the owner from Settings. An upload wins
// over a file of the repository, and a lookup never replaces it.
//
// The image route sends a file of a repository, an SVG that no one checked,
// so it never runs on the origin of the app: nosniff, and a sandbox CSP that
// allows no script. The app shows it only in an img tag.

import { imageTypeOf, sniff } from "@jrnxf/tiller/chat/server"

import {
  deleteUploadedMark,
  getRepositoryMark,
  listRepositoryMarks,
  setUploadedMark,
} from "../../db/repository-marks"
import { MARK_MAX_BYTES, publishMarkChange } from "../../repo/marks"
import { repositoryParam } from "../request"
import { HttpError, json, type Route } from "../router"

import type { Db } from "../../db/pool"
import type { MarkLookup } from "../../repo/marks"
import type {
  RepositoryImagesResponse,
  RepositoryMarksResponse,
} from "../api-types"

/** The formats of an upload: PNG, JPEG or WebP. */
const uploadTypes: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
])

// The bytes come from a repository or the owner. These headers keep an SVG
// from running a script on the origin of the app, also when it is opened as
// a page. Inline styles stay, so an SVG that sets its colors in a style
// element still draws.
export const markHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const

/** The approved run profiles of the repositories. */
export type RepositoryProfiles = {
  /** The repositories that have one. */
  repositories(): Promise<string[]>
  /** The state of the image of each. */
  images(): Promise<RepositoryImagesResponse["images"]>
}

export function repositoryMarkRoutes(deps: {
  db: Db
  /** With none, no repository has a run profile. */
  profiles?: RepositoryProfiles
  /** With none, the GitHub App is not set up: a removal reads no file. */
  lookup?: Pick<MarkLookup, "check">
}): Route[] {
  const { db, lookup } = deps
  return [
    {
      method: "GET",
      path: "/api/repository-marks",
      async handler({ url }) {
        // Only Repositories needs Podman. Keep it off the sidebar read.
        if (url.searchParams.get("images") === "1") {
          const images = (await deps.profiles?.images()) ?? {}
          return json({ images } satisfies RepositoryImagesResponse)
        }
        return json(await markBody(deps))
      },
    },
    {
      method: "GET",
      path: "/api/repositories/:owner/:name/mark",
      async handler({ params, url }) {
        const repository = repositoryParam(params)
        const mark = await getRepositoryMark(db, repository)
        if (mark === null) {
          throw new HttpError(
            404,
            "not_found",
            `${repository} has no mark.`,
            markHeaders,
          )
        }
        // The app asks with the version of the bytes, so that URL never
        // changes. Any other URL asks again each time.
        const fixed = url.searchParams.get("v") === mark.version
        return new Response(Buffer.from(mark.bytes), {
          headers: {
            ...markHeaders,
            "Content-Type": mark.mediaType,
            "Cache-Control": fixed
              ? "private, max-age=31536000, immutable"
              : "private, no-cache",
          },
        })
      },
    },
    {
      method: "PUT",
      path: "/api/repositories/:owner/:name/mark",
      acceptsBytes: true,
      async handler({ params, request }) {
        const repository = repositoryParam(params)
        const bytes = await readMark(request)
        const sniffed = sniff(bytes)
        if (sniffed.kind !== "image" || !uploadTypes.has(sniffed.mediaType)) {
          throw new HttpError(
            415,
            "unsupported_media_type",
            "A mark must be a PNG, a JPEG or a WebP.",
          )
        }
        await setUploadedMark(db, repository, {
          mediaType: sniffed.mediaType,
          bytes,
        })
        publishMarkChange()
        return json(await markBody(deps))
      },
    },
    {
      method: "DELETE",
      path: "/api/repositories/:owner/:name/mark",
      async handler({ params }) {
        const repository = repositoryParam(params)
        if (!(await deleteUploadedMark(db, repository))) {
          throw new HttpError(
            404,
            "not_found",
            `${repository} has no uploaded mark.`,
          )
        }
        publishMarkChange()
        // The file of the repository shows again once the lookup has read
        // it. The answer does not wait for GitHub: the lookup sends its own
        // frame, and its stop waits for the read.
        if (lookup !== undefined) {
          void lookup.check(repository).catch((error: unknown) => {
            const text = error instanceof Error ? error.message : String(error)
            console.warn(`The mark lookup of ${repository} failed: ${text}`)
          })
        }
        return json(await markBody(deps))
      },
    },
  ]
}

async function markBody(deps: {
  db: Db
  profiles?: RepositoryProfiles
}): Promise<RepositoryMarksResponse> {
  const [marks, profiled] = await Promise.all([
    listRepositoryMarks(deps.db),
    deps.profiles?.repositories() ?? [],
  ])
  return { marks, profiled }
}

// The body of an upload, up to MARK_MAX_BYTES. The Content-Length decides
// before a byte is read, and the read checks it again.
async function readMark(request: Request): Promise<Uint8Array> {
  const header = request.headers.get("content-length")
  const length = header !== null && /^\d+$/.test(header) ? Number(header) : null
  if (length === null) {
    throw new HttpError(
      411,
      "length_required",
      "The upload needs a Content-Length.",
    )
  }
  if (length > MARK_MAX_BYTES) throw tooLarge()
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.byteLength > MARK_MAX_BYTES) throw tooLarge()
  if (bytes.byteLength === 0 || imageTypeOf(bytes) === null) {
    throw new HttpError(
      415,
      "unsupported_media_type",
      "A mark must be a PNG, a JPEG or a WebP.",
    )
  }
  return bytes
}

function tooLarge(): HttpError {
  return new HttpError(
    413,
    "payload_too_large",
    `A mark is at most ${MARK_MAX_BYTES / 1024}KB.`,
  )
}
