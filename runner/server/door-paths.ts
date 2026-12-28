// What a paired device may reach through the door of the runner (no server
// spec 5.3). The door answers 404 to each path that no line of `DOOR_PATHS`
// names, so a new path of the socket stays closed until a task adds its line
// here. The terminals, the pairings, the removal of a device, the settings of
// the runner, the door itself, the hub and the repositories have no line on
// purpose.
import { DOOR_CHECK_PATH } from "./door-check"

import type { Command } from "@jrnxf/tiller/chat/protocol"

export type DoorPath = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  /**
   * The exact path. `:id` takes one part of letters, digits, `-` and `_`. The
   * first line that fits serves, so a fixed part stands before an `:id`.
   */
  path: string
  /** Answers with no credential. Only a redeem and the check have it. */
  public?: true
  /**
   * How the door serves the path:
   * - absent: the handler of the socket answers. A body is JSON, of at most
   *   `maxBody` bytes.
   * - stream: the handler answers with events, under the stream bounds.
   * - command: as absent, for a command of `DOOR_COMMANDS`.
   * - automation-settings: as absent, for a patch that names no `modes`.
   * - upload: the handler reads the raw bytes, under the upload bounds.
   * - redeem, check, device, push: the door answers itself.
   */
  serve?:
    | "stream"
    | "command"
    | "automation-settings"
    | "upload"
    | "redeem"
    | "check"
    | "device"
    | "push"
  /** The most bytes of a JSON body. With none, the path takes no body. */
  maxBody?: number
}

const KIB = 1024

export const DOOR_PATHS: readonly DoorPath[] = [
  { method: "GET", path: "/v1/info" },
  { method: "GET", path: "/v1/providers" },
  { method: "GET", path: "/v1/limits" },
  { method: "GET", path: "/v1/search" },
  { method: "GET", path: "/v1/threads" },
  { method: "GET", path: "/v1/threads/events", serve: "stream" },
  { method: "GET", path: "/v1/threads/:id/events", serve: "stream" },
  { method: "GET", path: "/v1/threads/:id/history" },
  { method: "GET", path: "/v1/threads/:id/files" },
  { method: "PUT", path: "/v1/threads/:id/seen", maxBody: KIB },
  {
    method: "POST",
    path: "/v1/threads/:id/commands",
    serve: "command",
    // As the hub takes from a device.
    maxBody: 128 * KIB,
  },
  { method: "POST", path: "/v1/attachments", serve: "upload" },
  { method: "GET", path: "/v1/attachments/:id" },
  {
    method: "POST",
    path: "/v1/pair/redeem",
    serve: "redeem",
    public: true,
    maxBody: 4 * KIB,
  },
  // The proof of a check of the public origin, only while that check runs.
  {
    method: "GET",
    path: `${DOOR_CHECK_PATH}/:id`,
    serve: "check",
    public: true,
  },
  { method: "GET", path: "/v1/devices", serve: "device" },
  // The push of the device that asks, and of no other.
  { method: "GET", path: "/v1/push", serve: "push" },
  { method: "PUT", path: "/v1/push", serve: "push", maxBody: 4 * KIB },
  { method: "PATCH", path: "/v1/push", serve: "push", maxBody: KIB },
  { method: "DELETE", path: "/v1/push", serve: "push" },
  { method: "POST", path: "/v1/push/report", serve: "push", maxBody: KIB },
  { method: "GET", path: "/v1/automations" },
  { method: "POST", path: "/v1/automations", maxBody: 64 * KIB },
  { method: "POST", path: "/v1/automations/draft", maxBody: 64 * KIB },
  { method: "GET", path: "/v1/automations/settings" },
  {
    method: "PATCH",
    path: "/v1/automations/settings",
    serve: "automation-settings",
    maxBody: 4 * KIB,
  },
  { method: "GET", path: "/v1/automations/:id" },
  { method: "PATCH", path: "/v1/automations/:id", maxBody: 64 * KIB },
  { method: "DELETE", path: "/v1/automations/:id" },
  { method: "GET", path: "/v1/automations/:id/runs" },
  { method: "POST", path: "/v1/automations/:id/run" },
  { method: "POST", path: "/v1/automations/:id/pause" },
  { method: "POST", path: "/v1/automations/:id/resume" },
  { method: "POST", path: "/v1/automations/:id/restore" },
  { method: "DELETE", path: "/v1/automations/:id/note" },
]

/**
 * The commands that a device may send: a message, an approval, an answer, a
 * stop and a new thread. A message and a new thread can name the model, the
 * effort and the permission mode, as the composer sends them. The others stay
 * closed, as a path does, until a task adds them: `option.set`, which changes
 * the options of a thread with no message, a rename, a delete, git and the
 * pull request.
 */
export const DOOR_COMMANDS: ReadonlySet<string> = new Set<Command["type"]>([
  "thread.create",
  "message.send",
  "queue.remove",
  "approval.answer",
  "question.answer",
  "secret.answer",
  "turn.cancel",
  "turn.retry",
  "task.stop",
])

const lines = DOOR_PATHS.map((line) => ({
  line,
  // No `%`, so no escape reaches the handler, which decodes an id.
  pattern: new RegExp(`^${line.path.replaceAll(":id", "[\\w-]{1,128}")}$`),
}))

/** The line of a request, or null when the door does not serve it. */
export function doorPath(method: string, pathname: string): DoorPath | null {
  const found = lines.find(
    ({ line, pattern }) => line.method === method && pattern.test(pathname),
  )
  return found?.line ?? null
}
