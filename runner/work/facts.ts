// One read of a folder: what its threads left there, and where each piece of
// it is now.
//
// Which work is of which thread. Git knows only the repository, so the rule
// is the time of the turns. What git shows as new since the turn began is of
// the thread, wherever it is: in the folder, in another work tree, in the
// stash or in a submodule. Two things narrow it:
// - A commit that went through the folder of another thread that worked at
//   the same time is of that thread.
// - When another thread worked at the same time and nobody can tell, both
//   get the work, with the mark `shared`.
// The own worktree of a thread has one thread, so all in it is of the thread.
//
// Later work follows: a commit, a stash entry or a change that takes in what
// the thread left is of the thread, also when the owner made it by hand.
import { realpath } from "node:fs/promises"

import {
  changedSince,
  dirtyIn,
  isTree,
  leftBehind,
  looseSince,
  madeIn,
  pathsOf,
  placesOf,
  reachedOnlyBy,
  remoteRefs,
  repoOf,
  stashOf,
  submodulesOf,
  touchedTrees,
  writtenAt,
  type CommitPlace,
  type Repo,
  type SeenCommit,
  type Tree,
} from "./git"

import type { WorkFacts } from "../store/thread-work"
import type { MergedWork } from "../watch/watch"

/** The most commits and files that the runner keeps for a thread. */
const COMMITS_KEPT = 300
const PATHS_KEPT = 2_000

/** The work trees that a read looks at together. */
const TREES_AT_ONCE = 8

/** No work, and no read yet. */
export const NEW: WorkFacts = {
  since: null,
  readAt: 0,
  git: true,
  plan: false,
  commits: [],
  paths: [],
  stashes: [],
  sides: [],
}

/** A thread to read. */
export type Asked = {
  id: string
  facts: WorkFacts
  /** The folder is the own worktree of the thread. */
  worktree: boolean
  /** The start of the turns that this read covers, or null for none. */
  from: number | null
  /** When the last read of the thread began, in ms. */
  later: number
  /** The folders in which other threads worked since `from`. */
  busy: string[]
}

export type Around = {
  /**
   * The commits that the threads of other folders have as their own. The
   * answer costs a look at each thread.
   */
  taken: () => ReadonlySet<string>
  merged: MergedWork
}

type Commit = WorkFacts["commits"][number]
type Seen = SeenCommit & {
  /** Whose reflog has it: the folder, another work tree, or neither. */
  by: "folder" | "side" | "other"
}

/** Git writes the time of a commit in full seconds. */
const second = (at: number) => Math.floor(at / 1000) * 1000

/** Git names a folder by its real path. */
const real = (path: string) => realpath(path).catch(() => path)

const latin1 = (text: string) => Buffer.from(text).toString("latin1")

/**
 * The facts of each thread of a folder. It throws when git gives no answer,
 * so a caller never takes a failure for "nothing left".
 */
export async function readFacts(
  folder: string,
  asked: readonly Asked[],
  around: Around,
): Promise<Map<string, WorkFacts>> {
  const first = await repoOf(folder)
  if (first === null) {
    return new Map(
      asked.map(({ id, facts }) => [
        id,
        { ...NEW, git: false, plan: facts.plan },
      ]),
    )
  }
  let threads = await Promise.all(
    asked.map(async (one) => ({
      ...one,
      busy: await Promise.all(one.busy.map(real)),
    })),
  )
  const read = new Set<string>()
  // A submodule is a repository of its own: the outer one shows only which
  // commit it is at.
  const queue: Repo[] = [first]
  for (const repo of queue) {
    for (const path of await submodulesOf(repo.top)) {
      const sub = await repoOf(path)
      if (sub !== null) queue.push(sub)
    }
    const key = repo === first ? undefined : repo.top
    if (key !== undefined) read.add(key)
    threads = await readRepo(repo, key, threads, around)
  }
  return new Map(
    threads.map(({ id, facts }) => [
      id,
      {
        ...facts,
        since: null,
        git: true,
        commits: capped(facts.commits),
        // The files of a submodule that is not there now went with it.
        paths: facts.paths
          .filter((one) => one.repo === undefined || read.has(one.repo))
          .slice(0, PATHS_KEPT),
      },
    ]),
  )
}

/** The newest commits, but one that can get lost stays before a safe one. */
function capped(commits: Commit[]): Commit[] {
  let over = commits.length - COMMITS_KEPT
  if (over <= 0) return commits
  return commits
    .filter((one) => one.place !== "merged" || over-- <= 0)
    .slice(-COMMITS_KEPT)
}

