// The approvals of the git shell settings of a repository (runner spec
// 5.11). runner/repositories owns the rule that reads them. This file reads
// and writes only the table. Only the socket approves (rule 9).
import { and, asc, eq, notInArray } from "drizzle-orm"
import { isAbsolute } from "node:path"

import { run } from "./run"
import { approvedCommands } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/**
 * The pin of one path of an approved command that a thread can write: the
 * word of the command that names it, its kind, and the SHA-256 of a file.
 * A folder is pinned by its kind alone.
 */
export type CommandPin =
  | { word: string; kind: "file"; hash: string }
  | { word: string; kind: "folder" }

/** One approval: one exact text of one key in one config file. */
export type ApprovedCommand = {
  id: string
  /** The real absolute path of the config file. */
  file: string
  key: string
  value: string
  approvedAt: number
  files: CommandPin[]
}

/** The most pins that one word keeps. The oldest goes first. */
export const PINS_PER_WORD = 64

/** The config file of an approval is not an absolute path. */
export class FileNotAbsolute extends Error {
  constructor(file: string) {
    super(`${file} is not an absolute path of a config file.`)
    this.name = "FileNotAbsolute"
  }
}

export type ApprovedCommandRows = {
  /** Each approval, by file, key and text. */
  list(): ApprovedCommand[]
  /**
   * Approves one text and adds its pins to the pins that it has (each word
   * keeps at most `PINS_PER_WORD`). In the same transaction, it removes each
   * approval of the same file and key whose text is not in `held`: the
   * texts that the config holds now. It throws `FileNotAbsolute` for a
   * file that is not absolute.
   */
  approve(
    command: { file: string; key: string; value: string },
    pins: readonly CommandPin[],
    held: readonly string[],
  ): ApprovedCommand
  /** Takes one approval back. False when no row has the id. */
  remove(id: string): boolean
}

function pinsOf(text: string): CommandPin[] {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (one): one is CommandPin =>
        typeof one === "object" &&
        one !== null &&
        typeof one.word === "string" &&
        ((one.kind === "file" && typeof one.hash === "string") ||
          one.kind === "folder"),
    )
  } catch {
    // A row that no runner wrote pins nothing: each path asks again.
    return []
  }
}

function same(a: CommandPin, b: CommandPin): boolean {
  if (a.word !== b.word || a.kind !== b.kind) return false
  return a.kind === "folder" || (b.kind === "file" && a.hash === b.hash)
}

/** The pins of `old` and `added`, with at most `PINS_PER_WORD` for a word. */
function merged(old: CommandPin[], added: readonly CommandPin[]): CommandPin[] {
  const all = [...old]
  for (const pin of added) {
    const at = all.findIndex((one) => same(one, pin))
    // A pin seen again is the newest.
    if (at >= 0) all.splice(at, 1)
    all.push(pin)
  }
  const counts = new Map<string, number>()
  const kept: CommandPin[] = []
  for (const pin of all.toReversed()) {
    const count = counts.get(pin.word) ?? 0
    if (count >= PINS_PER_WORD) continue
    counts.set(pin.word, count + 1)
    kept.push(pin)
  }
  return kept.toReversed()
}

function view(row: typeof approvedCommands.$inferSelect): ApprovedCommand {
  return { ...row, files: pinsOf(row.files) }
}

export function approvedCommandRows(
  orm: BunSQLiteDatabase,
  now: () => number,
): ApprovedCommandRows {
  return {
    list() {
      return run(() =>
        orm
          .select()
          .from(approvedCommands)
          .orderBy(
            asc(approvedCommands.file),
            asc(approvedCommands.key),
            asc(approvedCommands.value),
          )
          .all(),
      ).map(view)
    },

    approve({ file, key, value }, pins, held) {
      if (!isAbsolute(file)) throw new FileNotAbsolute(file)
      const at = now()
      return orm.transaction(
        (tx) => {
          const kept = [...new Set([...held, value])]
          run(() =>
            tx
              .delete(approvedCommands)
              .where(
                and(
                  eq(approvedCommands.file, file),
                  eq(approvedCommands.key, key),
                  notInArray(approvedCommands.value, kept),
                ),
              )
              .run(),
          )
          const found = run(() =>
            tx
              .select()
              .from(approvedCommands)
              .where(
                and(
                  eq(approvedCommands.file, file),
                  eq(approvedCommands.key, key),
                  eq(approvedCommands.value, value),
                ),
              )
              .get(),
          )
          const files = merged(
            found === undefined ? [] : pinsOf(found.files),
            pins,
          )
          const row = {
            id: found?.id ?? crypto.randomUUID(),
            file,
            key,
            value,
            approvedAt: at,
            files: JSON.stringify(files),
          }
          if (found === undefined) {
            run(() => tx.insert(approvedCommands).values(row).run())
          } else {
            run(() =>
              tx
                .update(approvedCommands)
                .set({ approvedAt: at, files: row.files })
                .where(eq(approvedCommands.id, found.id))
                .run(),
            )
          }
          return view(row)
        },
        { behavior: "immediate" },
      )
    },

    remove(id) {
      const gone = run(() =>
        orm
          .delete(approvedCommands)
          .where(eq(approvedCommands.id, id))
          .returning({ id: approvedCommands.id })
          .all(),
      )
      return gone.length === 1
    },
  }
}
