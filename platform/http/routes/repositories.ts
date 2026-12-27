// The repositories of the start form and their network levels (M4 6.15),
// and the run profile of a repository (run profile spec 3.2). The picker
// lists the repositories that the GitHub App reaches. Only the owner sets a
// level and approves a profile, here. No tool and no run reaches these
// routes.

import { z } from "zod"

import {
  getRepositoryNetworks,
  setRepositoryNetwork,
} from "../../db/repository-networks"
import { createWorkflowScanner } from "../../github/workflows"
import { ProfileApprovalError, type ProfileHeads } from "../../profile/heads"
import { remember } from "../../remember"
import { networkLevels, type NetworkLevel } from "../../sandbox/network"
import { parseBody, readBody, repositoryParam } from "../request"
import { HttpError, json, type Route } from "../router"

import type { Db } from "../../db/pool"
import type { GitHubClient, GitHubRepository } from "../../github/app"
import type {
  ApiRepository,
  RepositoriesResponse,
  RepositoryProfileResponse,
  RepositoryWorkflowsResponse,
} from "../api-types"

// No data supports 1m: it trades a new repository that shows late against
// one GitHub call for each open of the form. A failure is not kept, so
// "Try again" in the form asks GitHub again.
const LIST_MS = 60_000

const networkBody = z.strictObject({
  level: z.enum(networkLevels as [NetworkLevel, ...NetworkLevel[]]),
})

const approveBody = z.strictObject({
  hash: z.string().regex(/^[0-9a-f]{64}$/, "Not a profile hash"),
})

export function repositoryRoutes(deps: {
  db: Db
  /** With none, the GitHub App is not set up, and the list gets 503. */
  github?: Pick<GitHubClient, "repositories" | "request">
  /** The run profiles. With none, the service has no mirror: 503. */
  profiles?: ProfileHeads
}): Route[] {
  const { github, profiles } = deps

  function profilesOrFail(): ProfileHeads {
    if (profiles === undefined) {
      throw new HttpError(
        503,
        "unavailable",
        "The service has no mirror of the repositories, so it cannot read a run profile.",
      )
    }
    return profiles
  }
  const scan = github === undefined ? undefined : createWorkflowScanner(github)
  const list = remember(
    async () => {
      if (github === undefined) throw notSetUp()
      return github.repositories()
    },
    LIST_MS,
    { failMs: 0 },
  )

  return [
    {
      method: "GET",
      path: "/api/repositories",
      async handler() {
        let found: GitHubRepository[]
        try {
          found = await list("")
        } catch (error) {
          if (error instanceof HttpError) throw error
          throw new HttpError(
            503,
            "unavailable",
            "GitHub did not give the repository list. Try again soon.",
          )
        }
        const levels = await getRepositoryNetworks(
          deps.db,
          found.map((repository) => repository.fullName),
        )
        const repositories = found.map((repository): ApiRepository => ({
          name: repository.fullName,
          private: repository.private,
          description: repository.description,
          pushedAt: repository.pushedAt,
          network: levels.get(repository.fullName) ?? "limited",
        }))
        const body: RepositoriesResponse = { repositories }
        return json(body)
      },
    },
    {
      // The workflow warning of the start form (S12). The form shows no
      // warning on a failure, and says that the check failed.
      method: "GET",
      path: "/api/repositories/:owner/:name/workflows",
      async handler({ params }) {
        const repository = repositoryParam(params)
        if (scan === undefined) throw notSetUp()
        try {
          const { commit, files } = await scan(repository)
          const body: RepositoryWorkflowsResponse = {
            repository,
            commit,
            secretWorkflows: files,
          }
          return json(body)
        } catch (error) {
          // The form gives no cause, so the log of the host keeps it.
          console.warn(`The workflow scan of ${repository} failed:`, error)
          throw new HttpError(
            503,
            "unavailable",
            "GitHub did not give the workflows of the repository. Try again soon.",
          )
        }
      },
    },
    {
      method: "PUT",
      path: "/api/repositories/:owner/:name/network",
      async handler({ params, request }) {
        const repository = repositoryParam(params)
        const { level } = parseBody(networkBody, await readBody(request))
        await setRepositoryNetwork(deps.db, repository, level)
        return json({ repository, network: level })
      },
    },
    {
      method: "GET",
      path: "/api/repositories/:owner/:name/profile",
      async handler({ params, request }) {
        const repository = repositoryParam(params)
        const heads = profilesOrFail()
        const body: RepositoryProfileResponse = await heads
          .view(repository, request.signal)
          .catch((error: unknown) => readFailed(repository, error))
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/repositories/:owner/:name/profile/approve",
      async handler({ params, request }) {
        const repository = repositoryParam(params)
        const heads = profilesOrFail()
        const { hash } = parseBody(approveBody, await readBody(request))
        const body: RepositoryProfileResponse = await heads
          .approve(repository, hash, request.signal)
          .catch((error: unknown) => {
            if (error instanceof ProfileApprovalError) {
              throw new HttpError(
                409,
                error.code === "changed"
                  ? "profile_changed"
                  : "profile_refused",
                error.message,
              )
            }
            return readFailed(repository, error)
          })
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/repositories/:owner/:name/profile/remove",
      async handler({ params, request }) {
        const repository = repositoryParam(params)
        const heads = profilesOrFail()
        // The approved hash that the page showed, in the body of approve.
        const { hash } = parseBody(approveBody, await readBody(request))
        const body: RepositoryProfileResponse = await heads
          .remove(repository, hash, request.signal)
          .catch((error: unknown) => {
            if (error instanceof ProfileApprovalError) {
              throw new HttpError(
                409,
                error.code === "changed"
                  ? "profile_changed"
                  : "profile_refused",
                error.message,
              )
            }
            return readFailed(repository, error)
          })
        return json(body)
      },
    },
  ]
}

// A failed read of the default branch: GitHub, the token or git. The page
// shows the message, and the log of the host keeps the cause.
function readFailed(repository: string, error: unknown): never {
  if (error instanceof HttpError) throw error
  console.warn(`The run profile read of ${repository} failed:`, error)
  throw new HttpError(
    503,
    "unavailable",
    `The service could not read the default branch of ${repository}. Try again soon.`,
  )
}

function notSetUp(): HttpError {
  return new HttpError(
    503,
    "unavailable",
    "The GitHub App is not set up, so the service cannot list repositories.",
  )
}
