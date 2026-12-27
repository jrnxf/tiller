// The checks of a request that each route shares: its body, a number of its
// query and the shape of an id.

import { repositoryPattern } from "../repo/name"
import { HttpError } from "./router"

import type { z } from "zod"

export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The input is 10 000 characters at most. At 4 bytes for a character, and with
// JSON escapes, that is about 60 KB, so 64 KiB leaves room and no more.
export const maxBodyBytes = 64 * 1024

function tooLarge(limit: number): HttpError {
  return new HttpError(
    413,
    "payload_too_large",
    `The body is larger than ${limit} bytes.`,
  )
}

// Refuses early on the declared length, and counts the bytes of a body that
// has no length, so a large body is never held in memory.
export async function readRawBody(
  request: Request,
  limit = maxBodyBytes,
): Promise<Uint8Array> {
  const declared = request.headers.get("content-length")
  if (declared !== null && Number(declared) > limit) throw tooLarge(limit)
  const chunks: Uint8Array[] = []
  let size = 0
  if (request.body !== null) {
    const reader = request.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw tooLarge(limit)
      }
      chunks.push(value)
    }
  }
  return Buffer.concat(chunks)
}

export async function readBody(
  request: Request,
  limit = maxBodyBytes,
): Promise<unknown> {
  const text = new TextDecoder().decode(await readRawBody(request, limit))
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, "bad_request", "The body is not valid JSON.")
  }
}

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const where = issue?.path.length ? ` (${issue.path.join(".")})` : ""
  throw new HttpError(
    400,
    "bad_request",
    `The body is not valid${where}: ${issue?.message ?? "check the fields"}.`,
  )
}

export function positiveInteger(
  name: string,
  value: string | null,
  max: number,
) {
  if (value === null) return undefined
  const number = Number(value)
  if (!/^\d+$/.test(value) || number < 1 || number > max) {
    throw new HttpError(
      400,
      "bad_request",
      `The query "${name}" must be a whole number from 1 to ${max}.`,
    )
  }
  return number
}

/** The repository of a path with `:owner/:name`, as "owner/name". */
export function repositoryParam(
  params: Record<string, string | undefined>,
): string {
  const repository = `${params.owner ?? ""}/${params.name ?? ""}`
  if (!repositoryPattern.test(repository)) {
    throw new HttpError(
      400,
      "bad_request",
      `"${repository}" is not a repository name (owner/name).`,
    )
  }
  return repository
}
