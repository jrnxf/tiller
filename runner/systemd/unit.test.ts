// The systemd user unit of the runner (runner spec 5.18), with a fake
// systemctl and a fake socket, in a temporary home folder.
import { afterAll, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeUserUnit, UNIT_NAME } from "./unit"

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function setup(home: string, env: Record<string, string> = {}) {
  const bundled = join(home, "download", "tiller-runner")
  mkdirSync(join(home, "download"), { recursive: true })
  writeFileSync(bundled, "#!/bin/sh\n")
  const calls: string[] = []
  const unit = makeUserUnit({
    bundled,
    home,
    env,
    systemctl: async (args) => {
      calls.push(args.join(" "))
      return 0
    },
    read: async () => "no\n",
    link: {
      info: async () => true,
      threads: async () => [],
      follow: async () => null,
    },
  })
  return { unit, calls }
}

function tempHome(name: string): string {
  const root = mkdtempSync(join(tmpdir(), "runner-unit-"))
  roots.push(root)
  // The unit names the real path: on macOS, the temp folder is behind a link.
  const home = join(realpathSync(root), name)
  mkdirSync(home)
  return home
}

test("a home folder with a space or a % starts the runner, and the unit holds only its two folders", async () => {
  // Bug: a path with a space splits ExecStart in two words, a % reads as a
  // specifier, and the runner never starts; or an Environment= line puts a
  // value of the Mac, such as its PATH, in the remote.
  const home = tempHome("the owner %h")
  const { unit } = setup(home)

  expect(await unit.install()).toBe("up")

  const text = readFileSync(unit.unitPath, "utf8")
  const base = `${join(home, "..")}/the owner %%h`
  expect(text).toContain(
    `ExecStart="${base}/.local/share/tiller/runner/bin/tiller-runner"\n`,
  )
  expect(text.match(/^Environment=.*$/gm)).toEqual([
    `Environment="TILLER_RUNNER_DATA=${base}/.local/share/tiller/runner"`,
    `Environment="TILLER_RUNNER_LOGS=${base}/.local/state/tiller/logs"`,
  ])
})

test("a path with a $, a quote, a backslash or a line separator fails with a clear error before the unit", async () => {
  // Bug: systemd refuses a quote or a backslash in the program path, and it
  // does not expand a $ there, so the runner never starts, and the error
  // blames the user manager. A line separator breaks the read-back of the folders.
  for (const name of ["a$b", 'a"b', "a\\b", "a'b", "a\u2028b"]) {
    const { unit, calls } = setup(tempHome(name))

    await expect(unit.install()).rejects.toThrow(
      /a systemd unit cannot hold it/,
    )
    expect(existsSync(unit.unitPath)).toBe(false)
    expect(calls).toEqual([])
  }
})

test("a refused install with a linked data path leaves no new folder", async () => {
  // Bug: the install made the data folder before it checked the real path,
  // so a link to a folder that a unit cannot hold left an empty folder.
  const home = tempHome("linked")
  const target = join(home, 'a"b')
  mkdirSync(target)
  symlinkSync(target, join(home, "link"))
  const { unit, calls } = setup(home, {
    TILLER_RUNNER_DATA: join(home, "link", "data"),
  })

  await expect(unit.install()).rejects.toThrow(/a systemd unit cannot hold it/)
  expect(readdirSync(target)).toEqual([])
  expect(calls).toEqual([])

  // A data folder that was there before keeps what it holds.
  mkdirSync(join(target, "data"))
  writeFileSync(join(target, "data", "kept"), "")
  await expect(unit.install()).rejects.toThrow(/a systemd unit cannot hold it/)
  expect(readdirSync(join(target, "data"))).toEqual(["kept"])
})

test("a refused install removes no folder above the first one it made", async () => {
  const home = tempHome("nested")
  const target = join(home, 'a"b')
  mkdirSync(join(target, "inner"), { recursive: true })
  symlinkSync(target, join(home, "link"))
  const { unit } = setup(home, {
    TILLER_RUNNER_DATA: join(home, "link", "inner", "new", "data"),
  })
  await expect(unit.install()).rejects.toThrow(/a systemd unit cannot hold it/)
  expect(readdirSync(join(target, "inner"))).toEqual([])
})

test("a bad logs path tells the owner to set TILLER_RUNNER_LOGS", async () => {
  // Bug: the refusal always said "Set TILLER_RUNNER_DATA", also for the
  // logs path, so the owner set the wrong variable and failed again.
  const home = tempHome("logs")
  const { unit } = setup(home, { TILLER_RUNNER_LOGS: join(home, 'l"x') })

  await expect(unit.install()).rejects.toThrow(/Set TILLER_RUNNER_LOGS to/)
})

test("status and a second install from a shell with another XDG_DATA_HOME use the folders of the unit", async () => {
  // Bug: the runner under systemd gets the environment of the user
  // manager, so a status from another shell polls a socket where no runner
  // is, and a second install moves the runner to an empty store.
  const home = tempHome("user")
  await setup(home, { XDG_DATA_HOME: join(home, "data") }).unit.install()
  const { unit } = setup(home)

  const data = join(home, "data", "tiller", "runner")
  expect((await unit.status()).socket).toBe(join(data, "runner.sock"))
  await unit.install()
  expect(readFileSync(unit.unitPath, "utf8")).toContain(
    `Environment="TILLER_RUNNER_DATA=${data}"`,
  )
})

test("a second install leaves one unit and restarts the runner on the new binary", async () => {
  // Bug: a second add of the same host starts a second runner on the same
  // data folder, or leaves the old binary running.
  const home = tempHome("user")
  const { unit, calls } = setup(home)

  await unit.install()
  await unit.install()

  expect(readdirSync(join(unit.unitPath, ".."))).toEqual([UNIT_NAME])
  expect(calls).toEqual([
    "daemon-reload",
    `enable ${UNIT_NAME}`,
    `restart ${UNIT_NAME}`,
    "daemon-reload",
    `enable ${UNIT_NAME}`,
    `restart ${UNIT_NAME}`,
  ])
})
