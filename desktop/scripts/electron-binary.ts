// The path of the Electron binary. The electron package has no install
// script, so `bun install` downloads no binary: a job that only type-checks
// or unit-tests the shell needs none. The first command that runs Electron
// downloads it here (about 100 MB, then cached by @electron/get).

import { existsSync } from "node:fs"
import { mkdtemp, rename } from "node:fs/promises"
import { dirname, join } from "node:path"

const APP = "Electron.app"

async function run(cmd: string[], failure: string): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: "inherit", stderr: "inherit" })
  if ((await proc.exited) !== 0) throw new Error(failure)
}

/** The folder of the electron package, with its binary downloaded. */
async function electronPackage(): Promise<string> {
  const pkg = dirname(Bun.resolveSync("electron/package.json", import.meta.dir))
  if (!existsSync(join(pkg, "path.txt"))) {
    await run(
      ["bun", join(pkg, "install.js")],
      "The Electron binary did not download.",
    )
  }
  return pkg
}

/** The path of the binary in the app folder, as `Electron.app/Contents/...`. */
async function binaryPath(pkg: string): Promise<string> {
  return (await Bun.file(join(pkg, "path.txt")).text()).trim()
}

export async function electronBinary(): Promise<string> {
  const pkg = await electronPackage()
  return join(pkg, "dist", await binaryPath(pkg))
}

/**
 * The binary for the hidden check. macOS gives an app its Dock slot at the
 * start, before the main process can call `app.dock.hide()`, so each test
 * made a slot flash in the Dock. `LSUIElement` in Info.plist stops that from
 * the first moment. The mark goes on a copy, because `bun run desktop` needs
 * its Dock icon. The copy is in the electron package, so a new version of
 * Electron starts with none.
 */
export async function hiddenElectronBinary(): Promise<string> {
  if (process.platform !== "darwin") return electronBinary()
  const pkg = await electronPackage()
  const folder = join(pkg, "dist-hidden")
  if (!existsSync(folder)) {
    // A rename puts the copy in place, so a stopped run leaves no half copy.
    const stage = await mkdtemp(join(pkg, "dist-hidden-"))
    const app = join(stage, APP)
    // `-c` clones the files on APFS, so the copy takes almost no disk space.
    await run(
      ["cp", "-Rc", join(pkg, "dist", APP), app],
      "The hidden copy of Electron failed.",
    )
    await run(
      [
        "plutil",
        "-replace",
        "LSUIElement",
        "-bool",
        "true",
        join(app, "Contents", "Info.plist"),
      ],
      "The hidden copy of Electron did not take LSUIElement.",
    )
    // The edit breaks the seal of the signature, so sign the copy again.
    await run(
      ["codesign", "--force", "--sign", "-", app],
      "The hidden copy of Electron did not sign.",
    )
    await rename(stage, folder)
  }
  return join(folder, await binaryPath(pkg))
}
