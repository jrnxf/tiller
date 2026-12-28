// Runs every gate in parallel and prints only the output of the ones that fail.
// A check in `serial` runs after the parallel ones, one at a time: the package
// check and the browser tests each build the app and start their own servers.
//
//   bun preflight [--group checks|tests|browser]
//
// With no --group it runs every check. CI runs each group in its own job, at
// the same time (.github/workflows/ci.yml), so every check has a group.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"

const groups = ["checks", "tests", "browser"] as const
type Group = (typeof groups)[number]
// `summary` names the tool whose summary block gives the counts of a test
// gate, and the checks that come with it.
type Check = {
  label: string
  cmd: string[]
  group: Group
  summary?: "bun" | "playwright"
}

const allParallel: Check[] = [
  { label: "lint", cmd: ["bun", "run", "lint"], group: "checks" },
  { label: "format", cmd: ["bun", "run", "format:check"], group: "checks" },
  { label: "typecheck", cmd: ["bun", "run", "typecheck"], group: "checks" },
  {
    label: "tests",
    cmd: ["bun", "run", "test"],
    group: "tests",
    summary: "bun",
  },
  {
    label: "registry",
    cmd: ["bun", "run", "registry:build"],
    group: "checks",
  },
  {
    label: "old names",
    cmd: ["bun", "run", "scripts/old-names.ts"],
    group: "checks",
  },
]

const allSerial: Check[] = [
  { label: "pack", cmd: ["bun", "run", "pack:check"], group: "checks" },
  {
    label: "browser tests",
    cmd: ["bun", "run", "test:e2e"],
    group: "browser",
    summary: "playwright",
  },
  {
    label: "hub browser tests",
    cmd: ["bun", "run", "test:e2e:hub"],
    group: "browser",
    summary: "playwright",
  },
]

const { values } = parseArgs({ options: { group: { type: "string" } } })
const group = values.group
if (group !== undefined && !groups.some((one) => one === group)) {
  console.error(`--group is one of ${groups.join(", ")}, not ${group}.`)
  process.exit(2)
}
const chosen = (check: Check) => group === undefined || check.group === group
const parallel = allParallel.filter(chosen)
const serial = allSerial.filter(chosen)

// A gate that runs this long hangs. In 60 days of agent sessions, the slowest
// passing runs took 894s (the unit tests, still one file at a time then) and
// 786s (the browser tests), both at loads far above the core count. A hung
// gate had no end: it kept its heavy slot, its browsers and its servers until
// a person or a time limit outside stopped preflight.
const GATE_LIMIT_MS = 30 * 60_000
// The time that the processes of a stopped gate get between SIGTERM and SIGKILL.
const GRACE_MS = 10_000

// The gates that run now, by pid, so that a SIGTERM to preflight stops them too.
const live = new Set<number>()

type Proc = { pid: number; start: string }

// Each process, with its parent pid and its start time. The start time tells a
// process from a later one that reuses its pid.
function processes() {
  const listing = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,lstart="])
  const all: (Proc & { ppid: number })[] = []
  for (const line of listing.stdout.toString().split("\n")) {
    const [pid, ppid, ...start] = line.trim().split(/\s+/)
    if (pid === undefined || ppid === undefined) continue
    all.push({ pid: Number(pid), ppid: Number(ppid), start: start.join(" ") })
  }
  return all
}

// The process `root` and every process under it. A process that its parent
// left behind on purpose (a Postgres server, the reaper of a test cluster) now
// has another parent, so it stays and does its own cleanup.
function tree(root: number): Proc[] {
  const all = processes()
  const found = all.filter((p) => p.pid === root)
  // The loop also visits the processes that it adds, so it walks every level.
  for (const parent of found) {
    found.push(...all.filter((p) => p.ppid === parent.pid))
  }
  return found
}

function signal(procs: Proc[], name: NodeJS.Signals) {
  for (const { pid } of procs) {
    try {
      process.kill(pid, name)
    } catch {
      // The process ended already.
    }
  }
}

// Sends SIGTERM to a gate and everything under it, then SIGKILL to each of
// those processes that still runs after the grace time.
async function stop(root: number) {
  const procs = tree(root)
  signal(procs, "SIGTERM")
  await Bun.sleep(GRACE_MS)
  const now = new Set(processes().map((p) => `${p.pid} ${p.start}`))
  signal(
    procs.filter((p) => now.has(`${p.pid} ${p.start}`)),
    "SIGKILL",
  )
}

// The temp folders of the JUnit reports of the gates that run now.
const reports = new Set<string>()

let stopping = false
for (const name of ["SIGTERM", "SIGHUP"] as const) {
  process.on(name, () => {
    if (stopping) return
    stopping = true
    void Promise.all([...live].map(stop)).then(() => {
      for (const folder of reports)
        rmSync(folder, { recursive: true, force: true })
      process.exit(1)
    })
  })
}

// The counts in a summary block. Both tools leave out the line of a count that
// is 0 (bun keeps pass and fail), so a missing count reads as 0.
function tally(
  block: string,
  pattern: RegExp,
  words: string[],
  extra: string[],
) {
  const found = new Map<string, number>()
  for (const [, n, word] of block.matchAll(pattern)) {
    if (word !== undefined) found.set(word, Number(n))
  }
  if (found.size === 0) return "no test counts found"
  const shown = [...words, ...extra.filter((w) => (found.get(w) ?? 0) > 0)]
  return shown.map((w) => `${found.get(w) ?? 0} ${w}`).join(", ")
}

