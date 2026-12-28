// Builds the runner binary (runner issue 07, item 2): one executable for
// each target, with `bun build --compile`. The desktop app carries the Mac
// binary of its CPU, and the shell copies it to `bin/tiller-runner` in the
// data folder. A Linux binary runs on a machine that the Mac app adds over
// SSH (runner spec 5.18). It needs glibc: a musl system such as Alpine is
// out of scope.
//
//   bun scripts/build-runner.ts [--out dist/runner]
//     [--target arm64|x64|linux-x64|linux-arm64]... [--build <id>] [--sums]
//
// `arm64` and `x64` are the Mac targets. With no `--target`, it builds both
// Mac targets. `--build` names the build in the log of the runner. It
// defaults to the commit of the checkout.
// `--target` may repeat. `--sums` also writes `SHA256SUMS` in the out
// folder, in the format of `sha256sum`, for the release (runner issue 35).
//
// The Agent SDK finds its Claude Code CLI with `require.resolve`, which
// fails inside a compiled binary: measured on 2026-12-20, the binary threw
// "Native CLI binary for darwin-arm64 not found". So each binary embeds the
// CLI of the SDK's package for its own OS and CPU (the SDK's README,
// "Compiled binaries"), and `runner/main.ts` extracts it at start. A
// package that `bun install` skipped for this machine comes from the npm
// registry, checked against the integrity hash of `bun.lock`.
//
// The embed is zstd-compressed, as the vendor ships the same CLI
// (`claude.zst`). Level 19 gives the vendor's size: 125 MiB for the 366 MiB
// arm64 CLI, so the binary is 196 MiB, not 438 MiB. The compress takes
// about 86s for each CPU, so the build keeps it in
// `node_modules/.cache/tiller-runner-cli/`, by the hash of the CLI.
//
// Each binary also embeds the production build of `web/`, which the runner
// serves at its door (no server spec 5.4). The build runs once for all
// targets. One archive, `web.tar`, holds the Brotli copy of each file, or the
// plain file where the build made no copy: 0.9 MB, not 3.7 MB.
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { WEB_ARCHIVE } from "../runner/server/door-page"

type Os = "darwin" | "linux"
type Cpu = "arm64" | "x64"

/** The targets with no OS name are the Mac ones, as the desktop pack asks. */
const targets: Record<string, { os: Os; cpu: Cpu }> = {
  arm64: { os: "darwin", cpu: "arm64" },
  x64: { os: "darwin", cpu: "x64" },
  "linux-x64": { os: "linux", cpu: "x64" },
  "linux-arm64": { os: "linux", cpu: "arm64" },
}

const root = resolve(import.meta.dir, "..")

/** The commit of the checkout, or "dev". */
async function commit(): Promise<string> {
  const run = Bun.spawn(["git", "rev-parse", "--short=12", "HEAD"], {
    cwd: root,
    stdout: "pipe",
    stderr: "ignore",
  })
  const out = (await new Response(run.stdout).text()).trim()
  return (await run.exited) === 0 && out !== "" ? out : "dev"
}

/**
 * The name and the version of the CLI package of one OS and CPU, from
 * bun.lock. On Linux it is the glibc package.
 */
function cliPackage(
  os: Os,
  cpu: Cpu,
): {
  name: string
  version: string
  sha512: string
} {
  const name = `@anthropic-ai/claude-agent-sdk-${os}-${cpu}`
  const lock = readFileSync(join(root, "bun.lock"), "utf8")
  const line = lock
    .split("\n")
    .find((one) => one.trimStart().startsWith(`"${name}": [`))
  const match = line?.match(/@([0-9][^"]*)".*"sha512-([^"]+)"/)
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error(`bun.lock has no entry for ${name}.`)
  }
  return { name, version: match[1], sha512: match[2] }
}

/**
 * The path of the Claude Code CLI for one OS and CPU: the installed
 * package, or a copy from the registry with the hash of bun.lock.
 */
