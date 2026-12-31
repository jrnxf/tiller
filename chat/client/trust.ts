// The trust step of a new thread (thread screens spec 5.13, issues 06 and
// 12): the folders that the owner trusts, and the check before the first
// thread in a folder. An SDK session shows no trust dialog, so the hooks and
// the MCP servers of a repository run on its first turn: the app asks
// first. The runner keeps the marks and enforces them (runner spec 5.11):
// the app reads its list and sets a mark with `POST /v1/repositories`.
import { RepositoryRefusal } from "./repositories"

import type { Repository, RepositorySetup } from "../protocol"

/**
 * A folder path with its `.` and `..` parts resolved, no double and no
 * trailing separator, except the root. A `..` above the root stays at the
 * root.
 */
function normalized(folder: string): string {
  const trimmed = folder.trim()
  if (trimmed === "") return ""
  const absolute = trimmed.startsWith("/")
  const parts: string[] = []
  for (const part of trimmed.split("/")) {
    if (part === "" || part === ".") continue
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") {
      parts.pop()
    } else if (part !== ".." || !absolute) {
      parts.push(part)
    }
  }
  const path = parts.join("/")
  return absolute ? `/${path}` : path
}

/** True when `folder` is `parent`, or a folder inside it. */
export function isInside(folder: string, parent: string): boolean {
  const child = normalized(folder)
  const root = normalized(parent)
  if (child === "" || root === "") return false
  if (child === root) return true
  return child.startsWith(root === "/" ? "/" : `${root}/`)
}

/**
 * True when a new thread in `folder` must ask first: no trusted folder is
 * the folder or a parent of it.
 */
export function needsTrust(
  folder: string,
  trusted: readonly string[],
): boolean {
  return !trusted.some((parent) => isInside(folder, parent))
}

/**
 * The folders that count as trusted on the page. With the list of the
 * runner: each folder with a mark. With no list (an older runner, or a
 * read that failed): each folder that a thread ran in, as the Mac trusted
 * it then (issue 12, item 7). The runner checks again at `thread.create`.
 */
export function trustedFolders(
  rows: readonly Repository[] | null | undefined,
  threadFolders: readonly string[],
): string[] {
  if (rows === null || rows === undefined) return [...threadFolders]
  return rows.filter((row) => row.trusted).map((row) => row.folder)
}

/** The line when the runner does not answer the trust step. */
export const TRUST_RUNNER_DOWN =
  "The runner did not answer. Send works when it answers."

/** The line when the folder of the trust step is gone from the Mac. */
export const TRUST_FOLDER_MISSING =
  "This folder is not on this Mac. Choose another folder."

/**
 * What "Trust and start" does after the runner answered (issue 12, item 5):
 * send `thread.create`, keep the dialog open with a line, or close it with
 * a line. The draft stays in each case.
 */
export type TrustOutcome =
  | { kind: "start" }
  | { kind: "stay"; message: string }
  | { kind: "close"; message: string }

/**
 * "Trust and start": sets the mark of the folder on the runner, then says
 * what the page does. A runner with no list (404) starts the thread with no
 * mark, and refuses it if it checks. Only a 2xx or a 404 starts.
 */
export async function trustFolder(
  folder: string,
  add: (folder: string) => Promise<unknown>,
): Promise<TrustOutcome> {
  try {
    await add(folder)
    return { kind: "start" }
  } catch (error) {
    if (!(error instanceof RepositoryRefusal)) {
      return { kind: "close", message: TRUST_RUNNER_DOWN }
    }
    if (error.status === 404) return { kind: "start" }
    if (error.code === "folder_missing") {
      return { kind: "close", message: TRUST_FOLDER_MISSING }
    }
    if (error.code === "folder_too_wide" || error.code === "folder_private") {
      return { kind: "stay", message: error.message }
    }
    if (error.status === 503 || error.status === 504) {
      return { kind: "close", message: TRUST_RUNNER_DOWN }
    }
    return { kind: "close", message: error.message }
  }
}

/**
 * The setup script of the folder of a new thread (runner issue 30): the
 * row of that folder, or else the nearest row above it, with its setup, or
 * null. The runner reads the file in the checkout of the row, and takes an
 * approval from any row of that checkout.
 */
export function setupOf(
  rows: readonly Repository[] | null | undefined,
  folder: string,
): { id: string; setup: RepositorySetup } | null {
  const row = (rows ?? [])
    .filter(
      (one) => folder === one.folder || folder.startsWith(`${one.folder}/`),
    )
    .reduce<Repository | undefined>(
      (best, one) =>
        best === undefined || one.folder.length > best.folder.length
          ? one
          : best,
      undefined,
    )
  if (row?.setup === undefined || row.setup === null) return null
  return { id: row.id, setup: row.setup }
}

/** The line when the setup script changed while its dialog showed. */
export const SETUP_CHANGED =
  "The setup script changed. Read its steps again, then approve them."

/**
 * Approves the setup script by the hash that the dialog showed, then says
 * what the page does: a changed file keeps the dialog open with a line, so
 * the owner reads the new steps.
 */
export async function approveSetupHash(
  approve: () => Promise<unknown>,
): Promise<TrustOutcome> {
  try {
    await approve()
    return { kind: "start" }
  } catch (error) {
    if (!(error instanceof RepositoryRefusal)) {
      return { kind: "close", message: TRUST_RUNNER_DOWN }
    }
    if (error.code === "setup_changed") {
      return { kind: "stay", message: SETUP_CHANGED }
    }
    return { kind: "close", message: error.message }
  }
}
