// One Expo SDK takes one version of each native package. Dependabot does not
// know this: it moves React of the phone app too, and the app then stops at its
// start. No CI job builds the app, so nothing else would say it.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const read = (path: string): unknown =>
  JSON.parse(readFileSync(resolve(import.meta.dirname, "..", path), "utf8"))

test("each package of the phone app has the version that its Expo SDK takes", () => {
  const wanted = read("node_modules/expo/bundledNativeModules.json") as Record<
    string,
    string
  >
  const { dependencies } = read("phone/package.json") as {
    dependencies: Record<string, string>
  }
  const known = Object.keys(dependencies).filter((name) => name in wanted)
  expect(known).toContain("react")
  expect(known).toContain("react-native")
  const wrong = known
    .filter(
      (name) =>
        !Bun.semver.satisfies(dependencies[name] ?? "", wanted[name] ?? ""),
    )
    .map((name) => `${name} ${dependencies[name]}, Expo takes ${wanted[name]}`)
  expect(wrong).toEqual([])
})
