import { ICON_MAX_BYTES } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { rankIconPaths, readIcon } from "./icon"

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "repository-icon-"))
  folders.push(folder)
  return folder
}

function write(folder: string, path: string, text: string) {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}

function git(folder: string, ...args: string[]) {
  const done = spawnSync("git", ["-C", folder, ...args])
  if (done.status !== 0) throw new Error(done.stderr.toString())
}

const svg = (name: string) => `<svg><title>${name}</title></svg>`

const iconOf = async (folder: string) => {
  const icon = await readIcon(folder)
  return icon && [icon.path, new TextDecoder().decode(icon.bytes)]
}

// The bug: a repository that keeps its favicon where its build reads it
// (web/public, site/src, crates/<name>/www) shows two letters, not its icon.
// The trees are cut from real repositories of the service.
test("a favicon outside the root folders is the mark of the repository", () => {
  const cases: [string[], string | undefined][] = [
    [
      [
        "assets/icon.svg",
        "docs/images/logo.svg",
        "web/icons/app-icon.svg",
        "web/public/favicon.svg",
      ],
      "web/public/favicon.svg",
    ],
    [["admin/public/favicon.svg", "public/favicon.svg"], "public/favicon.svg"],
    [
      ["assets/logo/vxr-app-icon.svg", "crates/vxr-web/www/favicon.svg"],
      "crates/vxr-web/www/favicon.svg",
    ],
    [["src/app.ts", "docs/images/logo.svg"], "docs/images/logo.svg"],
    // An SVG is sharp at each size, so it wins over a PNG or an ICO.
    [["favicon.ico", "docs/logo.svg"], "docs/logo.svg"],
    [["logo.png", "web/public/favicon.ico"], "web/public/favicon.ico"],
    [["node_modules/x/favicon.svg", "tests/fixtures/icon.svg"], undefined],
  ]
  for (const [paths, icon] of cases) expect(rankIconPaths(paths)[0]).toBe(icon)
})

// The bugs: a thread in a folder below the top of its checkout has no icon, a
// file that git does not track leaves the Mac, and a file over the limit
// hides the next one.
test("the icon is the best tracked file that fits, from any folder of the checkout", async () => {
  const top = tempFolder()
  git(top, "init", "--quiet")
  write(top, "logo.svg", svg("logo"))
  write(top, "app/src/main.ts", "")
  git(top, "add", ".")
  write(top, "icon.svg", svg("not tracked"))
  expect(await iconOf(join(top, "app/src"))).toEqual(["logo.svg", svg("logo")])

  write(top, "web/public/favicon.svg", svg("favicon"))
  git(top, "add", "web")
  expect(await iconOf(top)).toEqual(["web/public/favicon.svg", svg("favicon")])

  const large = svg("large").padEnd(ICON_MAX_BYTES + 1)
  write(top, "web/public/favicon.svg", large)
  expect(await iconOf(top)).toEqual(["logo.svg", svg("logo")])

  // No checkout is not the same as no icon: the last mark stays then.
  await expect(readIcon(tempFolder())).rejects.toThrow()
})

// The bug: an icon file that links to a file outside the repository, or to a
// file that git does not track, leaves the Mac.
test("an icon file that links out of the repository leaves the Mac", async () => {
  const outside = tempFolder()
  write(outside, "favicon.svg", svg("private"))
  const top = tempFolder()
  git(top, "init", "--quiet")
  write(top, "secret.svg", svg("not tracked"))
  symlinkSync(join(outside, "favicon.svg"), join(top, "favicon.svg"))
  symlinkSync("secret.svg", join(top, "icon.svg"))
  git(top, "add", "favicon.svg", "icon.svg")
  // A tracked folder that became a link after the commit.
  write(top, "public/favicon.svg", svg("tracked"))
  git(top, "add", "public")
  rmSync(join(top, "public"), { recursive: true })
  symlinkSync(outside, join(top, "public"))
  expect(await iconOf(top)).toBeNull()

  // A link to a tracked file of the same repository still counts.
  git(top, "add", "secret.svg")
  expect(await iconOf(top)).toEqual(["icon.svg", svg("not tracked")])
})

// The bug: a repository whose only icon is a PNG or an ICO shows two letters.
// And: a page with the name of an icon leaves the Mac as an image.
test("a PNG or an ICO is an icon by its bytes, not by its name", async () => {
  const typeOf = async (name: string, bytes: string | number[]) => {
    const top = tempFolder()
    git(top, "init", "--quiet")
    writeFileSync(
      join(top, name),
      typeof bytes === "string" ? bytes : new Uint8Array(bytes),
    )
    git(top, "add", ".")
    return (await readIcon(top))?.type
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]
  expect(await typeOf("favicon.png", png)).toBe("image/png")
  expect(await typeOf("favicon.ico", [0, 0, 1, 0, 1])).toBe("image/x-icon")
  // Many sites serve a PNG under the name of an ICO.
  expect(await typeOf("favicon.ico", png)).toBe("image/png")
  expect(await typeOf("favicon.png", "<html></html>")).toBeUndefined()
})
