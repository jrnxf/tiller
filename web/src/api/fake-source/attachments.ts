// `POST /v1/attachments` and `GET /v1/attachments/:id` (protocol 5.9): the
// bytes of a file, kept in the memory of the page. The body is the raw bytes, with the name in `?name=`, as the host route takes
// it. The answer is `201 {attachment}`, with the reference that a draft
// holds.
import { attachmentRefSchema } from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"
import { attachmentKind } from "@/api/attachments"

const FILE_PATH = /^\/v1\/attachments\/([^/]+)$/

type Kept = { name: string; type: string; bytes: ArrayBuffer }

const files = new Map<string, Kept>()

/** Keeps a text file under a known id: the file of a cut entry of a fixture. */
export function seedFile(
  id: string,
  name: string,
  text: string,
  type = "text/plain",
) {
  const bytes = new TextEncoder().encode(text)
  files.set(id, { name, type, bytes: bytes.buffer })
}

async function upload(request: Request, url: URL): Promise<Response> {
  const name = url.searchParams.get("name")?.trim() ?? ""
  if (name === "") {
    return problem(400, "name_missing", "The file has no name.")
  }
  const bytes = await request.arrayBuffer()
  const type = request.headers.get("content-type") ?? ""
  const id = crypto.randomUUID()
  files.set(id, { name, type, bytes })
  const attachment = attachmentRefSchema.parse({
    id,
    name,
    kind: attachmentKind(type),
    bytes: bytes.byteLength,
  })
  return Response.json({ attachment }, { status: 201 })
}

export const attachmentsModule: FakeModule = {
  name: "attachments",
  handle(request, url) {
    if (url.pathname === "/v1/attachments" && request.method === "POST") {
      return upload(request, url)
    }
    const match = FILE_PATH.exec(url.pathname)
    if (match === null || request.method !== "GET") return null
    let id: string
    try {
      id = decodeURIComponent(match[1] ?? "")
    } catch {
      return problem(404, "path_unknown", "No such path.")
    }
    const kept = files.get(id)
    if (kept === undefined) {
      return problem(404, "attachment_unknown", "No such attachment.")
    }
    return new Response(kept.bytes, {
      headers: {
        "content-type":
          kept.type === "" ? "application/octet-stream" : kept.type,
      },
    })
  },
}
