// The repository list of a runner and its trust marks, from the app (thread
// screens issue 12, runner spec 5.11): `GET` and `POST /v1/repositories`, and
// `PATCH` and `DELETE /v1/repositories/:id`.
// An older runner answers 404. Pure over a request function, so `bun test`
// covers it.
import {
  repositoryListSchema,
  repositorySchema,
  type Repository,
} from "../protocol"

/** Sends one request to the source, with the protocol headers. */
export type RepositoryRequest = (
  path: string,
  init?: RequestInit,
) => Promise<Response>

/** A non-2xx answer of the runner: its status and `{ code, message }`. */
export class RepositoryRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "RepositoryRefusal"
  }
}

async function refusalOf(response: Response): Promise<RepositoryRefusal> {
  const body: unknown = await response.json().catch(() => null)
  if (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    "message" in body &&
    typeof body.code === "string" &&
    typeof body.message === "string"
  ) {
    return new RepositoryRefusal(response.status, body.code, body.message)
  }
  return new RepositoryRefusal(
    response.status,
    "unknown",
    `The source answered ${response.status}.`,
  )
}

/**
 * The list of the runner. Null for a source with no list: a runner from
 * before the trust mark (404). Another failure throws a
 * `RepositoryRefusal`.
 */
export async function readRepositories(
  request: RepositoryRequest,
): Promise<Repository[] | null> {
  const response = await request("/v1/repositories")
  if (response.status === 404) return null
  if (!response.ok) throw await refusalOf(response)
  return repositoryListSchema.parse(await response.json()).repositories
}

/**
 * Adds a folder to the list, and sets its mark with `trust`. A non-2xx
 * answer throws a `RepositoryRefusal`.
 */
export async function addRepository(
  request: RepositoryRequest,
  folder: string,
  trust: boolean,
): Promise<Repository> {
  const response = await request("/v1/repositories", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ folder, trust }),
  })
  if (!response.ok) throw await refusalOf(response)
  return repositorySchema.parse(await response.json())
}

/**
 * Takes a row off the list, with its mark (`DELETE /v1/repositories/:id`).
 * A row that is gone already (404) is no failure. Another non-2xx answer
 * throws a `RepositoryRefusal`.
 */
export async function removeRepository(
  request: RepositoryRequest,
  id: string,
): Promise<void> {
  const response = await request(`/v1/repositories/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
  if (!response.ok && response.status !== 404) throw await refusalOf(response)
}

/**
 * Approves the setup script of a row by its hash (`PATCH
 * /v1/repositories/:id`, runner issue 30). The runner refuses a hash that is
 * not the hash of the file now with 409 `setup_changed`. A non-2xx answer
 * throws a `RepositoryRefusal`.
 */
export async function approveSetup(
  request: RepositoryRequest,
  id: string,
  hash: string,
): Promise<Repository> {
  const response = await request(`/v1/repositories/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ setup: hash }),
  })
  if (!response.ok) throw await refusalOf(response)
  return repositorySchema.parse(await response.json())
}
