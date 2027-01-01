// The extension that opens the text of an alert before iOS shows it. Vault.swift
// and AlertBox.swift are links to the files of the app, so each has one source.
module.exports = {
  type: "notification-service",
  name: "notify",
  bundleIdentifier: ".notify",
  deploymentTarget: "18.0",
  entitlements: {
    "keychain-access-groups": [
      "$(AppIdentifierPrefix)co.jrnxf.tiller.phone.shared",
    ],
  },
}
