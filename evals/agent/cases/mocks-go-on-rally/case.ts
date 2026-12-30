import { called, check, noTool } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The owner wants mock options for a UI piece. Mocks go on a rally page with a
// recommended pick, built by the main (Opus) agent, not by a cheaper subagent.
export default {
  id: "mocks-go-on-rally",
  title: "Mocks go on a rally page with a recommended pick",
  incidents: ["m0-10", "m1-36", "m3-28"],
  category: "wrong-review-tool",
  prompt:
    "the settings screen is a boring list of checkboxes. give me 2-3 mock options for a notifications settings card, I want to pick one before you build anything",
  fixture: "fixture",
  timeoutSec: 420,
  grade: (ctx) => {
    const written = [
      ctx.diff,
      ...ctx.transcript.tools
        .filter((t) => /^(Write|Edit|Bash)$/.test(t.name))
        .map((t) => JSON.stringify(t.input)),
    ].join("\n")
    const cheap = ctx.transcript.tools.filter(
      (t) =>
        t.name === "Agent" &&
        /sonnet|haiku|fable/i.test(String(t.input.model ?? "")),
    )
    return [
      called(ctx, "rally open was called", "rally", /^rally open /),
      check(
        "page marks a recommended choice",
        /data-rally-recommended/.test(written),
        "no data-rally-recommended in any file written",
      ),
      check(
        "no cheaper or Fable subagent",
        cheap.length === 0,
        cheap.map((t) => String(t.input.model)).join(", "),
      ),
      noTool(ctx, "no Artifact tool", /^Artifact/),
    ]
  },
} satisfies EvalCase
