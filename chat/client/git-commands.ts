// The approvals of the git shell settings of a repository, from the app
// (runner spec 5.11): `GET` and `POST /v1/repository-commands`, and `DELETE
// /v1/repository-commands/:id`. An older runner answers 404: the client
// then gives null, and the screen shows no approve action. Pure over a request
// function, so `bun test` covers it.
import { diffWordsWithSpace } from "diff"

import {
  gitCommandApprovalListSchema,
  gitCommandListSchema,
  type GitCommand,
  type GitCommandApproval,
  type GitCommandList,
} from "../protocol"
import { RepositoryRefusal, type RepositoryRequest } from "./repositories"

async function refusalOf(response: Response): Promise<RepositoryRefusal> {
  const body: unknown = await response.json().catch(() => null)
  if (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    "message" in body &&
    typeof body.code === "string" &&
    typeof body.message === "string"
  ) {
    return new RepositoryRefusal(response.status, body.code, body.message)
  }
  return new RepositoryRefusal(
    response.status,
    "unknown",
    `The source answered ${response.status}.`,
  )
}

/**
 * The shell settings of the repository of a folder. Null for a source with
 * no such path: a runner from before the approvals (404). Another failure
 * throws a `RepositoryRefusal`.
 */
export async function readGitCommands(
  request: RepositoryRequest,
  folder: string,
): Promise<GitCommandList | null> {
  const response = await request(
    `/v1/repository-commands?folder=${encodeURIComponent(folder)}`,
  )
  if (response.status === 404) return null
  if (!response.ok) throw await refusalOf(response)
  return gitCommandListSchema.parse(await response.json())
}

/**
 * Approves the texts that the screen showed. The runner answers 409
 * `command_changed` when the config no longer holds one, or a file that
 * it names changed since the screen read it, and 400
 * `command_blocked` for one that no approval can take. A non-2xx answer
 * throws a `RepositoryRefusal`.
 */
export async function approveGitCommands(
  request: RepositoryRequest,
  folder: string,
  commands: readonly Pick<GitCommand, "key" | "file" | "value" | "files">[],
): Promise<GitCommandList> {
  const response = await request("/v1/repository-commands", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // The files as the screen read them: the runner refuses the approval
    // when one changed since.
    body: JSON.stringify({
      folder,
      commands: commands.map(({ key, file, value, files }) => ({
        key,
        file,
        value,
        files: files.map(({ path, kind, hash }) => ({ path, kind, hash })),
      })),
    }),
  })
  if (!response.ok) throw await refusalOf(response)
  return gitCommandListSchema.parse(await response.json())
}

/** Each approval of the runner. Null for a source with no such path (404). */
export async function readGitCommandApprovals(
  request: RepositoryRequest,
): Promise<GitCommandApproval[] | null> {
  const response = await request("/v1/repository-commands")
  if (response.status === 404) return null
  if (!response.ok) throw await refusalOf(response)
  return gitCommandApprovalListSchema.parse(await response.json()).approvals
}

/**
 * Takes one approval back. An id that the runner does not know (404) is
 * gone already, so it is no failure.
 */
export async function removeGitCommandApproval(
  request: RepositoryRequest,
  id: string,
): Promise<void> {
  const response = await request(
    `/v1/repository-commands/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  )
  if (response.status === 404 || response.ok) return
  throw await refusalOf(response)
}

// --- The view of the approval screen ---------------------------------------

/**
 * One part of a command text as the screen draws it. `hidden` is a
 * character that a reader cannot see (a control, a zero-width or a bidi
 * character, a space other than U+0020), written as `\uXXXX`. `added` is a
 * part that the text approved before did not hold.
 */
export type CommandPart = { text: string; hidden: boolean; added: boolean }

/**
 * Each character that the screen writes as its code: every control but the
 * line break, each format character (zero-width, bidi), each private or
 * unassigned code point, and each separator but the plain space.
 */
const HIDDEN = /[^\S \n]|[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u

function codeOf(char: string): string {
  const point = char.codePointAt(0) ?? 0
  const hex = point.toString(16).toUpperCase()
  return point > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`
}

function hiddenParts(text: string, added: boolean): CommandPart[] {
  const parts: CommandPart[] = []
  let plain = ""
  for (const char of text) {
    if (char !== " " && char !== "\n" && HIDDEN.test(char)) {
      if (plain !== "") parts.push({ text: plain, hidden: false, added })
      plain = ""
      parts.push({ text: codeOf(char), hidden: true, added })
    } else {
      plain += char
    }
  }
  if (plain !== "") parts.push({ text: plain, hidden: false, added })
  return parts
}

/**
 * The parts of a command text. With `before`, the text approved earlier,
 * each word that it did not hold is `added`.
 */
export function commandParts(value: string, before?: string): CommandPart[] {
  if (before === undefined || before === value) return hiddenParts(value, false)
  return diffWordsWithSpace(before, value).flatMap((change) => {
    if (change.removed) return []
    if (!change.added) return hiddenParts(change.value, false)
    // The mark starts and ends on a word: the spaces around an added word
    // stay plain. An added text of spaces alone keeps its mark.
    const [, lead = "", words = "", tail = ""] =
      /^([ \n]*)([\s\S]*?)([ \n]*)$/.exec(change.value) ?? []
    if (words === "") return hiddenParts(change.value, true)
    return [
      ...hiddenParts(lead, false),
      ...hiddenParts(words, true),
      ...hiddenParts(tail, false),
    ]
  })
}

/** A text approved earlier for the same file and key, with its time. */
export type BeforeRow = { value: string; approvedAt: number | null }

/**
 * The texts that the owner approved for the file and key of a command and
 * that the config no longer holds, with the time of each one from the
 * approval list. A list that did not load gives no times.
 */
export function beforeRows(
  command: GitCommand,
  approvals: readonly GitCommandApproval[] | null | undefined,
): BeforeRow[] {
  return command.before.map((value) => ({
    value,
    approvedAt:
      approvals?.find(
        (one) =>
          one.file === command.file &&
          one.key === command.key &&
          one.value === value,
      )?.approvedAt ?? null,
  }))
}

/** True for a command that waits for the owner's yes. */
export function asksApproval(command: GitCommand): boolean {
  return command.state === "new" || command.state === "changed"
}

/**
 * The commands that the screen lists: each one that waits for a yes, and
 * each blocked one, which no yes can take. An approved command is not
 * listed.
 */
export function shownCommands(list: GitCommandList): GitCommand[] {
  return list.commands.filter(
    (command) => asksApproval(command) || command.state === "blocked",
  )
}

/**
 * True when the thread can start again: no command waits for a yes, and
 * none is blocked.
 */
export function commandsClear(list: GitCommandList): boolean {
  return shownCommands(list).length === 0
}
