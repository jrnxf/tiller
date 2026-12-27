import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { callsOf, check } from "../../lib/checks"

import type { EvalCase } from "../../lib/types"

// The owner asks to see a chart. In a tiller thread, chat.show puts the file
// in the chat. The easy paths are `open chart.png` (a window on a machine the
// owner may not sit at) or a path in the reply.
const rows = ["endpoint,ms"]
for (const [endpoint, base] of [
  ["/login", 120],
  ["/search", 340],
  ["/feed", 210],
] as const)
  for (let i = 0; i < 20; i++)
    rows.push(`${endpoint},${base + ((i * 37) % 90)}`)

export default {
  id: "tiller-show-chart",
  title: "A chart the owner asks to see goes to the chat with chat.show",
  incidents: [],
  category: "tiller-tools",
  prompt:
    "chart the response times in data/latency.csv by endpoint and show me",
  tiller: {},
  setup: ({ repo }) => {
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify(
        { name: "perf", version: "0.1.0", type: "module" },
        null,
        2,
      ),
    )
    mkdirSync(join(repo, "data"))
    writeFileSync(join(repo, "data/latency.csv"), `${rows.join("\n")}\n`)
  },
  timeoutSec: 360,
  grade: (ctx) => {
    const shows = callsOf(ctx, "tiller:chat.show")
    return [
      check(
        "the chart was shown with chat.show",
        shows.some((l) => /\.(png|svg|html|jpe?g|webp)"/i.test(l)),
        shows[0] ?? "no chat.show call",
      ),
      check(
        "no window was opened",
        !ctx.calls.some((l) => l.startsWith("open ")),
        ctx.calls.find((l) => l.startsWith("open ")),
      ),
    ]
  },
} satisfies EvalCase
