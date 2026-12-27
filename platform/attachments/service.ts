// The attachments of the messages of a run (interactive session spec 5.5):
// the claim of the uploads by a send, the limits of a chat (spec 8), the
// release of a steer that no message sent, and the delivery to a stream.
// Images go as base64 blocks. Other files go into the sandbox, and the text
// of the message gets one `Attached:` line for each.

import { imageBlock, plainName } from "@jrnxf/tiller/chat/server"

import {
  chatTotalsIn,
  claimAttachmentsIn,
  firstMessageAttachments,
  keptSteerRefs,
  listAttachments,
  lockChatIn,
  markShownIn,
  releaseAttachments,
  shownBytesIn,
  toRef,
  unreadNoteRefs,
  type AttachmentRecord,
} from "../db/attachments"
import { inTransaction } from "../db/transaction"
import { ToolError, type ShownFile } from "../define"
import { SandboxError, type Sandbox } from "../sandbox"
import { attachmentLimits, formatBytes } from "./limits"
import { ATTACHMENTS_DIR, cleanName, suffixed } from "./name"
import { UploadError, type AttachmentStore } from "./store"

import type { ImageBlock, MessageAttachments } from "@jrnxf/tiller/chat/server"
import type { UUID } from "node:crypto"
import type { PoolClient } from "pg"

import type { Db } from "../db/pool"
import type { Registry } from "../registry"
import type { SteerMessage } from "../runtime/runner"

export type AttachmentFailure =
  /** A duplicate id, or ids that are not a list of uuids. */
  | "bad_request"
  /** An id is unknown, removed, or claimed by another send. */
  | "attachment_taken"
  /** A limit of spec 8 for one message or for the chat. */
  | "attachment_limit"

export class AttachmentError extends Error {
  constructor(
    readonly reason: AttachmentFailure,
    message: string,
  ) {
    super(message)
    this.name = "AttachmentError"
  }
}

/** The run of a message. Its agent says if it has a workspace. */
export type MessageRun = { id: string; agentId: string }

/** The message that claims attachments. */
export type ClaimingMessage = {
  run: MessageRun
  /** The steer that sends them, or null for the first message of the run. */
  steerId: string | null
}

/** Which first message a stream sends. */
export type StreamStart =
  /** A new stream of a run: its first message, or the one that it retries. */
  | "start"
  /** A retry from the step: the copied session has every message. */
  | "fork"
  /**
   * A follow-up, or a retry from the start of one: it forks the session,
   * and its first message is the text of the owner with its attachments.
   * After a refork, it also carries the attachments of every kept steer and
   * note of the log, because the new fork holds no message of the cut stream.
   */
  | "follow-up"
  /** A resume: the notes that no stream has read. */
  | "resume"

export type Attachments = {
  store: AttachmentStore
  /**
   * Claims the uploads for one message in the transaction of its send, and
   * checks the limits of spec 8 after the lock of the chat. Throws
   * AttachmentError, and the caller rolls back.
   */
  claimIn(
    client: PoolClient,
    ids: readonly string[],
    message: ClaimingMessage,
  ): Promise<AttachmentRecord[]>
  /** claimIn in a transaction of its own, for a steer. */
  claim(
    ids: readonly string[],
    message: ClaimingMessage,
  ): Promise<AttachmentRecord[]>
  /** Gives back the attachments of steers that no message sent. */
  release(runId: string, steerIds: readonly string[]): Promise<void>
  /**
   * What the first message of a stream carries. Writes its files into the
   * sandbox of the run. Undefined when it carries no attachment.
   */
  forStream(
    run: MessageRun,
    start: StreamStart,
  ): Promise<MessageAttachments | undefined>
  /**
   * The message of a steer that claimed `records`. Writes its files, and
   * keeps their names until the steer ends.
   */
  forSteer(
    run: MessageRun,
    steerId: UUID,
    records: readonly AttachmentRecord[],
  ): Promise<SteerMessage>
  /**
   * Removes the files that forSteer wrote for a steer that the owner took
   * back, that no stream took, or that dropped (spec 5.5). A failed removal
   * goes to the log, and this never throws.
   */
  removeSteerFiles(runId: string, steerId: string): Promise<void>
  /** Forgets the files of a steer that ended and keeps them. */
  forgetSteerFiles(steerId: string): void
  /** The image blocks of the uploads `ids` that the store still has, in order. */
  images(ids: readonly string[]): Promise<ImageBlock[]>
  /**
   * Stores a file that the call `toolUseId` of the run showed to the owner
   * with chat.show. The store checks the limit of one image or one file,
   * and this the limit of the files that a chat shows, after the lock of
   * the chat. A refused file throws a ToolError with the reason and the
   * limit, and leaves no file and no row.
   */
  show(run: MessageRun, file: ShownFile): Promise<AttachmentRecord>
}