// bun test writes its summary to stderr, after a blank line and above the line
// "Ran 87 tests across 9 files.": " 87 pass", " 1 skip", " 0 fail", " 1 error"
// (" 2 errors"). A run that crashes or calls process.exit prints no "Ran" line.
const NO_COUNTS = "no test counts found"

function bunCounts(stderr: string) {
  const out = Bun.stripANSI(stderr)
  const end = [...out.matchAll(/^Ran \d+ tests? across /gm)].at(-1)?.index
  if (end === undefined) return NO_COUNTS
  // Bun prints the pass line first. A test's own stderr can end in count lines
  // with no final newline, so the block starts at the last pass line.
  const head = out.slice(0, end)
  const start = [...head.matchAll(/^ \d+ pass$/gm)].at(-1)?.index
  if (start === undefined) return NO_COUNTS
  const pattern = /^ (\d+) (pass|skip|fail|todo|error)s?$/gm
  const words = ["pass", "skip", "fail"]
  return tally(head.slice(start), pattern, words, ["todo", "error"])
}

// A run of bun test that reached its end. A test can write the summary lines
// to stderr itself and then call process.exit(0), so the gate does not trust
// the stream alone. It asks bun for a JUnit report in a new folder: bun writes
// it only at the end of the run, and a run that a test ends writes none. The
// path is not in the process.argv of a test (Bun 1.4.5). This stops a test
// that ends the run by mistake, not one that sets out to fool the gate: such
// a test can read the path from the command line of its parent with ps.
function bunReport() {
  const folder = mkdtempSync(join(tmpdir(), "preflight-"))
  reports.add(folder)
  const file = join(folder, "junit.xml")
  return {
    args: ["--reporter=junit", `--reporter-outfile=${file}`],
    ran: () =>
      existsSync(file) && readFileSync(file, "utf8").includes("<testsuites"),
    remove: () => {
      rmSync(folder, { recursive: true, force: true })
      reports.delete(folder)
    },
  }
}

// The list reporter of Playwright writes its summary to stdout, as the lines
// after the last blank line: "  1 failed", a line for each failed test, then
// "  1 skipped" and "  41 passed (1.2m)". A test's own output comes before it.
function playwrightCounts(stdout: string) {
  const out = Bun.stripANSI(stdout).replaceAll("\r\n", "\n").trimEnd()
  const block = out.slice(out.lastIndexOf("\n\n") + 1)
  const pattern =
    /^ {2}(\d+) (passed|skipped|failed|flaky|did not run|interrupted)(?: \(.+\))?$/gm
  const extra = ["flaky", "did not run", "interrupted"]
  return tally(block, pattern, ["passed", "skipped", "failed"], extra)
}

async function run(check: Check) {
  const report = check.summary === "bun" ? bunReport() : null
  try {
    return await runWith(check, report)
  } finally {
    report?.remove()
  }
}

// A test gate prints its counts on its result line. Each counter reads only
// the summary block at the end of the stream that its tool writes it to. When
// no block shows (a crash, or a new format), the line says so.
async function runWith(
  { label, cmd, summary }: Check,
  report: ReturnType<typeof bunReport> | null,
) {
  const proc = Bun.spawn([...cmd, ...(report?.args ?? [])], {
    stdout: "pipe",
    stderr: "pipe",
  })
  live.add(proc.pid)
  let hung = false
  const timer = setTimeout(() => {
    hung = true
    void stop(proc.pid)
  }, GATE_LIMIT_MS)
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  const code = await proc.exited
  clearTimeout(timer)
  live.delete(proc.pid)
  const count =
    summary === "bun"
      ? bunCounts(stderr)
      : summary === "playwright"
        ? playwrightCounts(stdout)
        : null
  // A test that calls process.exit(0) ends bun test with exit 0 and no
  // report. A run with no summary fails too, as a new format of bun would.
  const silent =
    report !== null && code === 0 && (!report.ran() || count === NO_COUNTS)
  const pass = code === 0 && !silent && !hung
  const note = hung
    ? ` (stopped after ${GATE_LIMIT_MS / 60_000}m: it hung)`
    : count === null
      ? ""
      : ` (${count})`
  console.log(`  ${pass ? "✅" : "🚨"} ${label}${note}`)
  const output = `${stdout}${stderr}`.trim()
  const why = hung
    ? `preflight stopped this gate after ${GATE_LIMIT_MS / 60_000}m, because no passing run takes that long`
    : silent
      ? "bun test wrote no JUnit report or no summary, so it did not reach its end: a test may have called process.exit"
      : ""
  return { label, pass, output: `${output}\n${why}`.trim() }
}

console.log("running preflight checks...")
const results = await Promise.all(parallel.map(run))
for (const check of serial) results.push(await run(check))

const failures = results.filter((r) => !r.pass)
for (const f of failures) {
  console.log(`\n----- ${f.label} -----`)
  console.log(f.output || "(no output captured)")
}
process.exit(failures.length === 0 ? 0 : 1)
