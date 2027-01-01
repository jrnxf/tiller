// The widget and the views of the Live Activity. Vault.swift, Door.swift and
// Counts.swift are links to the files of the app, so each has one source. The
// fonts are links to the package that the app takes them from. Tone.swift has
// the colors: the `colors` of this file would read them as Display P3.
module.exports = {
  type: "widget",
  name: "widget",
  displayName: "tiller",
  bundleIdentifier: ".widget",
  deploymentTarget: "18.0",
  frameworks: ["SwiftUI", "WidgetKit", "ActivityKit"],
  entitlements: {
    "keychain-access-groups": [
      "$(AppIdentifierPrefix)co.jrnxf.tiller.phone.shared",
    ],
  },
}