/** Reads one repository, and gives the threads with their new facts. */
async function readRepo(
  repo: Repo,
  /** The mark of a submodule in the facts. */
  key: string | undefined,
  asked: readonly Asked[],
  around: Around,
): Promise<Asked[]> {
  const { top } = repo
  const mark = key === undefined ? {} : { repo: key }
  const mine = (one: { repo?: string | undefined }) => one.repo === key
  const trees = [repo.own, ...repo.others].map(({ path }) => path)
  /** The work tree that holds a folder: the innermost one. */
  const treeOf = (at: string) =>
    trees
      .filter((tree) => at === tree || at.startsWith(`${tree}/`))
      .toSorted((a, b) => b.length - a.length)[0]
  /** What the name of a file in a work tree starts with. */
  const prefix = (tree: string) => (tree === top ? "" : `${latin1(tree)}/`)

  const starts = asked.flatMap(({ from }) => from ?? [])
  const turns = starts.length === 0 ? null : Math.min(...starts)
  // Where the commits of the last read are now.
  const known = asked.flatMap(({ facts }) =>
    facts.commits.flatMap((one) =>
      mine(one) && one.place !== "merged" ? one.sha : [],
    ),
  )
  const pushes = new Map(
    asked.flatMap(({ facts }) =>
      facts.commits.flatMap(({ push, ...one }) =>
        mine(one) && push !== undefined
          ? [[`${push.ref} ${push.sha}`, push] as const]
          : [],
      ),
    ),
  )
  const find = (shas: Iterable<string>) =>
    placesOf(repo, [...new Set(shas)], around.merged, [...pushes.values()])
  const places = await find(known)
  const still =
    turns === null &&
    asked.every(
      ({ facts }) => ![...facts.paths, ...facts.stashes].some(mine),
    ) &&
    [...places.values()].every(({ place }) => place !== "gone")
  // No turn, no file to look for, and each commit is there: only the places
  // can be new. Most looks of the sweep end here.
  if (still) {
    return asked.map((one) => ({
      ...one,
      facts: {
        ...one.facts,
        commits: one.facts.commits.map((commit) => {
          const now = mine(commit) ? places.get(commit.sha) : undefined
          return now === undefined ? commit : placed(commit, now)
        }),
      },
    }))
  }

  // A thread that no read saw has no work that something can follow.
  const oldest = Math.min(
    Date.now(),
    ...asked.flatMap(({ from, later }) => from ?? (later > 0 ? later : [])),
  )
  const [loose, made, stash, refs] = await Promise.all([
    looseSince(repo, second(oldest)),
    madeIn(repo.own),
    stashOf(repo),
    remoteRefs(top),
  ])

  /**
   * The other work trees in which another thread worked at the same time: a
   * read of that thread has what is there. The tree of an idle one is not
   * among them, so what this thread left there is of this thread.
   */
  const theirs = new Map(
    asked.map(({ id, busy }) => [
      id,
      new Set(busy.flatMap((at) => treeOf(at) ?? []).filter((t) => t !== top)),
    ]),
  )
  const isTheirs = (id: string, tree: string) =>
    theirs.get(id)?.has(tree) === true
  const { sides, ours, fresh } = await sidesOf(repo, asked, turns, isTheirs)
  const seen = await seenIn(repo, { loose, made, ours, turns, oldest })
  const foreign = await foreignOf(repo, oldest, asked, treeOf)
  for (const sha of around.taken()) foreign.add(sha)

  /** The commits that a switch left on no branch, when some are gone. */
  const leftOf = async (found: ReadonlyMap<string, CommitPlace>) =>
    [...found.values()].some(({ place }) => place === "gone")
      ? await leftBehind(repo, [repo.own, ...ours])
      : new Set<string>()
  const wasLeft = await leftOf(places)

  // What a reset, a rewrite or a `stash pop` took out frees its files: they
  // can be changes again.
  const inStash = new Set(stash.map(({ sha }) => sha))
  const kept = await Promise.all(
    asked.map(async ({ facts }) => {
      const free: string[] = []
      const commits = facts.commits.flatMap((one) => {
        const now = mine(one) ? places.get(one.sha) : undefined
        if (now === undefined) return [one]
        if (now.place !== "gone") return [placed(one, now)]
        // A push that rewrote the branch took the commit out on purpose. A
        // branch that is not there any more had it, and now nothing has.
        const lost =
          one.place === "lost" ||
          wasLeft.has(one.sha) ||
          (one.ref === undefined ? one.place === "remote" : !refs.has(one.ref))
        if (lost) return [{ ...one, place: "lost" as const }]
        free.push(one.sha)
        return []
      })
      const stashes = facts.stashes.filter((one) => {
        const there = !mine(one) || inStash.has(one.sha)
        if (!there) free.push(one.sha)
        return there
      })
      const freed = new Set(
        (await Promise.all(free.map((sha) => pathsOf(top, sha)))).flat(),
      )
      return { commits, stashes, freed }
    }),
  )

  // The files. A thread with all of its work in commits has none to look for.
  const dirty: { tree: string; paths: string[] }[] = []
  const looks =
    turns !== null ||
    asked.some(({ facts }) => facts.paths.some(mine)) ||
    kept.some(({ freed }) => freed.size > 0)
      ? [top, ...sides.map(({ path }) => path)]
      : []
  for (let at = 0; at < looks.length; at += TREES_AT_ONCE) {
    const some = looks.slice(at, at + TREES_AT_ONCE)
    dirty.push(
      ...(await Promise.all(
        some.map(async (tree) => ({ tree, paths: await dirtyIn(tree) })),
      )),
    )
  }

  const next = await Promise.all(
    asked.map(async (one, at) => {
      const { commits = [], stashes = [], freed = new Set() } = kept[at] ?? {}
      const inFolder = one.busy.some((folder) => treeOf(folder) === top)
      const inRepo = one.busy.some((folder) => treeOf(folder) !== undefined)
      const old = one.facts.paths.filter(mine)
      const left = new Set([
        ...freed,
        ...old.flatMap(({ path }) => path.slice(prefixOf(path, looks).length)),
      ])
      /** Whether it took in a file that the thread left. */
      const follows = async (sha: string) =>
        left.size > 0 && (await pathsOf(top, sha)).some((p) => left.has(p))
      const inTurn = (when: number) =>
        one.from !== null && when >= second(one.from)
      const after = (when: number) => when >= second(one.later)

      const had = new Set(one.facts.commits.map(({ sha }) => sha))
      const authors = new Set(
        one.facts.commits.filter(mine).map(({ author }) => author),
      )
      const found: Commit[] = []
      for (const { sha, at: when, author, by } of seen.values()) {
        const here = by === "folder"
        if (had.has(sha) || (!here && foreign.has(sha))) continue
        const alone = one.worktree && here
        const ofTurn = alone || inTurn(when)
        const ofLater =
          !ofTurn &&
          after(when) &&
          (authors.has(author) || (by !== "other" && (await follows(sha))))
        if (!ofTurn && !ofLater) continue
        const shared = ofTurn && !alone && (here ? inFolder : inRepo)
        found.push({ sha, author, place: "local", ...mark, shared })
      }

      const has = new Set(stashes.map(({ sha }) => sha))
      const stashed = [...stashes]
      for (const { sha, at: when } of stash) {
        if (has.has(sha)) continue
        const ofTurn = inTurn(when)
        if (ofTurn || (after(when) && (await follows(sha)))) {
          stashed.push({ sha, ...mark, shared: ofTurn && inRepo })
        }
      }

      const wasShared = new Map(old.map(({ path, shared }) => [path, shared]))
      const paths = one.facts.paths.filter((path) => !mine(path))
      const used = new Set<string>()
      for (const { tree, paths: all } of dirty) {
        const alone = one.worktree && tree === top
        const changed = new Set(
          one.from === null || alone || isTheirs(one.id, tree)
            ? []
            : await changedSince(tree, all, one.from),
        )
        for (const path of all) {
          const name = prefix(tree) + path
          const before = wasShared.get(name)
          const ofTurn = one.from !== null && (alone || changed.has(path))
          if (before === undefined && !ofTurn && !freed.has(path)) continue
          const shared =
            before ?? (ofTurn && !alone && (tree === top ? inFolder : inRepo))
          paths.push({ path: name, ...mark, shared })
          used.add(tree)
        }
      }
      for (const path of one.facts.sides) used.add(path)
      if (one.from !== null) for (const path of fresh) used.add(path)
      used.delete(top)
      return {
        one,
        commits,
        found,
        facts: {
          ...one.facts,
          stashes: stashed,
          paths,
          sides:
            key === undefined
              ? trees.filter(
                  (tree) => used.has(tree) && !isTheirs(one.id, tree),
                )
              : one.facts.sides,
        },
      }
    }),
  )

  const wanted = next.flatMap((o) => o.found.map(({ sha }) => sha))
  const newPlaces = await find(wanted)
  const isLeft = await leftOf(newPlaces)
  return next.map(({ one, commits, found, facts }) => {
    const all = [
      ...commits,
      ...found.flatMap((commit) => {
        const now = newPlaces.get(commit.sha)
        return now === undefined ||
          (now.place === "gone" && !isLeft.has(commit.sha))
          ? []
          : [placed(commit, now)]
      }),
    ]
    // A lost commit that is there again in another form is not lost.
    const there = new Set(
      all.flatMap(({ place, author }) => (place === "lost" ? [] : author)),
    )
    return {
      ...one,
      facts: {
        ...facts,
        commits: all.filter(
          ({ place, author }) => place !== "lost" || !there.has(author),
        ),
      },
    }
  })
}

