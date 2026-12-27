// The upload and the read of an attachment of a device on the hub (hub copy
// issue 11). The read sends a file back so that it never runs on the origin
// of the app: an image with the type that its bytes show, any other file as a
// download, both with nosniff and a sandbox CSP.

import { disposition } from "@jrnxf/tiller/chat/server"

import {
  DeviceFileProblem,
  openDeviceFile,
  uploadDeviceFile,
} from "../../hub/uploads"
import { json, type Route } from "../router"

import type { Db } from "../../db/pool"
import type { HubFileStore } from "../../hub/files"

// The bytes come from the owner. These headers keep an HTML or an SVG file
// from running a script on the origin of the app.
export const readHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  // The bytes of an id never change.
  "Cache-Control": "private, max-age=86400, immutable",
}

// The answer of a refusal on the protocol paths (thread protocol spec 5.1):
// `{code, message}`, as the runner answers the same paths.
function problem(error: DeviceFileProblem): Response {
  return Response.json(
    { code: error.code, message: error.message },
    { status: error.status, headers: { "Cache-Control": "no-store" } },
  )
}

/**
 * The file paths of a device on the hub (hub copy issue 11), beside the
 * paths of the host. They have no runner mark, so the guard lets only a
 * device credential in: no credential gets 401, and a runner credential
 * gets 403 `credential_kind` (sign-in spec 5.9).
 */
export function hubAttachmentRoutes(deps: {
  db: Db
  store: HubFileStore
}): Route[] {
  const { db, store } = deps
  return [
    {
      method: "POST",
      path: "/v1/attachments",
      acceptsBytes: true,
      async handler({ request, url }) {
        try {
          const { attachment, written } = await uploadDeviceFile(
            store,
            {
              name: url.searchParams.get("name") ?? "",
              contentLength: request.headers.get("content-length"),
              body: request.body,
            },
            () => request.signal.aborted,
          )
          return json({ attachment }, { status: written ? 201 : 200 })
        } catch (error) {
          if (error instanceof DeviceFileProblem) return problem(error)
          throw error
        }
      },
    },
    {
      method: "GET",
      path: "/v1/attachments/:id",
      async handler({ params }) {
        try {
          const { attachment, file } = await openDeviceFile(
            db,
            store,
            params.id ?? "",
          )
          const image =
            attachment.kind === "image" && attachment.mediaType !== null
          return new Response(file, {
            headers: {
              ...readHeaders,
              "Content-Type": image
                ? (attachment.mediaType ?? "")
                : "application/octet-stream",
              "Content-Disposition": disposition(
                image ? "inline" : "attachment",
                attachment.name,
              ),
            },
          })
        } catch (error) {
          if (error instanceof DeviceFileProblem) return problem(error)
          throw error
        }
      },
    },
  ]
}
