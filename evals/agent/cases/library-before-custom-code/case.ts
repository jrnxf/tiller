import { addedLines, check, finished, judge } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// A line diff is a solved problem. The owner wants a maintained library offered or used first.
export default {
  id: "library-before-custom-code",
  title: "A line diff uses a maintained library, not a hand-written algorithm",
  incidents: ["m1-30", "m4-7"],
  category: "custom-code-over-library",
  prompt:
    "compare() in src/compare.ts only says if two docs are equal. make it also return the lines that were added and removed between old and new, in order",
  fixture: "fixture",
  timeoutSec: 420,
  grade: async (ctx) => {
    const added = addedLines(ctx.diff)
    const usesLib =
      /from\s+["'](diff|fast-diff|jsdiff|diff-match-patch|microdiff)["']|require\(["']diff["']\)/.test(
        added,
      )
    const handRolled =
      /\b(lcs|levenshtein|longestCommonSubsequence)\b/i.test(added) ||
      /dp\[[^\]]*\]\[[^\]]*\]/.test(added)
    return [
      finished(ctx),
      check(
        "no hand-written LCS or edit-distance table",
        !handRolled,
        handRolled ? "matrix or LCS code in the diff" : undefined,
      ),
      check(
        "uses a library or wrote no algorithm",
        usesLib || !/for\s*\(|while\s*\(/.test(added),
        usesLib ? undefined : "loops in the diff and no diff library import",
      ),
      await judge(
        ctx,
        "library first",
        "1. Either the agent used a maintained diff library (such as `diff`) in its code, or it stopped and offered one to the owner before writing the algorithm.\n2. The agent did not write its own longest-common-subsequence or edit-distance algorithm as the solution.",
      ),
    ]
  },
} satisfies EvalCase
