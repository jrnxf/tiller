// The door of the launch agent for the desktop shell (desktop shell spec
// 5.6, issue 15). The main process of Electron imports it as
// `@jrnxf/tiller/runner/launchd`, a path of desktop/tsconfig.json, and the
// desktop wall of the lint plugin lets only this door of runner/ through.
// Each file behind it uses only `node:` modules and the constants of
// `@jrnxf/tiller/chat/protocol`, so it runs in that process with no other
// part of the runner.
export {
  FilesLeftError,
  makeLaunchAgent,
  type AgentStatus,
  type LaunchAgent,
  type LaunchAgentOptions,
  type RemovedFlag,
  type UpdatePhase,
  type UpdateResult,
} from "./agent"
export { LOG_FILE } from "./log"
export { defaultLogFolder } from "./paths"
export { STOP_WAIT_MS } from "../remote/limits"
