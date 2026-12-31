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
