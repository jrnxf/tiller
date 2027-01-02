// "Open in" of the thread view (desktop shell issue 17): the apps that the
// shell finds, the one the owner used last, and the open call. Only the
// shell can start an editor, so a browser and the phone show none of it.

import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { toast } from "@/components/ui/toast"
import { shell } from "@/lib/shell"

import type { Editor, OpenInEditorRequest } from "../../../desktop/contract"

/** The editor used last, as T3 Code keeps it: per browser profile. */
const LAST_KEY = "tiller.last-editor"

function readLast(): string | null {
  try {
    return localStorage.getItem(LAST_KEY)
  } catch {
    return null
  }
}

function writeLast(id: string): void {
  try {
    localStorage.setItem(LAST_KEY, id)
  } catch {
    // A blocked storage only loses the choice.
  }
}

/** The apps of "Open in", in the order of the menu. Empty in a browser. */
export function useEditors(): Editor[] {
  const { data = [] } = useQuery({
    queryKey: ["shell", "editors"],
    queryFn: async () => (shell === undefined ? [] : shell.listEditors()),
    enabled: shell !== undefined,
    // An app installed while the app runs shows at the next start.
    staleTime: Number.POSITIVE_INFINITY,
  })
  return data
}

/** The editor of the main button: the one used last, else the first. */
export function pickEditor(
  editors: readonly Editor[],
  last: string | null,
): Editor | undefined {
  return editors.find((editor) => editor.id === last) ?? editors[0]
}

const REFUSALS: Record<string, string> = {
  runner_unreachable: "The runner of this Mac does not answer.",
  thread_not_here: "This thread has no folder on this Mac.",
  no_folder: "This thread has no folder on this Mac.",
  folder_gone: "The folder of the thread is gone.",
  file_gone: "The file is gone.",
  outside_the_folder: "The path is outside the folder of the thread.",
  not_a_file: "Only a file opens here, not a folder.",
  workspace_file: "A workspace file opens only from the editor.",
  editor_missing: "The app is not installed now.",
  editor_in_the_folder:
    "The app is in the repository or the folder of the thread. Move the app to /Applications.",
}

export type OpenTarget = Omit<OpenInEditorRequest, "thread" | "editor">

/**
 * Opens a folder or a file of a thread in an app, and keeps the app as the
 * one used last. A refusal shows as a toast.
 */
export async function openInEditor(
  thread: string,
  editor: Editor,
  target: OpenTarget = {},
): Promise<void> {
  if (shell === undefined) return
  writeLast(editor.id)
  const result = await shell
    .openInEditor({ thread, editor: editor.id, ...target })
    .catch(() => ({ ok: false as const, code: "failed" }))
  if (result.ok) return
  toast.add({
    title: `Could not open it in ${editor.name}`,
    description: REFUSALS[result.code] ?? "Nothing opened.",
  })
}

/**
 * Shows the folder of the project of a thread in Finder. The main process
 * takes the folder from the runner: the main checkout for a thread in a
 * worktree. The app used last stays.
 */
export async function showProjectFolder(thread: string): Promise<void> {
  if (shell === undefined) return
  const result = await shell
    .showProjectFolder(thread)
    .catch(() => ({ ok: false as const, code: "failed" }))
  if (result.ok) return
  toast.add({
    title: "Could not open the folder",
    description:
      result.code === "folder_gone"
        ? "The folder of the project is gone."
        : (REFUSALS[result.code] ?? "Nothing opened."),
  })
}

/**
 * The apps and the open call of one thread. `current` is the app of the
 * main button. It follows the choice of the menu at once.
 */
export function useOpenInEditor(thread: string) {
  const editors = useEditors()
  const [last, setLast] = React.useState(readLast)
  const current = pickEditor(editors, last)
  const open = React.useCallback(
    (editor: Editor | undefined, target?: OpenTarget) => {
      if (editor === undefined) return
      setLast(editor.id)
      void openInEditor(thread, editor, target)
    },
    [thread],
  )
  // A link of a message: the app used last at the time of the click, so a
  // choice in the menu of the details card counts at once.
  const openLast = React.useCallback(
    (target?: OpenTarget) => open(pickEditor(editors, readLast()), target),
    [editors, open],
  )
  return { editors, current, open, openLast }
}

/**
 * Opens a path of the thread: a Changes row, relative to the top of the
 * repository. The thread view gives it only in the shell, for a thread of
 * this Mac. With no value, a row has no Open button.
 */
export const OpenPathContext = React.createContext<
  ((target: OpenTarget & { path: string }) => void) | null
>(null)
