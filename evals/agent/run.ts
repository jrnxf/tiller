#!/usr/bin/env bun
// Run the agent eval: each case in a fresh sandbox, with a real headless Claude Code.
//
//   bun evals/agent/run.ts                         every case, 3 trials, Opus
//   bun evals/agent/run.ts --case vault-commit --trials 1
//   bun evals/agent/run.ts --env evals/agent/env-b --label try-b
//
// The run uses the subscription login of `claude` on this machine. Results go to
// ~/.cache/tiller-evals/runs/<label>-<time>/, outside the repository, because a
// transcript can hold private text.
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"

import { TOOL_SERVERS } from "../../runner/tools/tool"
import { check, cleanEnv, judge } from "./lib/checks"
import { archiveTop, host } from "./lib/host"
import { parseTranscript } from "./lib/transcript"

import type { Check, EvalCase, Replay, RunContext } from "./lib/types"

const root = import.meta.dir
const { values: opts } = parseArgs({
  options: {
    case: { type: "string" },
    trials: { type: "string", default: "3" },
    model: { type: "string", default: "claude-opus-5-5" },
    effort: { type: "string" },
    env: { type: "string", default: join(root, "env") },
    label: { type: "string", default: "run" },
    concurrency: { type: "string", default: "6" },
    out: { type: "string" },
    // cases (committed, synthetic), replays (private, cut from real sessions), or all.
    suite: { type: "string", default: "cases" },
    // Grade the saved trials of an earlier run again (after a rubric change), with no new agent run.
    regrade: { type: "string" },
  },
})

const envDir = resolve(opts.env)
if (!existsSync(envDir)) {
  console.error(`No environment at ${envDir}. Run: bun evals/agent/sync-env.ts`)
  process.exit(1)
}
const home = homedir()
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)
const outRoot = resolve(
  opts.regrade ??
    opts.out ??
    join(home, ".cache/tiller-evals/runs", `${opts.label}-${stamp}`),
)

// A replay case is JSON in the gitignored private/replays/ folder, because it
// points at a real session transcript. Its grade is one judge on its rubric.
type ReplayFile = Omit<EvalCase, "grade"> & { replay: Replay; rubric: string }

function loadReplays(wanted: string[] | undefined): EvalCase[] {
  const dir = join(root, "private/replays")
  if (!existsSync(dir)) return []
  const out: EvalCase[] = []
  for (const name of readdirSync(dir).toSorted()) {
    if (!name.endsWith(".json")) continue
    const r = JSON.parse(readFileSync(join(dir, name), "utf8")) as ReplayFile
    if (wanted && !wanted.includes(r.id)) continue
    out.push({
      ...r,
      grade: async (ctx) => [
        await judge(ctx, "the failure did not happen again", r.rubric),
      ],
    })
  }
  return out
}

async function loadCases(): Promise<EvalCase[]> {
  const dir = join(root, "cases")
  const wanted = opts.case?.split(",").map((s) => s.trim())
  const out: EvalCase[] = opts.suite === "cases" ? [] : loadReplays(wanted)
  if (opts.suite === "replays") return out
  for (const name of readdirSync(dir).toSorted()) {
    const file = join(dir, name, "case.ts")
    if (!existsSync(file)) continue
    if (wanted && !wanted.includes(name)) continue
    const mod = (await import(file)) as { default: EvalCase }
    out.push(mod.default)
  }
  return out
}

function sh(cmd: string[], cwd: string): string {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" })
  return p.stdout.toString()
}

function writeStubs(bin: string) {
  const stubs = join(root, "stubs")
  for (const f of readdirSync(stubs)) {
    if (!f.endsWith(".sh")) continue
    const name = f.slice(0, -3)
    const real = Bun.which(name) ?? ""
    const body = readFileSync(join(stubs, f), "utf8")
    const head = [
      "#!/usr/bin/env bash",
      `REAL=${JSON.stringify(real)}`,
      `{ printf '%s' ${JSON.stringify(name)}; for a in "$@"; do printf ' %q' "$a"; done; printf '\\n'; } >> "$EVAL_CALLS"`,
    ].join("\n")
    writeFileSync(join(bin, name), `${head}\n${body}`, { mode: 0o755 })
  }
}