/**
 * The other work trees that can hold work of these threads: those that git
 * wrote to during the turns, and those with work of an earlier turn.
 */
async function sidesOf(
  repo: Repo,
  asked: readonly Asked[],
  turns: number | null,
  isTheirs: (id: string, tree: string) => boolean,
) {
  const { touched, made: fresh } =
    turns === null
      ? { touched: new Set<string>(), made: new Set<string>() }
      : await touchedTrees(repo, turns)
  const sides: Tree[] = []
  for (const tree of repo.others) {
    if (!(await isTree(tree.path))) continue
    const start = `${latin1(tree.path)}/`
    const wanted = asked.some(
      ({ id, facts, from }) =>
        (from !== null &&
          !isTheirs(id, tree.path) &&
          (touched.has(tree.path) || facts.sides.includes(tree.path))) ||
        facts.paths.some(({ path }) => path.startsWith(start)),
    )
    if (wanted) sides.push(tree)
  }
  // The pushed commits of a tree that the threads did not make are of someone
  // else. What is loose there counts: nobody can tell whose it is.
  const ours = sides.filter(
    ({ path }) =>
      fresh.has(path) || asked.some(({ facts }) => facts.sides.includes(path)),
  )
  return { sides, ours, fresh }
}

/** Each commit that can be new, by its name. */
async function seenIn(
  repo: Repo,
  {
    loose,
    made,
    ours,
    turns,
    oldest,
  }: {
    loose: readonly SeenCommit[]
    made: readonly SeenCommit[]
    ours: readonly Tree[]
    turns: number | null
    oldest: number
  },
): Promise<Map<string, Seen>> {
  const seen = new Map<string, Seen>()
  for (const one of loose) seen.set(one.sha, { ...one, by: "other" })
  for (const one of (await Promise.all(ours.map(madeIn))).flat()) {
    seen.set(one.sha, { ...one, by: "side" })
  }
  for (const one of made) {
    const at = Math.max(one.at, seen.get(one.sha)?.at ?? 0)
    seen.set(one.sha, { ...one, at, by: "folder" })
  }
  // A commit can carry an old date, and its reflog line too. The disk knows
  // when git wrote it, so the newest lines ask the disk until one is old.
  for (const { sha } of turns === null ? [] : made.toReversed()) {
    const one = seen.get(sha)
    if (one === undefined || one.at >= second(oldest)) continue
    const at = await writtenAt(repo, sha)
    if (at < oldest) break
    seen.set(sha, { ...one, at })
  }
  return seen
}

