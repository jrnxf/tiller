// The files of a thread on the runner.
// A file has the lowercase hex SHA-256 of its bytes as its id. An entry
// or a command names a file by that id, never by a path, and keeps the
// reference, never the bytes. The runner store keeps the
// limits.

import type { AttachmentRef } from "./events"

/**
 * The image of a `chat.show` entry. The runner adds the size in pixels, as
 * the image shows, so an app holds its place before the bytes come. An entry
 * of an older runner has no size, and an older app ignores it.
 */
export type ShownImageRef = AttachmentRef & {
  width?: number
  height?: number
}

/** One mebibyte, the unit of the limits. */
const MIB = 1024 * 1024

/**
 * The limits of one file of a thread: the runner store (runner spec 5.9).
 * They follow T3 Code.
 */
export const fileLimits = {
  /** One image. */
  imageBytes: 10 * MIB,
  /** One other file. */
  fileBytes: 50 * MIB,
} as const

/**
 * The time that a put of a file at the door has for its whole body: a grace
 * for the start, then its length at the slowest rate that the door waits
 * for. The door ends a body after it (408 `timeout`), because a body that
 * trickles would hold its place on the disk. The rate is 32 KiB/s (262
 * Kbps), under the 400 Kbps upload of the slowest network preset of Chrome
 * DevTools ("3G"). A file of 50 MiB takes about 17.5m at 400 Kbps, and gets
 * 60s + 1600s, about 27.7m.
 */
const FILE_BODY = { graceMs: 60_000, minBytesPerSecond: 32 * 1024 }

/** The time limit of the body of a put of `length` bytes (`FILE_BODY`). */
export function fileBodyDeadlineMs(length: number): number {
  return (
    FILE_BODY.graceMs + Math.ceil((length / FILE_BODY.minBytesPerSecond) * 1000)
  )
}
