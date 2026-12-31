// The stable id of each command of the app, in the form of the ids in
// web/src/lib/keys.ts. A test and an automation find a command by its id, and
// its words can change.
export type CommandId =
  | "add-machine"
  | "close-scan"
  | "open-settings"
  | "open-testflight"
  | "pair-again"
  | "pair-link"
  | "pair-link-field"
  | "paste-link"
  | "remove-machine"
  | "scan-again"
  | "scan-code"
