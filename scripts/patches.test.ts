// Bun applies a patch in patches/ (the chat scroller) only to the version in
// its key. A bump drops it with a warning, and install exits 0, so the thread
// view snaps back to the end again when the owner scrolls up during a reply.
// The other patch (expo-sqlite) takes about 1s off each start of the phone app.
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const read = (path: string) => readFileSync(resolve(root, path), "utf8")
type Manifest = {
  version: string
  patchedDependencies?: Record<string, string>
}
const manifest = (path: string) => JSON.parse(read(path)) as Manifest
const patches = Object.entries(
  manifest("package.json").patchedDependencies ?? {},
)
const lock = read("bun.lock")

test("each patch is for the installed version and stays in the lock", () => {
  // Change the key here when you re-make a patch.
  const keys = patches.map(([key]) => key)
  expect(keys).toContain("@shadcn/react@0.3.1")
  expect(keys).toContain("expo-sqlite@58.0.20")
  for (const [key, file] of patches) {
    const at = key.lastIndexOf("@")
    const { version } = manifest(
      `node_modules/${key.slice(0, at)}/package.json`,
    )
    const fix = `re-make the patch with \`bun patch\` for the new version, or delete it if upstream fixed it`
    expect(version, `${key} is not installed: ${fix}`).toBe(key.slice(at + 1))
    expect(existsSync(resolve(root, file)), `${file} exists`).toBe(true)
    const locked = lock.includes(`"${key}": "${file}"`)
    expect(locked, `bun.lock drops ${key}: ${fix}`).toBe(true)
  }
})
