// What a paired device may reach through the door of the runner (no server
// spec 5.3). The door answers 404 to each path that no line of `DOOR_PATHS`
// names, so a new path of the socket stays closed until a task adds its line
// here. The terminals, the pairings, the removal of another device, the settings
// of the runner, the door itself, the home and the push keys (Web Push and
// Apple) have no line on purpose. The repository list has one: a device adds a
// folder while the owner lets it, and nothing else (runner rule 9).
import { DOOR_CHECK_PATH } from "./door-check"

import type { Command } from "@jrnxf/tiller/chat/protocol"

export type DoorPath = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  /**
   * The exact path. `:id` takes one part of letters, digits, `-` and `_`. The
   * first line that fits serves, so a fixed part stands before an `:id`.
   */
  path: string
  /** Answers with no credential: what a device needs before it has one. */
  public?: true
  /**
   * How the door serves the path:
   * - absent: the handler of the socket answers. A body is JSON, of at most
   *   `maxBody` bytes.
   * - stream: the handler answers with events, under the stream bounds.
   * - command: as absent, for a command of `DOOR_COMMANDS`.
   * - automation-settings: as absent, for a patch that names no `modes`.
   * - upload: the handler reads the raw bytes, under the upload bounds.
   * - folder: a new folder with a mark (`door-folder.ts`), never for the page
   *   of the home.
   * - versions, redeem, check, device, leave, machines, push: the door answers
   *   itself.
   */
  serve?:
    | "stream"
    | "command"
    | "automation-settings"
    | "upload"
    | "folder"
    | "versions"
    | "redeem"
    | "check"
    | "device"
    | "leave"
    | "machines"
    | "push"
  /** The most bytes of a JSON body. With none, the path takes no body. */
  maxBody?: number
}

const KIB = 1024

export const DOOR_PATHS: readonly DoorPath[] = [
  { method: "GET", path: "/v1/info" },
  // The providers too. `/v1/providers` names the arguments of an ACP agent,
  // and those can hold a key.
  { method: "GET", path: "/v1/new-thread" },
  // The names of the branches of a trusted folder, and nothing of their files.
  { method: "GET", path: "/v1/folder-branch" },
  // Only while "Paired devices may add folders" is on. The list, a change and a
  // removal stay on the socket.
  {
    method: "POST",
    path: "/v1/repositories",
    serve: "folder",
    maxBody: 8 * KIB,
  },
  // By the name of the repository. No answer names a folder.
  { method: "GET", path: "/v1/repository-icon" },
  { method: "GET", path: "/v1/limits" },
  // Numbers only: no path, no user and no process.
  { method: "GET", path: "/v1/machine" },
  // Two numbers, a thread id and a time, for the widget of the phone app.
  { method: "GET", path: "/v1/counts" },
  { method: "GET", path: "/v1/search" },
  { method: "GET", path: "/v1/threads" },
  { method: "GET", path: "/v1/threads/events", serve: "stream" },
  { method: "GET", path: "/v1/threads/:id/events", serve: "stream" },
  { method: "GET", path: "/v1/threads/:id/history" },
  { method: "GET", path: "/v1/threads/:id/files" },
  // Only a file of the list of changes, which the events already name.
  { method: "GET", path: "/v1/threads/:id/diff" },
  // The path of the folder and the count of its files, and none of them.
  { method: "GET", path: "/v1/threads/:id/home" },
  // Ports and the commands that started them. The events already hold each
  // command of an agent.
  { method: "GET", path: "/v1/threads/:id/servers" },
  { method: "PUT", path: "/v1/threads/:id/seen", maxBody: KIB },
  {
    method: "POST",
    path: "/v1/threads/:id/commands",
    serve: "command",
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
  // The versions of the protocol, and no word of the machine: the page of the
  // home names the side to update before it spends the code.
  {
    method: "GET",
    path: "/v1/pair/versions",
    serve: "versions",
    public: true,
  },
  // The proof of a check of the public origin, only while that check runs.
  {
    method: "GET",
    path: `${DOOR_CHECK_PATH}/:id`,
    serve: "check",
    public: true,
  },
  { method: "GET", path: "/v1/devices", serve: "device" },
  // The device that asks signs itself out. No device can remove another one.
  { method: "DELETE", path: "/v1/devices/current", serve: "leave" },
  // The origins that the page may read. Only the socket changes them.
  { method: "GET", path: "/v1/door/machines", serve: "machines" },
  // The push of the device that asks, and of no other.
  { method: "GET", path: "/v1/push", serve: "push" },
  { method: "PUT", path: "/v1/push", serve: "push", maxBody: 4 * KIB },
  { method: "PATCH", path: "/v1/push", serve: "push", maxBody: KIB },
  { method: "DELETE", path: "/v1/push", serve: "push" },
  // The Live Activity of the phone that asks: its token to start one, and the
  // token of the one that is open.
  { method: "PUT", path: "/v1/push/live", serve: "push", maxBody: 4 * KIB },
  { method: "DELETE", path: "/v1/push/live", serve: "push" },
  { method: "PUT", path: "/v1/push/live/:id", serve: "push", maxBody: 4 * KIB },
  { method: "DELETE", path: "/v1/push/live/:id", serve: "push" },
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
 * The commands that a device may send: what a phone needs. The handler of each
 * one checks its input by itself. A command with no line here is refused, so a
 * new one stays closed until a task adds it.
 */
export const DOOR_COMMANDS: ReadonlySet<string> = new Set<Command["type"]>([
  "thread.create",
  // A copy of a thread that the device reads already. It takes the folder and
  // each setting from that thread, and the command names none of them.
  "thread.branch",
  "message.send",
  "queue.remove",
  "queue.steer",
  "approval.answer",
  "question.answer",
  "turn.cancel",
  "turn.retry",
  "task.stop",
  // Only a known effort or permission mode. The model is any text that is not
  // blank, because an agent can take a name that its list does not hold.
  "option.set",
  // The title and the archive mark, on its own thread only.
  "thread.update",
  // The section of its own thread: state of the reader, with no entry.
  "thread.settle",
  "thread.snooze",
  "thread.delete",
  // The four git commands run only in a trusted folder, with no turn in
  // flight, and on the commit and the branch that the device saw.
  "git.draft",
  "git.commit",
  "git.push",
  "pr.create",
  // Only a pull request that is linked to the thread. A merge also names the
  // head commit that the device saw.
  "pr.ready",
  "pr.merge",
  "pr.fix",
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