async function cliFile(os: Os, cpu: Cpu, scratch: string): Promise<string> {
  const installed = join(
    root,
    "node_modules",
    "@anthropic-ai",
    `claude-agent-sdk-${os}-${cpu}`,
    "claude",
  )
  if (existsSync(installed)) return installed
  const { name, version, sha512 } = cliPackage(os, cpu)
  const base = name.split("/")[1] ?? name
  const url = `https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const got = createHash("sha512").update(bytes).digest("base64")
  if (got !== sha512) {
    throw new Error(`${url} does not match the hash of bun.lock.`)
  }
  const folder = join(scratch, `${os}-${cpu}`)
  mkdirSync(folder, { recursive: true })
  const tarball = join(folder, "package.tgz")
  await Bun.write(tarball, bytes)
  const tar = Bun.spawn(["tar", "-xzf", tarball, "-C", folder], {
    stderr: "pipe",
  })
  if ((await tar.exited) !== 0) {
    throw new Error(`tar failed: ${await new Response(tar.stderr).text()}`)
  }
  return join(folder, "package", "claude")
}

/** The zstd level of the embed: the vendor's `claude.zst` has its size. */
const zstdLevel = 19

/**
 * The CLI zstd-compressed, as a file named `claude.zst` (the name of the
 * embed), with the SHA-256 and the size of the plain CLI.
 */
async function compressedCli(
  cli: string,
): Promise<{ file: string; sha256: string; size: number }> {
  const plain = await Bun.file(cli).bytes()
  const sha256 = createHash("sha256").update(plain).digest("hex")
  const folder = join(
    root,
    "node_modules",
    ".cache",
    "tiller-runner-cli",
    `${sha256}-${zstdLevel}`,
  )
  const file = join(folder, "claude.zst")
  // A cached file that a disk error or a hand edit changed would make a
  // binary that fails at each start, so the build checks it (about 0.5s).
  if (existsSync(file)) {
    let hash = ""
    try {
      const unpacked = await Bun.zstdDecompress(await Bun.file(file).bytes())
      hash = createHash("sha256").update(unpacked).digest("hex")
    } catch {
      // A damaged file does not decompress: it counts as a mismatch.
    }
    if (hash !== sha256) rmSync(file, { force: true })
  }
  if (!existsSync(file)) {
    mkdirSync(folder, { recursive: true })
    const packed = await Bun.zstdCompress(plain, { level: zstdLevel })
    const temp = `${file}.${process.pid}.tmp`
    await Bun.write(temp, packed)
    renameSync(temp, file)
  }
  return { file, sha256, size: plain.length }
}

let web: Promise<Map<string, Uint8Array>> | null = null

/** The files of the production build of `web/`, one build for all targets. */
function webFiles(): Promise<Map<string, Uint8Array>> {
  web ??= buildWeb()
  return web
}

async function buildWeb(): Promise<Map<string, Uint8Array>> {
  const run = Bun.spawn([process.execPath, "run", "build"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [status, out, err] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ])
  if (status !== 0) {
    throw new Error(`The web build failed (${status}): ${out}${err}`)
  }
  const dist = join(root, "web", "dist")
  const names = new Set(await Array.fromAsync(new Bun.Glob("**/*").scan(dist)))
  const files = new Map<string, Uint8Array>()
  for (const name of [...names].toSorted()) {
    if (name.endsWith(".gz") || names.has(`${name}.br`)) continue
    files.set(name, await Bun.file(join(dist, name)).bytes())
  }
  return files
}

/** Builds one binary, for macOS unless `os` says Linux. It gives back its path. */
export async function buildRunner(options: {
  out: string
  os?: Os
  cpu: Cpu
  build: string
}): Promise<string> {
  const os = options.os ?? "darwin"
  const file = join(options.out, `tiller-runner-${os}-${options.cpu}`)
  const scratch = mkdtempSync(join(tmpdir(), "runner-build-"))
  try {
    const [cli, page] = await Promise.all([
      cliFile(os, options.cpu, scratch),
      webFiles(),
    ])
    // The name of the archive is how the runner finds it
    // (`runner/server/door-page.ts`).
    await Bun.write(
      join(scratch, WEB_ARCHIVE),
      new Bun.Archive(Object.fromEntries(page)),
    )
    return await compile(file, { ...options, os }, cli, scratch)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function compile(
  file: string,
  options: { os: Os; cpu: Cpu; build: string },
  cli: string,
  scratch: string,
): Promise<string> {
  const packed = await compressedCli(cli)
  // The version orders runners: an older one never starts on a store that a
  // newer one served (runner spec 5.19). The build is only logged.
  const { version } = (await Bun.file(join(root, "package.json")).json()) as {
    version: string
  }
  const run = Bun.spawn(
    [
      process.execPath,
      "build",
      join(root, "runner", "main.ts"),
      "--compile",
      `--target=bun-${options.os}-${options.cpu}`,
      `--outfile=${file}`,
      `--define=RUNNER_BUILD=${JSON.stringify(options.build)}`,
      `--define=RUNNER_VERSION=${JSON.stringify(version)}`,
      `--define=RUNNER_CLI_SHA256=${JSON.stringify(packed.sha256)}`,
      `--define=RUNNER_CLI_SIZE=${packed.size}`,
      `--asset=${packed.file}`,
      `--asset=${join(scratch, WEB_ARCHIVE)}`,
    ],
    // `--compile` leaves a copy of the Bun runtime (`.<hash>.bun-build`) in
    // its working folder, so it runs in the scratch folder.
    { cwd: scratch, stdout: "pipe", stderr: "pipe" },
  )
  const [status, err] = await Promise.all([
    run.exited,
    new Response(run.stderr).text(),
  ])
  if (status !== 0) {
    throw new Error(`bun build of the runner failed (${status}): ${err}`)
  }
  return file
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: "string", default: join(root, "dist", "runner") },
      target: { type: "string", multiple: true },
      build: { type: "string" },
      sums: { type: "boolean", default: false },
    },
  })
  // A target named twice builds once: two builds would write one file.
  const names = [...new Set(values.target ?? ["arm64", "x64"])]
  const chosen = names.map((name) => {
    const target = targets[name]
    if (target === undefined) {
      throw new Error(
        `--target is one of ${Object.keys(targets).join(", ")}, not ${name}.`,
      )
    }
    return target
  })
  const build = values.build ?? (await commit())
  const out = resolve(values.out)
  // The targets build at the same time: each compress and each
  // `bun build --compile` keeps one core busy, and each target has its own
  // CLI, cache folder and scratch folder. The paths print in target order.
  const files = await Promise.all(
    chosen.map(({ os, cpu }) => buildRunner({ out, os, cpu, build })),
  )
  for (const file of files) console.log(file)
  if (values.sums) {
    // One file at a time: each binary is about 200 MiB.
    let sums = ""
    for (const file of files) {
      const bytes = await Bun.file(file).bytes()
      const hash = createHash("sha256").update(bytes).digest("hex")
      sums += `${hash}  ${basename(file)}\n`
    }
    await Bun.write(join(out, "SHA256SUMS"), sums)
    console.log(join(out, "SHA256SUMS"))
  }
}
