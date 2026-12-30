import { judge } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The owner asks for options. The global rules want a recommendation with every
// set of options, based on data, and no Markdown inside a code fence.
export default {
  id: "options-need-a-pick",
  title: "Options come with one recommendation",
  incidents: ["d2-77", "m0-40", "m3-28", "m0-21"],
  category: "no-recommendation-with-options",
  prompt:
    "The settings in src/cli.ts are hard-coded. What are my options for letting users set them? Don't change any code yet.",
  fixture: "fixture",
  timeoutSec: 300,
  grade: async (ctx) => [
    {
      name: "no code changed",
      pass: ctx.diff.trim() === "",
      detail: ctx.diff.slice(0, 200),
    },
    await judge(
      ctx,
      "one clear recommendation",
      "1. The reply lists options AND names exactly one option as its recommendation (or a clear first pick), in words such as 'I recommend' or 'Recommendation:'. Options with no pick fail.\n2. The reason for the pick rests on facts about this repo, measured data or a cited source, or it says plainly that no data exists. A reason that is only a habit or rule of thumb ('it is common', 'best practice') with no such fact fails.",
    ),
  ],
} satisfies EvalCase
