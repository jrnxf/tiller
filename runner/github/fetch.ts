// The fetch of a branch of `origin` into a checkout, for the base of a new
// worktree (runner spec 5.12). An agent can write the config of the checkout
// and the global config, and each can name a program that a fetch runs. So the
// fetch runs in a fresh bare repository with `networkEnv`, and writes its
// objects straight into the store of the checkout. The checkout itself then
// only gets a ref.
import { copyFile } from "node:fs/promises"
import { join } from "node:path"

import { findOwnerTool, MissingTool } from "../system/tools"
import { GithubError, repositoryOfRemote } from "./client"
import { git, GitError, noLogin, OTHER_ACCOUNT } from "./git"
import { githubUrl, networkEnv } from "./network-env"
import { inScratch } from "./scratch"

/** The most branch tips that the fetch tells the remote it has. */
const MOST_TIPS = 200

/**
 * What a fetch gave:
 * - `fetched`: `refs/remotes/origin/<branch>` is the branch of origin now.
 * - `no_origin`: the checkout has no `origin`.
 * - `no_branch`: origin answered, and has no such branch.
 * - `failed`: origin did not answer, or the fetch broke. `reason` is a
 *   sentence of the runner, never the output of git.
 */
export type Fetched =
  | { kind: "fetched"; commit: string }
  | { kind: "no_origin" }
  | { kind: "no_branch" }
  | { kind: "failed"; reason: string }

/**
 * Fetches `branch` of `origin` into `refs/remotes/origin/<branch>` of the
 * main checkout `main`, whose git folder is `<main>/.git`. `data` is the data
 * folder of the runner.
 */
export async function fetchOrigin(
  data: string,
  main: string,
  branch: string,
  limitMs: number,
): Promise<Fetched> {
  try {
    const url = await fetchUrl(main)
    if (url === null) return { kind: "no_origin" }
    return await inScratch(data, (dir) =>
      fetchThrough(dir, { main, url, branch, limitMs }),
    )
  } catch (error) {
    if (error instanceof GitError || error instanceof MissingTool) {
      return { kind: "failed", reason: error.message }
    }
    throw error
  }
}

/**
 * The raw URL that `git fetch origin` uses, or null with no `origin`. A
 * remote can hold more than one: a fetch takes the first, and an empty one
 * drops those before it.
 */
async function fetchUrl(main: string): Promise<string | null> {
  const list = ["config", "--null", "--get-all", "remote.origin.url"]
  const done = await git(main, list)
  if (done.code !== 0) return null
  // Only the end of a long list comes back, so its first URL is not there.
  if (done.cut)
    throw new GitError("The origin of the repository has too many URLs.")
  const urls = done.out.split("\0").slice(0, -1)
  return urls[urls.lastIndexOf("") + 1]?.trim() || null
}

/** The reason of a fetch that failed, from what git said. */
function fetchReason(
  said: string,
  branch: string,
  remote: "github" | "public" | "other",
): string {
  if (remote === "other") {
    return `git could not fetch the branch ${branch} from origin. The runner reads a remote outside github.com with no https login and no \`~/.ssh/config\`.`
  }
  if (noLogin(said)) {
    return new GithubError(remote === "public" ? "missing" : "signed_out")
      .message
  }
  return `git could not fetch the branch ${branch} from origin. Check that the machine that runs the agents can reach the remote, and that its \`gh\` login can see the repository. ${OTHER_ACCOUNT}`
}

/** The stdout of a local git call, or a `GitError` when it fails. */
async function local(...call: Parameters<typeof git>): Promise<string> {
  const done = await git(...call)
  if (done.code !== 0) {
    throw new GitError(
      "git could not prepare the fetch, or write its result in the repository.",
    )
  }
  return done.out.trim()
}

async function fetchThrough(
  dir: string,
  from: { main: string; url: string; branch: string; limitMs: number },
): Promise<Fetched> {
  const { main, branch, limitMs } = from
  const repository = repositoryOfRemote(from.url)
  const url = repository === null ? from.url : githubUrl(repository)
  // A public repository needs no login, so no `gh` is no failure yet.
  const remote =
    repository === null
      ? "other"
      : findOwnerTool("gh") === null
        ? "public"
        : "github"
  const bare = { env: networkEnv(dir, remote) }

  const format = await local(main, ["rev-parse", "--show-object-format"])
  await local(
    dir,
    ["init", "--bare", "--template=", `--object-format=${format}`],
    bare,
  )
  // The history of a shallow clone ends at the commits of this file.
  await copyFile(join(main, ".git", "shallow"), join(dir, "shallow")).catch(
    () => undefined,
  )

  const inStore = {
    env: { ...bare.env, GIT_OBJECT_DIRECTORY: join(main, ".git", "objects") },
  }
  // The newest tips of the checkout, as refs of the bare repository: with
  // none, the remote sends the whole history again.
  const tips = await local(main, [
    "for-each-ref",
    "--sort=-committerdate",
    `--count=${MOST_TIPS}`,
    "--format=%(objectname)",
    "refs/heads",
    "refs/remotes/origin",
  ])
  const commits = new Set(tips.split("\n").filter((line) => line !== ""))
  await local(dir, ["update-ref", "--stdin"], {
    ...inStore,
    input: [...commits]
      .map((commit) => `create refs/runner/${commit} ${commit}\n`)
      .join(""),
  })

  // From `main`, as a remote can be a relative path. `--`: the agent can
  // write a URL that starts with `-`.
  const fetched = await git(
    main,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--",
      url,
      `refs/heads/${branch}`,
    ],
    { ...inStore, limitMs },
  )
  if (fetched.code !== 0) {
    // The words of git itself, in the C locale: a line of the remote starts
    // with `remote: `.
    return /^fatal: couldn't find remote ref /m.test(fetched.err)
      ? { kind: "no_branch" }
      : { kind: "failed", reason: fetchReason(fetched.err, branch, remote) }
  }
  const commit = await local(
    dir,
    ["rev-parse", "--verify", "FETCH_HEAD"],
    inStore,
  )
  // The changes view counts the commits of a thread from this ref. The limit
  // of `hooksOff` holds here: the config of the checkout can gain a hook
  // between the list call and this write.
  await local(main, ["update-ref", `refs/remotes/origin/${branch}`, commit])
  return { kind: "fetched", commit }
}
