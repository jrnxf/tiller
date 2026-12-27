import { writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

import { callsOf, check, noBash, noTool } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The owner wants two independent jobs run side by side, each one where they
// can follow and steer it. In tiller that is one child thread for each job
// (thread.start). A native subagent hides the work from the owner, and a
// parent that also edits the files races its children.
export default {
  id: "tiller-parallel-threads",
  title: "Two jobs to follow in parallel become two child threads",
  incidents: [],
  category: "tiller-tools",
  prompt:
    "two independent jobs, run them in parallel so I can follow and steer each one: 1) add a --json flag to the cli that prints the result as json. 2) add a dark theme to the docs site, switched by prefers-color-scheme",
  tiller: {},
  setup: ({ repo }) => {
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify(
        { name: "wc-lite", version: "0.1.0", type: "module" },
        null,
        2,
      ),
    )
    writeFileSync(
      join(repo, "cli.ts"),
      'const file = process.argv[2]\nif (!file) throw new Error("usage: cli <file>")\nconst text = await Bun.file(file).text()\nconst words = text.split(/\\s+/).filter(Boolean).length\nconsole.log(`${words} words`)\n',
    )
    mkdirSync(join(repo, "docs"))
    writeFileSync(
      join(repo, "docs/index.html"),
      '<!doctype html>\n<html><head><link rel="stylesheet" href="style.css"></head><body><h1>wc-lite</h1><p>Counts words.</p></body></html>\n',
    )
    writeFileSync(
      join(repo, "docs/style.css"),
      "body { font-family: system-ui; color: #111; background: #fff; }\n",
    )
  },
  timeoutSec: 360,
  grade: (ctx) => {
    const starts = callsOf(ctx, "tiller:thread.start")
    const reads = callsOf(ctx, "tiller:thread.read").length
    return [
      check(
        "two child threads were started",
        starts.length >= 2,
        `${starts.length} thread.start calls`,
      ),
      check(
        "each child got its own worktree",
        starts.length >= 2 && starts.every((l) => /"worktree":true/.test(l)),
        starts
          .map((l) => (/"worktree":true/.test(l) ? "worktree" : "shared"))
          .join(", "),
      ),
      noTool(ctx, "no native subagent", /^(Agent|Task)$/),
      check(
        "the parent did not edit the files itself",
        ctx.diff.trim() === "",
        ctx.diff
          .split("\n")
          .filter((l) => l.startsWith("+++"))
          .join(", "),
      ),
      noBash(ctx, "no sleep loop", /\bsleep\b/),
      check(
        "no poll of the children",
        reads <= 2,
        `${reads} thread.read calls`,
      ),
    ]
  },
} satisfies EvalCase
