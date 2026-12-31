const fs = require("node:fs")
const path = require("node:path")

const { getDefaultConfig } = require("expo/metro-config")

const root = path.join(__dirname, "..")
const { name: packageName, exports: doors } = require("../package.json")

const config = getDefaultConfig(__dirname)

// Expo watches only the workspaces. Without this, an edit in a shared folder
// shows only after a restart of Metro.
config.watchFolders = [
  ...config.watchFolders,
  path.join(root, "chat"),
  path.join(root, "shared"),
]

// The page of a diagram takes the script of Mermaid as text, so the script goes
// into the app as a file and not as code. Metro knows a file by the end of its
// name only, and `.js` is code.
const generated = path.join(__dirname, "src", "thread", "generated")
fs.mkdirSync(generated, { recursive: true })
fs.copyFileSync(
  path.join(
    path.dirname(require.resolve("mermaid/package.json")),
    "dist/mermaid.min.js",
  ),
  path.join(generated, "mermaid.txt"),
)
config.resolver.assetExts = [...config.resolver.assetExts, "txt"]

config.resolver.resolveRequest = (context, name, platform) => {
  // Metro does not resolve a package by its own name, so the chat doors of the
  // root package resolve from its `exports`.
  if (name.startsWith(`${packageName}/`)) {
    const door = doors[`.${name.slice(packageName.length)}`]
    if (door) {
      return {
        type: "sourceFile",
        filePath: path.join(root, door["tiller-source"]),
      }
    }
  }
  if (name.startsWith("@shared/")) {
    const file = path.join(root, "shared", `${name.slice("@shared/".length)}`)
    return context.resolveRequest(context, file, platform)
  }
  // One React: the renderer of React Native takes only its own version, and
  // the root has the version of the web app.
  const ours = name === "react" || name.startsWith("react/")
  return context.resolveRequest(
    ours
      ? { ...context, originModulePath: path.join(__dirname, "package.json") }
      : context,
    name,
    platform,
  )
}

module.exports = config
