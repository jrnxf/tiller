// Plain types only. The web app imports this file with `import type`, so
// nothing here may pull in server code.

import type { ACCESS_REFUSAL } from "@jrnxf/tiller/chat/protocol"

import type { AutomationErrorCode } from "../automations/limits"

// The one shape of every error body (spec 5.14).
export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  // A delete of the copy of a runner that is not removed (hub copy spec
  // 5.9). A 409.
  | "runner_not_removed"
  | "method_not_allowed"
  | "payload_too_large"
  | "unsupported_media_type"
  | "unavailable"
  | "internal"
  // An upload with no Content-Length (interactive session spec 4.3).
  | "length_required"
  // The pending uploads or the free disk of the service (spec 4.3).
  | "insufficient_storage"
  // The refusals of a put of a runner file (hub copy spec 5.10): bytes of
  // another hash (400), and a file that no entry of the runner names (409).
  | "hash_mismatch"
  | "file_unnamed"
  // A file of the hub whose body did not come in its time (hub copy spec
  // 5.10), a 408.
  | "timeout"
  // The refusals of sign-in (sign-in spec 5.12): signin_required,
  // credential_kind and the pairing codes.
  | (typeof ACCESS_REFUSAL)[keyof typeof ACCESS_REFUSAL]
  // The refusals of a save of an automation (automations spec 5.14). Each is
  // a 400.
  | AutomationErrorCode

export type ApiError = { error: { code: ApiErrorCode; message: string } }

// The mark of one repository in the sidebar (needs-you sidebar, issue 06):
// each repository that a thread names, and each one with a mark. The image
// is at /api/repositories/<owner>/<name>/mark?v=<version>.
export type ApiRepositoryMark = {
  repository: string
  // `upload` for an image of the owner, `repo` for a file of the repository.
  // Null when no lookup has run yet.
  source: "upload" | "repo" | null
  // The file of the repository that the lookup found, as `public/favicon.svg`.
  path: string | null
  // A hash of the bytes. Null when the repository has no image, so the app
  // draws two letters.
  version: string | null
}

// GET /api/repository-marks.
export type RepositoryMarksResponse = {
  marks: ApiRepositoryMark[]
}

export type ApiJson =
  | null
  | boolean
  | number
  | string
  | ApiJson[]
  | { [key: string]: ApiJson }

// Who set a reminder: run A, "owner" when a person set it, or "gone" when
// run A no longer exists.
export type ApiReminderSource =
  | { runId: string; number: number }
  | "owner"
  | "gone"

// GET /api/events: an SSE stream. Each frame has an `event:` name and a JSON
// `data:` line.
export type ApiLiveFrame =
  // The first frame. An app of before 0.1.0-pre.39 reads `runs`.
  | { type: "snapshot"; runs: [] }
  // A mark of a repository changed: an upload, a removal, or a lookup that
  // found a new file. The app reads the marks again.
  | { type: "marks" }
  // An automation, a run of one or their settings changed. The app reads the
  // automations again.
  | { type: "automations" }

// GET /api/machine (spec 7). Sizes are in bytes, times are ISO 8601 in UTC.
// A reading that the host cannot give is null.
export type ApiMachineSample = {
  at: string
  // The load average of 1 minute.
  load1: number
  freeMemoryBytes: number
  diskFreeBytes: number | null
  dbBytes: number | null
}

// The outcome of one message of the relay: the outcomes of the receive steps
// (M2 spec 5.2), and `error` for a message that could not be handled.
export type ApiRelayOutcome =
  | "started"
  | "repeat"
  | "ignored"
  | "rejected"
  | "busy"
  | "error"

// The state of the puller of the relay (M2 spec 5.2), for the Relay card. It
// lives in the memory of the service, so it starts new with the service.
export type ApiRelay =
  // The service has no relay settings, so no puller runs.
  | { status: "off" }
  | {
      status: "on"
      // The end of the last pull that the queue API took. Null before it.
      lastGoodPullAt: string | null
      // The messages of the last hour, by outcome.
      lastHour: Record<ApiRelayOutcome, number>
      // The last failure of the puller. The text holds no secret and no body.
      lastError: { at: string; text: string } | null
      // The start of a refusal of the queue API that goes on now.
      refusedSince: string | null
      // The pull alone. `failing` holds the HTTP status of the last failed
      // pull, or null when no answer came or the answer held no list of
      // messages.
      pull:
        | { state: "waiting" }
        | { state: "working" }
        | { state: "failing"; since: string; httpStatus: number | null }
    }

export type MachineResponse = {
  at: string
  cpu: { cpus: number; load1: number; load5: number; load15: number }
  memory: {
    totalBytes: number
    // The memory that a process can still take, with the file cache counted.
    freeBytes: number
    // The memory of the service process.
    serviceBytes: number
  }
  // The disk of the data folder.
  disk: { totalBytes: number; freeBytes: number } | null
  postgres:
    | {
        up: true
        version: string
        sizeBytes: number
        connections: number
        maxConnections: number
      }
    | {
        up: false
        version: null
        sizeBytes: null
        connections: null
        maxConnections: null
      }
  uptime: { startedAt: string; seconds: number }
  // Null when the service does not know its version.
  version: string | null
  relay: ApiRelay
  // The last 24 hours, oldest first, one sample every 5 minutes.
  samples: ApiMachineSample[]
}

// A reminder (reminders spec 4.8). Times are ISO strings. The note and the
// input are null after a cancel. Only the owner gets them: a caller with the
// runs token gets neither field, as the note is for run B and the owner alone
// (spec section 3).
export type ApiReminder = {
  id: string
  kind: "push" | "wake"
  fireAt: string
  text: string
  url: string | null
  agentId: string | null
  input?: ApiJson | null
  note?: string | null
  // The repository of the run of a wake, for an agent with no fixed
  // repository. Null for a push and for any other agent.
  repository: string | null
  // Run A, or null when the owner, the CLI or the API set it.
  createdByRunId: string | null
  // Who set it, with the number of run A for a link.
  from: ApiReminderSource
  status: "pending" | "fired" | "cancelled" | "missed" | "failed"
  failure: string | null
  // Run B of a wake that fired.
  firedRunId: string | null
  createdAt: string
  firedAt: string | null
}

// GET /api/reminders: every pending reminder, soonest first, then the ones
// that ended in the last 7 days, newest first.
export type RemindersResponse = { now: string; reminders: ApiReminder[] }

// POST /api/reminders, PATCH and DELETE /api/reminders/:id.
export type ReminderResponse = { reminder: ApiReminder }

// GET /api/push/key: the VAPID public key for `pushManager.subscribe`, or
// null when the service has no VAPID keys (push is off).
export type PushKeyResponse = { publicKey: string | null }

// POST /api/push/subscriptions.
export type PushSubscribeResponse = { subscribed: true }

// DELETE /api/push/subscriptions. `removed` is false for an unknown endpoint.
export type PushUnsubscribeResponse = { removed: boolean }

// GET /api/push/devices: how many devices have notifications on. At 0, every
// push reaches nobody, so the console warns.
export type PushDevicesResponse = { count: number }

// GET and PUT /api/push/settings: what the hub pushes to each device.
// `threadEnd` is "Push when a thread ends", off by default.
export type PushSettingsRequest = { threadEnd: boolean }
export type PushSettingsResponse = { threadEnd: boolean }