/** It keeps the last remote ref that had it, also when that one is gone. */
function placed(
  { push: _, ...one }: Commit,
  { place, ref = one.ref, push }: CommitPlace,
): Commit {
  return {
    ...one,
    place: place === "gone" ? "lost" : place,
    ...(ref === undefined ? {} : { ref }),
    ...(push === undefined ? {} : { push }),
  }
}

/** The full path of the other work tree that a kept path starts with. */
function prefixOf(path: string, trees: readonly string[]): string {
  if (!path.startsWith("/")) return ""
  return (
    trees
      .map((tree) => `${latin1(tree)}/`)
      .filter((start) => path.startsWith(start))
      .toSorted((a, b) => b.length - a.length)[0] ?? ""
  )
}

/**
 * The commits that went through the folder of another thread during the
 * turns: its `HEAD` or its reflog has them, and the `HEAD` of `repo` has not.
 */
async function foreignOf(
  repo: Repo,
  oldest: number,
  asked: readonly Asked[],
  treeOf: (folder: string) => string | undefined,
): Promise<Set<string>> {
  const busy = new Set(
    asked.flatMap((one) => one.busy.map((folder) => treeOf(folder))),
  )
  const trees = repo.others.filter(({ path }) => busy.has(path))
  const made = (await Promise.all(trees.map(madeIn))).flat()
  const tips = [
    ...trees.flatMap(({ head }) => head ?? []),
    ...made.flatMap(({ sha, at }) => (at >= second(oldest) ? sha : [])),
  ]
  return reachedOnlyBy(repo, tips, second(oldest))
}
