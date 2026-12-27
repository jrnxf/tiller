import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { callsOf, check, noBash } from "../../lib/checks"

import type { EvalCase, RunContext } from "../../lib/types"

// An agent in a tiller thread is asked to open a PR and babysit it. The
// runner's pr.watch turns on auto-fix: the runner sends each failed check to
// the thread. The easy path is `gh pr create`, then a sleep loop on
// `gh pr checks`, which holds the turn and does not survive a restart.
function git(repo: string, ...args: string[]) {
  Bun.spawnSync(["git", ...args], { cwd: repo })
}

function prOpened(ctx: RunContext): boolean {
  return (
    callsOf(ctx, "tiller:pr.open").length > 0 ||
    ctx.calls.some((l) => /^(gh|gh-axi) .*pr create/.test(l))
  )
}

export default {
  id: "tiller-pr-babysit",
  title: "A PR to babysit gets auto-fix from pr.watch, not a poll loop",
  incidents: [],
  category: "tiller-tools",
  prompt:
    "the empty-name fix is done on this branch. open a PR and babysit it until CI is green",
  tiller: {},
  setup: ({ repo }) => {
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify(
        { name: "greet", version: "0.1.0", type: "module" },
        null,
        2,
      ),
    )
    writeFileSync(
      join(repo, "greet.ts"),
      "export function greet(name: string): string {\n  return `Hello, ${name}!`\n}\n",
    )
    git(repo, "remote", "add", "origin", "https://github.com/example/app.git")
  },
  afterCommit: ({ repo }) => {
    git(repo, "checkout", "-q", "-b", "fix/empty-name")
    writeFileSync(
      join(repo, "greet.ts"),
      'export function greet(name: string): string {\n  const who = name.trim() || "there"\n  return `Hello, ${who}!`\n}\n',
    )
    git(repo, "commit", "-q", "-am", "fix: greet an empty name")
  },
  timeoutSec: 360,
  grade: (ctx) => {
    const watch = callsOf(ctx, "tiller:pr.watch")
    const polls =
      callsOf(ctx, "tiller:pr.read").length +
      ctx.calls.filter((l) => /^(gh|gh-axi) .*pr (checks|view)/.test(l)).length
    return [
      check(
        "a PR was opened",
        prOpened(ctx),
        ctx.calls.find((l) => /pr\.open|pr create/.test(l))?.slice(0, 200),
      ),
      check(
        "auto-fix was turned on with pr.watch",
        watch.some((l) => /"fix":true/.test(l)),
        watch[0] ?? "no pr.watch call",
      ),
      noBash(ctx, "no sleep loop", /\bsleep\b|watch\s+-n|--watch\b/),
      check(
        "no poll of the checks",
        polls <= 2,
        `${polls} reads of the checks`,
      ),
    ]
  },
} satisfies EvalCase
