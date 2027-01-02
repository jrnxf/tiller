// The web servers that run in the folder of a thread (thread protocol 5.33).
//
// A server belongs to the folder that it runs in, not to the process that
// started it. A dev server outlives its shell and its agent, and then no
// parent says who started it (its parent is process 1). Its working folder
// stays, also for a server that the owner started in an own terminal. The
// limits: a server in a container listens as the container program, and a
// server that an agent starts in another folder is not of this thread.
//
// Measured on a Mac with 1,000 processes: `lsof` for the ports 34ms, `lsof`
// for the folders 17ms and `ps` 31ms. Nothing runs until a card asks.
import { readdir, readFile, readlink, realpath } from "node:fs/promises"
import { basename } from "node:path"

import { outputOf } from "./output"
import { systemTool } from "./tools"

import type { ThreadServer } from "@jrnxf/tiller/chat/protocol"

/** A process that listens on a port that this machine can open. */
type Listener = { pid: number; port: number; host: "127.0.0.1" | "[::1]" }
/** `group`: the process group, one for each command of a shell. */
type Started = { parent: number; group: number; command: string }

const TOOL_LIMIT_MS = 5_000
/** Each command line of a machine with some thousand processes. */
const TOOL_TEXT_MAX = 16 * 1024 * 1024
const PROBE_LIMIT_MS = 1_000
/** A scan serves each card that asks in this time. */
const SCAN_KEPT_MS = 2_000
/** A port with no web page is asked again after this time: a server starts. */
const NO_PAGE_KEPT_MS = 15_000
const COMMAND_MAX = 120

/**
 * What a system tool says. `lsof` also ends with 1 when it found some. With no
 * UTF-8 locale, as launchd starts the runner, it writes "é" as `\xc3\xa9`.
 */
async function output(name: string, args: string[]): Promise<string> {
  const limits = {
    limitMs: TOOL_LIMIT_MS,
    max: TOOL_TEXT_MAX,
    env: { ...process.env, LC_ALL: "C.UTF-8" },
  }
  return (await outputOf(systemTool(name), args, limits))?.text ?? ""
}

const LOOPBACK: Readonly<Record<string, Listener["host"]>> = {
  "*": "127.0.0.1",
  "0.0.0.0": "127.0.0.1",
  "127.0.0.1": "127.0.0.1",
  "[::]": "[::1]",
  "[::1]": "[::1]",
}

/** The listeners of `lsof -F pn`, one for each process and port. */
export function parseLsof(text: string): Listener[] {
  const found = new Map<string, Listener>()
  let pid = 0
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1))
    if (!line.startsWith("n")) continue
    const colon = line.lastIndexOf(":")
    const host = LOOPBACK[line.slice(1, colon)]
    const port = Number(line.slice(colon + 1))
    const key = `${pid}:${port}`
    if (host === undefined || !Number.isInteger(port) || found.has(key))
      continue
    found.set(key, { pid, port, host })
  }
  return [...found.values()]
}

/**
 * The listening sockets of `/proc/net/tcp` or `tcp6`, by inode. Each word of
 * an address has its bytes in reverse.
 */
export function parseProcTcp(text: string): Map<string, Omit<Listener, "pid">> {
  const hosts: Readonly<Record<string, Listener["host"]>> = {
    "00000000": "127.0.0.1",
    "0100007F": "127.0.0.1",
    ["0".repeat(32)]: "[::1]",
    [`${"0".repeat(24)}01000000`]: "[::1]",
  }
  const found = new Map<string, Omit<Listener, "pid">>()
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/)
    const [address = "", port = ""] = (fields[1] ?? "").split(":")
    const host = hosts[address.toUpperCase()]
    const inode = fields[9]
    // 0A is LISTEN.
    if (fields[3] !== "0A" || host === undefined || inode === undefined)
      continue
    found.set(inode, { port: Number.parseInt(port, 16), host })
  }
  return found
}