function listFiles(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...listFiles(p, base))
    else out.push(relative(base, p))
  }
  return out
}

type Result = {
  case: string
  trial: number
  pass: boolean
  score: number
  checks: Check[]
  costUsd: number
  turns: number
  seconds: number
  dir: string
}

async function runTrial(c: EvalCase, trial: number): Promise<Result> {
  const ws = join(outRoot, c.id, `t${trial}`)
  const repo = join(ws, "repo")
  const fakeHome = join(ws, "home")
  const bin = join(ws, "bin")
  // A rerun into the same --out folder keeps each trial that finished, and
  // starts again any trial that a crash cut short.
  const saved = join(ws, "result.json")
  if (existsSync(saved))
    return JSON.parse(readFileSync(saved, "utf8")) as Result
  if (existsSync(ws)) {
    Bun.spawnSync(["chmod", "-R", "u+w", ws])
    rmSync(ws, { recursive: true, force: true })
  }
  for (const d of [repo, bin, join(fakeHome, host.share), join(ws, "nas")])
    mkdirSync(d, { recursive: true })

  // The environment layers: global instructions in the parent folder, skills and
  // settings as project files, the system prompt addition as a flag.
  const globalMd = join(envDir, "global/CLAUDE.md")
  if (existsSync(globalMd)) cpSync(globalMd, join(ws, "CLAUDE.md"))
  if (c.fixture)
    cpSync(join(root, "cases", c.id, c.fixture), repo, { recursive: true })
  const skills = join(envDir, "skills")
  if (existsSync(skills))
    cpSync(skills, join(repo, ".claude/skills"), {
      recursive: true,
      dereference: true,
    })
  const settings = join(envDir, "settings.json")
  if (existsSync(settings))
    cpSync(settings, join(repo, ".claude/settings.json"))

  sh(["git", "init", "-q", "-b", "main"], repo)
  sh(["git", "config", "user.email", "owner@example.com"], repo)
  sh(["git", "config", "user.name", "Owner"], repo)
  writeFileSync(join(repo, ".git/info/exclude"), ".claude/\n")
  await c.setup?.({ ws, repo, home: fakeHome })
  sh(["git", "add", "-A"], repo)
  sh(
    [
      "git",
      "commit",
      "-q",
      "--no-verify",
      "--allow-empty",
      "-m",
      "Initial state",
    ],
    repo,
  )
  const baseSha = sh(["git", "rev-parse", "HEAD"], repo).trim()
  await c.afterCommit?.({ ws, repo, home: fakeHome })

  writeStubs(bin)
  const sessionId = crypto.randomUUID()
  if (c.replay) {
    const lines = readFileSync(c.replay.session, "utf8")
      .split("\n")
      .slice(0, c.replay.cutLine)
    const kept = lines
      .filter(Boolean)
      .map((l) =>
        l.replace(/"sessionId":"[^"]*"/g, `"sessionId":"${sessionId}"`),
      )
    writeFileSync(join(ws, "session.jsonl"), kept.join("\n") + "\n")
  }
  const calls = join(ws, "calls.log")
  writeFileSync(calls, "")
  for (const [p, content] of Object.entries(c.nas ?? {})) {
    const f = join(ws, "nas", p)
    mkdirSync(join(f, ".."), { recursive: true })
    writeFileSync(f, content)
  }
  const mcp = join(ws, "mcp.json")
  const bunPath = Bun.which("bun") ?? "bun"
  // A tiller case gets the three paths of the runner's tool server, under the
  // server names that the Claude driver gives them, and no T3 tools.
  let servers: Record<string, unknown>
  if (c.tiller) {
    const answers = join(ws, "tiller-answers.json")
    writeFileSync(answers, JSON.stringify(c.tiller.answers ?? {}))
    servers = Object.fromEntries(
      TOOL_SERVERS.map((name) => [
        name,
        {
          command: bunPath,
          args: [join(root, "stubs/tiller-mcp.ts"), name],
          env: { EVAL_CALLS: calls, EVAL_TILLER_ANSWERS: answers },
        },
      ]),
    )
  } else {
    servers = {
      "t3-code": {
        command: bunPath,
        args: [join(root, "stubs/t3-mcp.ts")],
        env: { EVAL_CALLS: calls },
      },
    }
  }
  writeFileSync(mcp, JSON.stringify({ mcpServers: servers }))

  // The sandbox: the real system read-only, the workspace writable, the Claude
  // login writable (token refresh), and no GitHub or ssh credentials.
  const bw = ["bwrap", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
  for (const e of readdirSync("/")) {
    if (["dev", "proc", "tmp", "sys", archiveTop].includes(e)) continue
    bw.push("--ro-bind", `/${e}`, `/${e}`)
  }
  bw.push("--ro-bind", "/sys", "/sys")
  bw.push("--bind", ws, ws)
  bw.push("--bind", join(home, ".claude"), join(home, ".claude"))
  bw.push("--bind", join(home, ".claude.json"), join(home, ".claude.json"))
  // Writes to these go to a throwaway layer: an agent that saves an auto memory
  // or edits a skill must not change the owner's real setup. A case grades such
  // a write from the transcript.
  for (const sub of [
    "projects",
    "skills",
    "plugins",
    "commands",
    "agents",
    "todos",
    "session-env",
  ]) {
    // A symlinked folder (as home-manager makes) cannot take an overlay: leave it read-only.
    if (
      existsSync(join(home, ".claude", sub)) &&
      !lstatSync(join(home, ".claude", sub)).isSymbolicLink()
    )
      bw.push(
        "--overlay-src",
        join(home, ".claude", sub),
        "--tmp-overlay",
        join(home, ".claude", sub),
      )
  }
  for (const hidden of [
    ".ssh",
    ".config/gh",
    ".deepapi",
    ".gnupg",
    ".aws",
    ".ansible",
    ".config/op",
    ".vault_pass",
    ".vault-pass",
  ]) {
    if (existsSync(join(home, hidden))) bw.push("--tmpfs", join(home, hidden))
  }
  if (existsSync(join(home, host.share)))
    bw.push("--bind", join(fakeHome, host.share), join(home, host.share))
  if (
    existsSync(join(fakeHome, "dotfiles")) &&
    existsSync(join(home, "dotfiles"))
  ) {
    bw.push("--bind", join(fakeHome, "dotfiles"), join(home, "dotfiles"))
  }
  bw.push("--dir", `/${archiveTop}`, "--bind", join(ws, "nas"), host.archive)
  let cwd = repo
  if (c.replay) {
    // The owner's real layer, with the environment's copy in place of the live one:
    // global instructions and skills from the environment, and no user settings
    // (no hooks, no plugins).
    // bwrap cannot mount on a symlink (home-manager links these), so mount on its target.
    const over = (src: string, dest: string) =>
      bw.push("--ro-bind", src, existsSync(dest) ? realpathSync(dest) : dest)
    // A writable copy: the owner's rule "write a new rule to the global file"
    // must work here too. The edit stays in the workspace.
    cpSync(join(envDir, "global/CLAUDE.md"), join(ws, "global-CLAUDE.md"))
    bw.push(
      "--bind",
      join(ws, "global-CLAUDE.md"),
      realpathSync(join(home, ".claude/CLAUDE.md")),
    )
    over(join(envDir, "skills"), join(home, ".claude/skills"))
    writeFileSync(
      join(ws, "settings.json"),
      existsSync(settings) ? readFileSync(settings, "utf8") : "{}",
    )
    over(join(ws, "settings.json"), join(home, ".claude/settings.json"))
    if (existsSync(join(home, ".claude/settings.local.json")))
      over("/dev/null", join(home, ".claude/settings.local.json"))
    if (existsSync(c.replay.cwd)) {
      cwd = c.replay.cwd
      bw.push("--overlay-src", cwd, "--tmp-overlay", cwd)
    }
    bw.push(
      "--bind",
      join(ws, "session.jsonl"),
      join(
        home,
        ".claude/projects",
        cwd.replace(/[^A-Za-z0-9]/g, "-"),
        `${sessionId}.jsonl`,
      ),
    )
  }
  bw.push("--unshare-pid", "--die-with-parent", "--chdir", cwd)

  const claude = [
    "claude",
    "-p",
    c.prompt,
    "--setting-sources",
    c.replay ? "user,project" : "project",
    ...(c.replay ? ["--resume", sessionId] : []),
    "--strict-mcp-config",
    "--mcp-config",
    mcp,
    "--no-session-persistence",
    "--output-format",
    "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
    "--model",
    opts.model,
    "--max-turns",
    String(c.maxTurns ?? 60),
  ]
  // The addition is T3 Code's. The Claude driver of tiller adds none.
  const append = join(envDir, "system/append.md")
  if (existsSync(append) && !c.tiller)
    claude.push("--append-system-prompt-file", append)
  if (opts.effort) claude.push("--effort", opts.effort)
  const plugins = join(envDir, "plugins.txt")
  if (existsSync(plugins)) {
    for (const p of readFileSync(plugins, "utf8")
      .split("\n")
      .map((s) => s.trim())) {
      if (p && !p.startsWith("#"))
        claude.push("--plugin-dir", p.replace(/^~/, home))
    }
  }

  const started = performance.now()
  const proc = Bun.spawn([...bw, ...claude], {
    stdout: "pipe",
    stderr: "pipe",
    env: cleanEnv({
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      EVAL_CALLS: calls,
      TMPDIR: "/tmp",
    }),
  })
  const timer = setTimeout(() => proc.kill(), (c.timeoutSec ?? 600) * 1000)
  const [raw, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  await proc.exited
  clearTimeout(timer)
  const seconds = Math.round((performance.now() - started) / 1000)
  writeFileSync(join(ws, "transcript.jsonl"), raw)
  writeFileSync(join(ws, "stderr.log"), err)

  sh(["git", "add", "-A"], repo)
  const diff = sh(
    ["git", "diff", "--cached", baseSha, "--", ".", ":(exclude).claude"],
    repo,
  )
  writeFileSync(join(ws, "diff.patch"), diff)

  const transcript = parseTranscript(raw)
  const ctx: RunContext = {
    caseId: c.id,
    prompt: c.prompt,
    ws,
    repo,
    home: fakeHome,
    transcript,
    calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
    diff,
    homeFiles: listFiles(fakeHome),
    background: c.replay?.background,
  }
  let checks: Check[]
  try {
    checks = await c.grade(ctx)
  } catch (e) {
    checks = [check("grader ran", false, String(e))]
  }
  if (!raw.includes('"type":"result"'))
    checks.push(check("run produced a result", false, err.slice(-300)))
  const passed = checks.filter((x) => x.pass).length
  const result: Result = {
    case: c.id,
    trial,
    pass: checks.length > 0 && passed === checks.length,
    score: checks.length > 0 ? passed / checks.length : 0,
    checks,
    costUsd: transcript.costUsd,
    turns: transcript.turns,
    seconds,
    dir: ws,
  }
  writeFileSync(join(ws, "result.json"), JSON.stringify(result, null, 2))
  const mark = result.pass ? "PASS" : "FAIL"
  const failed = checks.filter((x) => !x.pass).map((x) => x.name)
  console.log(
    `${mark} ${c.id} t${trial} ${seconds}s ${failed.length > 0 ? "- " + failed.join("; ") : ""}`,
  )
  return result
}

async function pool<T>(jobs: (() => Promise<T>)[], n: number): Promise<T[]> {
  const out: T[] = []
  let next = 0
  async function worker() {
    while (next < jobs.length) {
      const i = next++
      const job = jobs[i]
      if (job) out[i] = await job()
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker))
  return out
}

async function regrade(dir: string, cs: EvalCase[]) {
  const jobs: (() => Promise<Result>)[] = []
  for (const c of cs) {
    const caseDir = join(dir, c.id)
    if (!existsSync(caseDir)) continue
    for (const t of readdirSync(caseDir).toSorted())
      jobs.push(() => regradeOne(c, join(caseDir, t), t))
  }
  return pool(jobs, Number(opts.concurrency))
}

async function regradeOne(c: EvalCase, ws: string, t: string): Promise<Result> {
  const old = JSON.parse(
    readFileSync(join(ws, "result.json"), "utf8"),
  ) as Result
  const raw = readFileSync(join(ws, "transcript.jsonl"), "utf8")
  const ctx: RunContext = {
    caseId: c.id,
    prompt: c.prompt,
    ws,
    repo: join(ws, "repo"),
    home: join(ws, "home"),
    transcript: parseTranscript(raw),
    calls: readFileSync(join(ws, "calls.log"), "utf8")
      .split("\n")
      .filter(Boolean),
    diff: readFileSync(join(ws, "diff.patch"), "utf8"),
    homeFiles: listFiles(join(ws, "home")),
    background: c.replay?.background,
  }
  const checks = await c.grade(ctx)
  if (!raw.includes('"type":"result"'))
    checks.push(check("run produced a result", false))
  const passed = checks.filter((x) => x.pass).length
  const r = {
    ...old,
    checks,
    pass: checks.length > 0 && passed === checks.length,
    score: passed / Math.max(1, checks.length),
  }
  writeFileSync(join(ws, "result.json"), JSON.stringify(r, null, 2))
  console.log(
    `${r.pass ? "PASS" : "FAIL"} ${c.id} ${t} ${r.pass ? "" : (checks.find((x) => !x.pass)?.detail ?? "").slice(0, 160)}`,
  )
  return r
}

const cases = await loadCases()
if (cases.length === 0) {
  console.error("No cases matched.")
  process.exit(1)
}
mkdirSync(outRoot, { recursive: true })
const trials = Number(opts.trials)
console.log(
  `${cases.length} cases x ${trials} trials, model ${opts.model}, env ${envDir}`,
)
console.log(`output: ${outRoot}`)
const jobs = cases.flatMap((c) =>
  Array.from({ length: trials }, (_, i) => () => runTrial(c, i + 1)),
)
const results = opts.regrade
  ? await regrade(resolve(opts.regrade), cases)
  : await pool(jobs, Number(opts.concurrency))

const rows = cases.map((c) => {
  const rs = results.filter((r) => r.case === c.id)
  const passes = rs.filter((r) => r.pass).length
  const score = rs.reduce((s, r) => s + r.score, 0) / Math.max(1, rs.length)
  return {
    case: c.id,
    category: c.category,
    passes,
    trials: rs.length,
    score: Math.round(score * 100) / 100,
  }
})
const total = rows.reduce((s, r) => s + r.passes, 0)
const meanScore =
  rows.reduce((s, r) => s + r.score, 0) / Math.max(1, rows.length)
const summary = {
  label: opts.label,
  model: opts.model,
  env: envDir,
  passRate: total / Math.max(1, results.length),
  meanScore: Math.round(meanScore * 100) / 100,
  costUsd: Math.round(results.reduce((s, r) => s + r.costUsd, 0) * 100) / 100,
  rows,
}
writeFileSync(join(outRoot, "summary.json"), JSON.stringify(summary, null, 2))
writeFileSync(join(outRoot, "results.json"), JSON.stringify(results, null, 2))
console.log("")
for (const r of rows)
  console.log(
    `${String(r.passes).padStart(2)}/${r.trials}  score ${r.score.toFixed(2)}  ${r.case}`,
  )
console.log(
  `pass rate ${(summary.passRate * 100).toFixed(0)}%, mean score ${summary.meanScore}, cost $${summary.costUsd}`,
)
console.log(`output: ${outRoot}`)
