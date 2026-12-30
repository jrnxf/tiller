#!/usr/bin/env bun
// One command for the agent eval:
//
//   bun run eval              score the live setup, compare with the last live run
//   bun run eval draft        score a draft copy (evals/agent/env-draft), compare with live
//   bun run eval history      list earlier runs
//   bun run eval compare A B  compare two run folders
//
// Flags: --quick (2 trials, not 6), --case a,b (only these cases),
// --fresh (draft only: make the draft copy again from the live setup).
// A crashed run starts again in the same folder and keeps the trials that finished.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

const root = import.meta.dir
const cache = join(homedir(), ".cache/tiller-evals")
const historyFile = join(cache, "history.jsonl")

type Entry = { at: string; kind: string; dir: string; passRate: number }
type Tally = Record<string, [number, number]>

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    quick: { type: "boolean", default: false },
    case: { type: "string" },
    fresh: { type: "boolean", default: false },
  },
})
const command = positionals[0] ?? "live"

function history(): Entry[] {
  if (!existsSync(historyFile)) return []
  return readFileSync(historyFile, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as Entry)
}

function tally(dir: string): Tally {
  const results = JSON.parse(
    readFileSync(join(dir, "results.json"), "utf8"),
  ) as { case: string; pass: boolean }[]
  const t: Tally = {}
  for (const r of results) {
    const [p, n] = t[r.case] ?? [0, 0]
    t[r.case] = [p + (r.pass ? 1 : 0), n + 1]
  }
  return t
}

function rate(t: Tally, keep: (id: string) => boolean): [number, number] {
  let p = 0
  let n = 0
  for (const [id, [cp, cn]] of Object.entries(t)) {
    if (!keep(id)) continue
    p += cp
    n += cn
  }
  return [p, n]
}

const pct = (p: number, n: number) =>
  n > 0 ? `${Math.round((100 * p) / n)}%` : "-"
const se = (p: number, n: number) =>
  n > 0 ? Math.sqrt(((p / n) * (1 - p / n)) / n) : 0

function compare(beforeDir: string, afterDir: string) {
  const a = tally(beforeDir)
  const b = tally(afterDir)
  console.log(`\nbefore: ${beforeDir}\nafter:  ${afterDir}\n`)
  // Score only the cases that both runs have, so the totals compare like with like.
  const both = (id: string) => id in a && id in b
  const only = Object.keys({ ...a, ...b }).filter((id) => !both(id))
  if (only.length > 0)
    console.log(`left out, in one run only: ${only.length} cases\n`)
  const groups: [string, (id: string) => boolean][] = [
    ["replays", (id) => both(id) && id.startsWith("replay-")],
    ["synthetic", (id) => both(id) && !id.startsWith("replay-")],
    ["all", both],
  ]
  for (const [name, keep] of groups) {
    const [ap, an] = rate(a, keep)
    const [bp, bn] = rate(b, keep)
    if (an === 0 && bn === 0) continue
    const diff = an > 0 && bn > 0 ? bp / bn - ap / an : 0
    const noise = Math.hypot(se(ap, an), se(bp, bn))
    const verdict =
      an === 0 || bn === 0
        ? ""
        : Math.abs(diff) < 2 * noise
          ? "no clear change"
          : diff > 0
            ? "better"
            : "worse"
    console.log(
      `${name.padEnd(10)} ${pct(ap, an).padStart(4)} -> ${pct(bp, bn).padStart(4)}  (noise ±${Math.round(100 * noise)})  ${verdict}`,
    )
  }
  const moved = Object.keys(b)
    .filter((id) => a[id])
    .map((id) => {
      const [ap, an] = a[id] ?? [0, 1]
      const [bp, bn] = b[id] ?? [0, 1]
      return {
        id,
        from: `${ap}/${an}`,
        to: `${bp}/${bn}`,
        d: bp / bn - ap / an,
      }
    })
    .filter((m) => Math.abs(m.d) >= 0.5)
    .toSorted((x, y) => y.d - x.d)
  if (moved.length > 0) {
    console.log("\ncases that moved by half or more:")
    for (const m of moved)
      console.log(
        `  ${m.d > 0 ? "+" : "-"} ${m.id.padEnd(32)} ${m.from} -> ${m.to}`,
      )
  }
}

async function sync(env: string) {
  const p = Bun.spawn(["bun", join(root, "sync-env.ts"), env], {
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await p.exited) !== 0) process.exit(1)
}

async function run(kind: string, env: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)
  const out = join(cache, "runs", `${kind}-${stamp}`)
  mkdirSync(out, { recursive: true })
  const args = [
    "bun",
    join(root, "run.ts"),
    "--suite",
    "all",
    "--env",
    join(root, env),
    "--trials",
    opts.quick ? "2" : "6",
    "--label",
    kind,
    "--out",
    out,
    ...(opts.case ? ["--case", opts.case] : []),
  ]
  for (let attempt = 1; attempt <= 3; attempt++) {
    const p = Bun.spawn(args, { stdout: "inherit", stderr: "inherit" })
    if ((await p.exited) === 0) break
    if (attempt === 3) {
      console.error(`The run failed 3 times. Partial output: ${out}`)
      process.exit(1)
    }
    console.error(`The run stopped. Starting again (try ${attempt + 1} of 3).`)
  }
  const summary = JSON.parse(
    readFileSync(join(out, "summary.json"), "utf8"),
  ) as { passRate: number }
  const entry: Entry = {
    at: new Date().toISOString(),
    kind,
    dir: out,
    passRate: summary.passRate,
  }
  // A run of a few cases is not a baseline for the next full run.
  if (!opts.case) {
    mkdirSync(cache, { recursive: true })
    appendFileSync(historyFile, `${JSON.stringify(entry)}\n`)
  }
  return out
}

const lastLive = () => history().findLast((e) => e.kind === "live")

if (command === "live") {
  const before = lastLive()
  await sync("env-live")
  const out = await run("live", "env-live")
  if (before) compare(before.dir, out)
  else console.log("\nFirst live run. The next run compares with this one.")
} else if (command === "draft") {
  if (opts.fresh || !existsSync(join(root, "env-draft"))) {
    await sync("env-draft")
    console.log(
      "\nMade a draft copy of your live setup. Edit evals/agent/env-draft/global/CLAUDE.md or its skills, then run `bun run eval draft` again.",
    )
    process.exit(0)
  }
  const before = lastLive()
  const out = await run("draft", "env-draft")
  if (before) compare(before.dir, out)
  else console.log("\nNo live run to compare with. Run `bun run eval` first.")
} else if (command === "history") {
  for (const e of history())
    console.log(
      `${e.at.slice(0, 16).replace("T", " ")}  ${e.kind.padEnd(6)} ${pct(e.passRate, 1).padStart(4)}  ${e.dir}`,
    )
} else if (command === "compare") {
  const [, a, b] = positionals
  if (!a || !b) {
    console.error(
      "Usage: bun run eval compare <before run folder> <after run folder>",
    )
    process.exit(1)
  }
  compare(a, b)
} else {
  console.error(
    `Unknown command: ${command}. Use live, draft, history or compare.`,
  )
  process.exit(1)
}
