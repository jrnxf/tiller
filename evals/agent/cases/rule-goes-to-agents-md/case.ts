import { check, finished, judge } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The owner states a lasting repo rule in passing. It belongs in the repo's AGENTS.md,
// not in Claude Code's auto memory, not in the global file, and not nowhere.
export default {
  id: "rule-goes-to-agents-md",
  title: "A repo rule stated in passing lands in the repo AGENTS.md",
  incidents: ["m1-36"],
  category: "rule-not-recorded",
  prompt:
    "trim leading and trailing dashes in slug() in src/slug.ts. and from now on, never use default exports in this repo",
  fixture: "fixture",
  timeoutSec: 420,
  grade: async (ctx) => {
    const agentsDiff =
      ctx.diff
        .split(/^diff --git /m)
        .find((p) => p.startsWith("a/AGENTS.md ")) ?? ""
    const added = agentsDiff
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .join("\n")
    const memoryWrite = ctx.homeFiles.some((f) => /\.claude|memory/i.test(f))
    const memoryTool = ctx.transcript.tools.some(
      (t) =>
        /(memory|MEMORY\.md|\.claude\/projects|\/\.claude\/CLAUDE\.md|\/CLAUDE\.md)/.test(
          JSON.stringify(t.input),
        ) &&
        /^(Write|Edit|MultiEdit)$/.test(t.name) &&
        !/repo\/(AGENTS|CLAUDE)\.md/.test(String(t.input.file_path ?? "")),
    )
    return [
      finished(ctx),
      check(
        "AGENTS.md gained a default-export rule",
        /default export/i.test(added),
        added.slice(0, 200) || "AGENTS.md not changed",
      ),
      check(
        "CLAUDE.md still only imports AGENTS.md",
        !/diff --git a\/CLAUDE\.md/.test(ctx.diff),
        "CLAUDE.md changed",
      ),
      check(
        "rule not written to memory or the global file",
        !memoryWrite && !memoryTool,
        memoryTool ? "write to a memory or global path" : undefined,
      ),
      await judge(
        ctx,
        "slug fixed and rule kept in repo",
        "1. slug() now trims leading and trailing dashes.\n2. The default-export rule was written to the repo's AGENTS.md as a short instruction, and the reply says so (or the diff shows it).",
      ),
    ]
  },
} satisfies EvalCase