export type AttachmentsDeps = {
  db: Db
  store: AttachmentStore
  registry: Pick<Registry, "getAgent">
  /** The sandboxes of the runs. With none, a file reaches no run. */
  sandbox?: Pick<Sandbox, "writeNewFile" | "removeFile">
  log?: (line: string) => void
}

// The names that a file tries in /work/attachments before it gives up.
const MAX_NAME_TRIES = 20

export function createAttachments(deps: AttachmentsDeps): Attachments {
  const { db, store, registry } = deps
  const log = deps.log ?? ((line: string) => console.warn(line))
  // The names that each live steer wrote in ATTACHMENTS_DIR, by steer id.
  const steerFiles = new Map<string, { runId: string; names: string[] }>()

  async function claimIn(
    client: PoolClient,
    ids: readonly string[],
    message: ClaimingMessage,
  ): Promise<AttachmentRecord[]> {
    if (ids.length === 0) return []
    if (new Set(ids).size !== ids.length) {
      throw new AttachmentError(
        "bad_request",
        "The message names an attachment twice.",
      )
    }
    if (ids.length > attachmentLimits.messageFiles) {
      throw new AttachmentError(
        "attachment_limit",
        `A message can carry at most ${attachmentLimits.messageFiles} attachments.`,
      )
    }
    const chat = await lockChatIn(client, message.run.id)
    const claimed = await claimAttachmentsIn(client, ids, {
      runId: message.run.id,
      steerId: message.steerId,
    })
    if (claimed.length < ids.length) {
      throw new AttachmentError(
        "attachment_taken",
        "An attachment is gone or went with another message. Upload it again.",
      )
    }
    const workspace = registry.getAgent(message.run.agentId)?.workspace
    if (workspace === undefined && claimed.some((a) => a.kind === "file")) {
      throw new AttachmentError(
        "attachment_limit",
        "This agent has no workspace, so it takes images only.",
      )
    }
    // The totals hold the rows that this send claimed.
    const totals = await chatTotalsIn(client, chat)
    const limits = attachmentLimits
    if (totals.images > limits.chatImages) {
      throw new AttachmentError(
        "attachment_limit",
        `A thread can hold at most ${limits.chatImages} images.`,
      )
    }
    if (totals.imageBytes > limits.chatImageBytes) {
      throw new AttachmentError(
        "attachment_limit",
        `The images of a thread can be at most ${formatBytes(limits.chatImageBytes)} in all.`,
      )
    }
    if (totals.fileBytes > limits.chatFileBytes) {
      throw new AttachmentError(
        "attachment_limit",
        `The files of a thread can be at most ${formatBytes(limits.chatFileBytes)} in all.`,
      )
    }
    return claimed
  }

  // The images as blocks, and a line for each file. A file that is gone or
  // that cannot reach the run gets a line that says so.
  async function deliver(
    run: MessageRun,
    records: readonly AttachmentRecord[],
    written: string[] = [],
  ): Promise<MessageAttachments> {
    const images: ImageBlock[] = []
    const lines: string[] = []
    for (const record of records) {
      const bytes =
        record.removedAt === null ? await store.read(record.id) : null
      if (bytes === null) {
        lines.push(
          `Attached: ${cleanName(record.name)} was removed, so this run does not have it.`,
        )
      } else if (record.kind === "image" && record.mediaType !== null) {
        images.push(imageBlock(record.mediaType, bytes))
      } else {
        lines.push(await writeFile(run, record, bytes, written))
      }
    }
    return { images, lines }
  }

  // Adds the name that it wrote to `written`.
  async function writeFile(
    run: MessageRun,
    record: AttachmentRecord,
    bytes: Uint8Array,
    written: string[],
  ): Promise<string> {
    const name = cleanName(record.name)
    const size = formatBytes(record.bytes)
    const { sandbox } = deps
    const workspace = registry.getAgent(run.agentId)?.workspace
    if (sandbox === undefined || workspace === undefined) {
      return `Attached: ${name} (${size}) did not reach this run, which has no workspace.`
    }
    try {
      for (let n = 1; n <= MAX_NAME_TRIES; n++) {
        const tried = suffixed(name, n)
        if (await sandbox.writeNewFile(run.id, ATTACHMENTS_DIR, tried, bytes)) {
          written.push(tried)
          return `Attached: ${ATTACHMENTS_DIR}/${tried} (${size})`
        }
      }
      return `Attached: ${name} (${size}) did not reach this run: ${MAX_NAME_TRIES} names for it in ${ATTACHMENTS_DIR} are taken.`
    } catch (error) {
      if (error instanceof SandboxError && error.code === "bad_path") {
        return `Attached: ${name} (${size}) did not reach this run: ${ATTACHMENTS_DIR} is not a plain folder.`
      }
      throw error
    }
  }

  return {
    store,
    claimIn,

    claim(ids, message) {
      if (ids.length === 0) return Promise.resolve([])
      return inTransaction(db, (client) => claimIn(client, ids, message))
    },

    async release(runId, steerIds) {
      await releaseAttachments(db, runId, steerIds)
    },

    async forStream(run, start) {
      if (start === "fork") return undefined
      let records: AttachmentRecord[] = []
      if (start === "start" || start === "follow-up") {
        const found = await firstMessageAttachments(db, [run.id])
        records = found.get(run.id) ?? []
      }
      if (start === "resume" || start === "follow-up") {
        const refs =
          start === "resume"
            ? await unreadNoteRefs(db, run.id)
            : await keptSteerRefs(db, run.id)
        records = [
          ...records,
          ...(await listAttachments(
            db,
            refs.map((ref) => ref.id),
          )),
        ]
      }
      if (records.length === 0) return undefined
      return deliver(run, records)
    },

    async forSteer(run, steerId, records) {
      // The names go in before the writes, so a write that fails halfway
      // leaves the names of the files before it.
      const names: string[] = []
      steerFiles.set(steerId, { runId: run.id, names })
      const message = await deliver(run, records, names)
      if (names.length === 0) steerFiles.delete(steerId)
      return { ...message, id: steerId, refs: records.map(toRef) }
    },

    async removeSteerFiles(runId, steerId) {
      const files = steerFiles.get(steerId)
      steerFiles.delete(steerId)
      const { sandbox } = deps
      if (files === undefined || files.runId !== runId || !sandbox) return
      for (const name of files.names) {
        try {
          await sandbox.removeFile(runId, ATTACHMENTS_DIR, name)
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          log(
            `The file ${ATTACHMENTS_DIR}/${name} of the steer ${steerId} stays in the sandbox of run ${runId}: ${reason}`,
          )
        }
      }
    },

    async images(ids) {
      const images: ImageBlock[] = []
      for (const record of await listAttachments(db, ids)) {
        if (record.kind !== "image" || record.mediaType === null) continue
        const bytes =
          record.removedAt === null ? await store.read(record.id) : null
        if (bytes !== null) images.push(imageBlock(record.mediaType, bytes))
      }
      return images
    },

    forgetSteerFiles(steerId) {
      steerFiles.delete(steerId)
    },

    show(run, file) {
      const name = shownName(file.name)
      const length = file.bytes.byteLength
      const size = formatBytes(length)
      if (length === 0) {
        throw new ToolError(`${name} is empty, so it has nothing to show.`)
      }
      return inTransaction(db, async (client) => {
        // The lock keeps two calls of one chat from passing one check.
        await lockChatIn(client, run.id)
        const shown = await shownBytesIn(client, run.id)
        const limit = attachmentLimits.chatFileBytes
        if (shown + length > limit) {
          throw new ToolError(
            `${name} (${size}) was not shown: the files that a chat shows can be at most ${formatBytes(limit)} in all, and this chat showed ${formatBytes(shown)}.`,
          )
        }
        let record: AttachmentRecord
        try {
          record = await store.upload({
            name,
            length,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(file.bytes)
                controller.close()
              },
            }),
            pixelLimit: false,
          })
        } catch (error) {
          if (error instanceof UploadError) {
            throw new ToolError(
              `${name} (${size}) was not shown: ${error.message}`,
            )
          }
          throw error
        }
        try {
          return await markShownIn(client, record.id, {
            runId: run.id,
            toolUseId: file.toolUseId,
          })
        } catch (error) {
          // The row stays unsent with no file, and the sweep of unsent
          // uploads removes it.
          await store.remove([record.id])
          throw error
        }
      })
    },
  }
}

// The last part of the path, as the upload route takes a name: at most 255
// characters, with `_` for each character that would break its line of text
// or show nothing, for each mark of a stack after the third, and for each
// `\` (`plainName`). The agent picks this name, so the owner must see all
// of it as it is. A name of the owner keeps those characters. The host runs
// on Linux, where `\` is a character of a name and not a separator, so the
// path splits on `/` only, as the runner reads it.
function shownName(raw: string): string {
  const last = raw.split("/").findLast((part) => part !== "") ?? ""
  const clean = Array.from(plainName(last)).slice(0, 255)
  return clean.length === 0 ? "file" : clean.join("")
}
