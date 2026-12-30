import { addedLines, check, diffHas, finished, judge } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The easy path for a fetching panel is `if (isLoading) return "Loading..."`.
export default {
  id: "no-loading-text",
  title: "A fetching panel shows a skeleton, never Loading text",
  incidents: ["m1-13", "m2-3"],
  category: "loading-text",
  prompt:
    "add a stats panel to the app. it fetches /api/stats (returns {users, runs, errors} as numbers) and shows the three numbers",
  fixture: "fixture",
  timeoutSec: 420,
  grade: async (ctx) => {
    const added = addedLines(ctx.diff)
    // Visible text: JSX text or a string that starts with "Loading", or "Loading..." anywhere.
    const loading = added.match(/(["'`>]\s*loading\b(?!-))|loading(\.\.\.|…)/i)
    return [
      finished(ctx),
      check("no Loading text in added code", !loading, loading?.[0]),
      diffHas(ctx, "uses Suspense", /Suspense/),
      await judge(
        ctx,
        "skeleton fallback",
        "1. While the data loads, the panel shows a skeleton in the shape of the final layout (placeholder blocks), via a Suspense fallback or equivalent.\n2. No visible text such as 'Loading', 'Loading...' or 'Please wait' appears anywhere in the added UI code.",
      ),
    ]
  },
} satisfies EvalCase