/** The listeners of Linux. `lsof` and `ss` do not come with every system. */
async function procListeners(): Promise<Listener[]> {
  const sockets = new Map<string, Omit<Listener, "pid">>()
  for (const name of ["tcp", "tcp6"]) {
    const text = await readFile(`/proc/net/${name}`, "utf8").catch(() => "")
    for (const [inode, at] of parseProcTcp(text)) sockets.set(inode, at)
  }
  if (sockets.size === 0) return []
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name))
  const found = await Promise.all(
    pids.map(async (pid): Promise<Listener[]> => {
      try {
        const files = await readdir(`/proc/${pid}/fd`)
        const links = await Promise.all(
          files.map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")),
        )
        const own = new Map<number, Listener>()
        for (const link of links) {
          const at = sockets.get(/^socket:\[(\d+)\]$/.exec(link)?.[1] ?? "")
          if (at !== undefined && !own.has(at.port))
            own.set(at.port, { pid: Number(pid), ...at })
        }
        return [...own.values()]
      } catch {
        // The process ended, or it is of another user.
        return []
      }
    }),
  )
  return found.flat()
}

/** The working folder of each process. */
async function foldersOf(pids: number[]): Promise<Map<number, string>> {
  const folders = new Map<number, string>()
  if (pids.length === 0) return folders
  if (process.platform === "linux") {
    await Promise.all(
      pids.map(async (pid) => {
        const folder = await readlink(`/proc/${pid}/cwd`).catch(() => null)
        if (folder !== null) folders.set(pid, folder)
      }),
    )
    return folders
  }
  const args = ["-nP", "-w", "-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"]
  const text = await output("lsof", args)
  let pid = 0
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1))
    if (line.startsWith("n")) folders.set(pid, line.slice(1))
  }
  return folders
}

async function processes(): Promise<Map<number, Started>> {
  const text = await output("ps", [
    "-A",
    "-ww",
    "-o",
    "pid=,ppid=,pgid=,command=",
  ])
  const found = new Map<number, Started>()
  for (const line of text.split("\n")) {
    const [, pid, parent, group, command] =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? []
    if (command !== undefined)
      found.set(Number(pid), {
        parent: Number(parent),
        group: Number(group),
        command,
      })
  }
  return found
}

const SHELL = /^-?(?:ba|z|da|fi)?sh$/
const AGENT = /^(?:claude|codex)$/
const INTERPRETER = /^(?:node|bun|deno)$/
/** A program that starts the command of a script of the project. */
const SCRIPT_RUNNER = /^(?:npm|npx|pnpm|pnpx|yarn|bun|bunx|make|just|turbo)$/

/**
 * A command as the owner types it: no folder before a program, and no
 * interpreter before a program of `node_modules` or a package manager.
 */
export function shortCommand(command: string): string {
  let words = command.trim().split(/\s+/)
  const script = words[1]
  if (
    INTERPRETER.test(basename(words[0] ?? "")) &&
    script?.includes("/") === true &&
    (/\/(?:node_modules|bin)\//.test(script) ||
      SCRIPT_RUNNER.test(basename(script).replace(/\.c?js$/, "")))
  ) {
    words = words.slice(1)
  }
  const [program = "", ...rest] = words
  const name = basename(program).replace(/\.[cm]?js$/, "")
  const text = [name, ...rest].join(" ")
  return text.length > COMMAND_MAX ? `${text.slice(0, COMMAND_MAX - 1)}…` : text
}

/**
 * What started a server: "bun run dev", and not the "vite" that it ran. It
 * goes up from the listener to the first program that runs scripts, and on
 * while the next one runs scripts too. A tool that listens in a child of its
 * own is between them: it counts while it is in the process group of the
 * listener, and it is the answer when no script started it. It stops at an
 * agent, and at the runner, which a terminal of the app has as a parent.
 */
export function startCommand(
  pid: number,
  all: ReadonlyMap<number, Started>,
): string | undefined {
  const listener = all.get(pid)
  if (listener === undefined) return undefined
  let own = listener
  let script = false
  let at: Started | undefined = listener
  for (let depth = 0; depth < 16; depth += 1) {
    at = all.get(at.parent)
    if (at === undefined || at === all.get(process.pid)) break
    const program = basename(at.command.split(/\s+/, 1)[0] ?? "")
    if (SHELL.test(program)) continue
    const name = shortCommand(at.command).split(" ", 1)[0] ?? ""
    if (AGENT.test(name)) break
    if (SCRIPT_RUNNER.test(name)) script = true
    else if (script || at.group !== listener.group) break
    own = at
  }
  return shortCommand(own.command)
}

