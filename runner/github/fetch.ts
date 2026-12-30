// The fetch of a branch of `origin` into a checkout, for the base of a new
// worktree (runner spec 5.12). An agent can write the config of the checkout
// and the global config, and each can name a program that a fetch runs. So the
// fetch runs in a fresh bare repository with `networkEnv`, and writes its
// objects straight into the store of the checkout. The checkout itself then
// only gets a ref.
import { copyFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { MissingTool } from "../system/tools"
import { repositoryOfRemote } from "./client"
import { git, GitError } from "./git"
import { githubUrl, networkEnv } from "./network-env"

/** The most branch tips that the fetch tells the remote it has. */
const MOST_TIPS = 200

/**
 * Fetches `branch` of `origin` into `refs/remotes/origin/<branch>` of the
 * main checkout `main`, whose git folder is `<main>/.git`. False with no
 * `origin`, when the fetch fails, or when origin has no such branch.
 */
export async function fetchOrigin(
  main: string,
  branch: string,
  limitMs: number,
): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), "fetch-"))
  try {
    return await fetchThrough(dir, main, branch, limitMs)
  } catch (error) {
    if (error instanceof GitError || error instanceof MissingTool) return false
    throw error
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function fetchThrough(
  dir: string,
  main: string,
  branch: string,
  limitMs: number,
): Promise<boolean> {
  const origin = await git(main, ["config", "--get", "remote.origin.url"])
  const raw = origin.out.trim()
  if (origin.code !== 0 || raw === "") return false
  const repository = repositoryOfRemote(raw)
  const url = repository === null ? raw : githubUrl(repository)
  const bare = {
    env: networkEnv(dir, repository === null ? "other" : "github"),
  }

  const format = await git(main, ["rev-parse", "--show-object-format"])
  if (format.code !== 0) return false
  const init = await git(
    dir,
    ["init", "--bare", "--template=", `--object-format=${format.out.trim()}`],
    bare,
  )
  if (init.code !== 0) return false
  // The history of a shallow clone ends at the commits of this file.
  await copyFile(join(main, ".git", "shallow"), join(dir, "shallow")).catch(
    () => undefined,
  )

  const inStore = {
    env: { ...bare.env, GIT_OBJECT_DIRECTORY: join(main, ".git", "objects") },
  }
  // The newest tips of the checkout, as refs of the bare repository: with
  // none, the remote sends the whole history again.
  const tips = await git(main, [
    "for-each-ref",
    "--sort=-committerdate",
    `--count=${MOST_TIPS}`,
    "--format=%(objectname)",
    "refs/heads",
    "refs/remotes/origin",
  ])
  if (tips.code !== 0) return false
  const commits = new Set(tips.out.split("\n").filter((line) => line !== ""))
  const pinned = await git(dir, ["update-ref", "--stdin"], {
    ...inStore,
    input: [...commits]
      .map((commit) => `create refs/runner/${commit} ${commit}\n`)
      .join(""),
  })
  if (pinned.code !== 0) return false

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
  if (fetched.code !== 0) return false
  const head = await git(dir, ["rev-parse", "--verify", "FETCH_HEAD"], inStore)
  if (head.code !== 0) return false
  const moved = await git(main, [
    "update-ref",
    `refs/remotes/origin/${branch}`,
    head.out.trim(),
  ])
  return moved.code === 0
}
