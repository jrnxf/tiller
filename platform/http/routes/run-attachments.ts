// The upload and the read of an attachment of a run (interactive session spec
// 4.3, 6.1). The upload takes the bytes of any content type with a
// Content-Length, and the store stops at the limit of its kind. The read
// sends a file back with the headers of ./attachments.ts.

import {
  disposition,
  nameBreaksLine,
  nameHasSeparator,
} from "@jrnxf/tiller/chat/server"

import { attachmentLimits } from "../../attachments/limits"
import { UploadError, type AttachmentStore } from "../../attachments/store"
import { getAttachment, type AttachmentRecord } from "../../db/attachments"
import { uuidPattern } from "../request"
import { HttpError, json, type Route } from "../router"
import { readHeaders } from "./attachments"

import type { AttachmentError } from "../../attachments/service"
import type { Db } from "../../db/pool"
import type {
  ApiAttachment,
  ApiErrorCode,
  UploadAttachmentResponse,
} from "../api-types"

export function toApiAttachment(record: AttachmentRecord): ApiAttachment {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    mediaType: record.mediaType,
    bytes: record.bytes,
    width: record.width,
    height: record.height,
    removed: record.removedAt !== null,
  }
}

/** A refused claim of a send (spec 6.1): 400 for an id twice, else 409. */
export function attachmentHttpError(error: AttachmentError): HttpError {
  return error.reason === "bad_request"
    ? new HttpError(400, "bad_request", error.message)
    : new HttpError(409, error.reason, error.message)
}

const uploadCodes: Record<UploadError["status"], ApiErrorCode> = {
  400: "bad_request",
  413: "payload_too_large",
  422: "unprocessable_entity",
  507: "insufficient_storage",
}

export function attachmentRoutes(deps: {
  db: Db
  store: AttachmentStore
}): Route[] {
  const { db, store } = deps
  return [
    {
      method: "POST",
      path: "/api/attachments",
      acceptsBytes: true,
      async handler({ request, url }) {
        const name = url.searchParams.get("name") ?? ""
        if (name === "") {
          throw new HttpError(
            400,
            "bad_request",
            "The upload needs a name: ?name=<file name>.",
          )
        }
        if ([...name].length > attachmentLimits.nameLength) {
          throw new HttpError(
            400,
            "bad_request",
            `The name is longer than ${attachmentLimits.nameLength} characters.`,
          )
        }
        // The runner refuses a name with a path separator, so a file of
        // the hub could not go to the runner with its name.
        if (nameHasSeparator(name)) {
          throw new HttpError(400, "bad_request", "The name holds a / or a \\.")
        }
        // The UI shows the name as text, and a line break in it would
        // look like a second line. The runner takes the same names.
        if (nameBreaksLine(name)) {
          throw new HttpError(
            400,
            "bad_request",
            "The name holds a control character, line separator or bidi control.",
          )
        }
        const header = request.headers.get("content-length")
        if (header === null) {
          throw new HttpError(
            411,
            "length_required",
            "The upload needs a Content-Length.",
          )
        }
        const length = /^\d+$/.test(header) ? Number(header) : Number.NaN
        if (!Number.isSafeInteger(length)) {
          throw new HttpError(
            400,
            "bad_request",
            "The Content-Length is not a number.",
          )
        }
        if (length === 0 || request.body === null) {
          throw new HttpError(400, "bad_request", "The file is empty.")
        }
        try {
          const record = await store.upload({
            name,
            length,
            body: request.body,
          })
          const body: UploadAttachmentResponse = {
            attachment: toApiAttachment(record),
          }
          return json(body, { status: 201 })
        } catch (error) {
          if (error instanceof UploadError) {
            throw new HttpError(
              error.status,
              uploadCodes[error.status],
              error.message,
            )
          }
          throw error
        }
      },
    },
    {
      method: "GET",
      path: "/api/attachments/:id",
      async handler({ params }) {
        const id = params.id ?? ""
        const record = uuidPattern.test(id) ? await getAttachment(db, id) : null
        const file = store.file(id)
        if (
          record === null ||
          record.removedAt !== null ||
          !(await file.exists())
        ) {
          throw new HttpError(
            404,
            "not_found",
            `No attachment with id "${id}".`,
          )
        }
        const headers: Record<string, string> =
          record.kind === "image" && record.mediaType !== null
            ? {
                ...readHeaders,
                "Content-Type": record.mediaType,
                "Content-Disposition": disposition("inline", record.name),
              }
            : {
                ...readHeaders,
                "Content-Type": "application/octet-stream",
                "Content-Disposition": disposition("attachment", record.name),
              }
        return new Response(file, { headers })
      },
    },
  ]
}