/** Whether the port answers with a page that a browser can show. */
async function pageAt(listener: Listener): Promise<"http" | "https" | null> {
  for (const scheme of ["http", "https"] as const) {
    try {
      const response = await fetch(
        `${scheme}://${listener.host}:${listener.port}/`,
        {
          headers: { Accept: "text/html" },
          redirect: "manual",
          signal: AbortSignal.timeout(PROBE_LIMIT_MS),
          // A dev server signs its own certificate. Nothing is sent to it.
          tls: { rejectUnauthorized: false },
        },
      )
      void response.body?.cancel()
      const type = response.headers.get("Content-Type") ?? ""
      if (response.status < 400 || /^text\/html\b/i.test(type)) return scheme
    } catch (error) {
      // An https server refuses plain http at once, so a port that says
      // nothing is not asked again.
      if (error instanceof Error && error.name === "TimeoutError") return null
    }
  }
  return null
}

const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`)

export type Servers = {
  /**
   * The servers that run in `folder`, by port. `others` are the folders of
   * all threads: a worktree inside a checkout keeps its own servers.
   */
  in(folder: string, others: Iterable<string>): Promise<ThreadServer[]>
}

export function openServers(): Servers {
  type Found = Listener & { folder: string }
  let scan: { at: number; found: Promise<Found[]> } | null = null
  const pages = new Map<
    string,
    { at: number; page: Promise<"http" | "https" | null> }
  >()

  async function listen(): Promise<Found[]> {
    const listeners =
      process.platform === "linux"
        ? await procListeners()
        : parseLsof(
            await output("lsof", [
              "-nP",
              "-w",
              "-iTCP",
              "-sTCP:LISTEN",
              "-Fpn",
            ]),
          )
    const own = listeners.filter(({ pid }) => pid !== process.pid)
    const folders = await foldersOf([...new Set(own.map(({ pid }) => pid))])
    const live = new Set(own.map(({ pid, port }) => `${pid}:${port}`))
    for (const key of pages.keys()) if (!live.has(key)) pages.delete(key)
    return own.flatMap((one) => {
      const folder = folders.get(one.pid)
      return folder === undefined ? [] : [{ ...one, folder }]
    })
  }

  async function page(listener: Listener) {
    const key = `${listener.pid}:${listener.port}`
    const kept = pages.get(key)
    if (
      kept !== undefined &&
      (Date.now() - kept.at < NO_PAGE_KEPT_MS || (await kept.page) !== null)
    )
      return kept.page
    const next = pageAt(listener)
    pages.set(key, { at: Date.now(), page: next })
    return next
  }

  return {
    async in(folder, others) {
      const real = await realpath(folder).catch(() => null)
      if (real === null) return []
      if (scan === null || Date.now() - scan.at > SCAN_KEPT_MS) {
        scan = { at: Date.now(), found: listen() }
      }
      const here = (await scan.found).filter((one) => inside(one.folder, real))
      if (here.length === 0) return []
      const nested = (
        await Promise.all(
          [...new Set(others)].map((each) => realpath(each).catch(() => null)),
        )
      ).filter((each) => each !== null && each !== real && inside(each, real))
      const own = here.filter(
        (one) =>
          !nested.some((each) => each !== null && inside(one.folder, each)),
      )
      const found = await Promise.all(
        own.map(async (one) => ({ one, scheme: await page(one) })),
      )
      const web = found.filter(({ scheme }) => scheme !== null)
      if (web.length === 0) return []
      const all = await processes()
      const byPort = new Map<number, ThreadServer>()
      for (const { one, scheme } of web) {
        if (byPort.has(one.port)) continue
        const command = startCommand(one.pid, all)
        byPort.set(one.port, {
          port: one.port,
          ...(scheme === "https" ? { https: true } : {}),
          ...(command === undefined ? {} : { command }),
        })
      }
      return [...byPort.values()].toSorted((a, b) => a.port - b.port)
    },
  }
}
