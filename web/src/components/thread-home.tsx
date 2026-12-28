// "Show folder" of a thread with no folder (no-folder threads spec 4.3): the
// folder where its agent works, which nothing else in the app names. The row
// menu and the Details of the thread panel show it. In the shell, a thread of
// this Mac opens it in Finder. Elsewhere a dialog gives its path.
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { CopyIcon } from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { toast } from "@/components/ui/toast"
import { atDoor, shell } from "@/lib/shell"

import type { ThreadHome, ThreadPlace } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** The stable id of "Show folder", wherever it shows. */
export const SHOW_FOLDER = "thread-show-folder"

/** "1 file", "12 files", or "10,000+ files" past the count of the runner. */
export function filesText({
  files,
  more,
}: Pick<ThreadHome, "files" | "more">): string {
  if (files === 0) return "No files"
  const count = `${files.toLocaleString("en-US")}${more === true ? "+" : ""}`
  return `${count} ${files === 1 && more !== true ? "file" : "files"}`
}

/**
 * The own folder of a thread. `home` is null until the read answers, and for
 * a thread that has none. A read that fails gives none too: the folder is an
 * extra, so nothing shows in its place.
 */
export function useThreadHome({
  thread,
  place,
  client,
  part,
  state,
}: {
  thread: string | undefined
  place: ThreadPlace | undefined
  client: () => Promise<ProtocolClient | null>
  /** The reader: each one reads when it needs to. */
  part: "menu" | "panel"
  /** A new value reads the folder again, and the last answer stays. */
  state?: string | undefined
}) {
  // The door of a runner has no path for the folder of a chat.
  const asks =
    !atDoor &&
    thread !== undefined &&
    place !== undefined &&
    place.folder === undefined
  const { data, isPending, refetch } = useQuery({
    queryKey: ["thread-home", thread, part, state],
    queryFn: async ({ signal }) =>
      thread === undefined
        ? null
        : ((await (await client())?.threadHome(thread, signal)) ?? null),
    enabled: asks,
    placeholderData: keepPreviousData,
    retry: false,
    refetchOnWindowFocus: false,
  })
  return {
    home: asks ? (data ?? null) : null,
    /** False while the first read runs. */
    settled: !asks || !isPending,
    refresh: () => {
      if (asks) void refetch()
    },
  }
}

const REFUSALS: Record<string, string> = {
  runner_unreachable: "The runner of this Mac does not answer.",
  folder_gone: "The folder is gone.",
}

/** Shows the folder of a thread of this Mac in Finder. */
async function showInFinder(thread: string): Promise<void> {
  const result = await shell
    ?.showThreadHome(thread)
    .catch(() => ({ ok: false as const, code: "failed" }))
  if (result === undefined || result.ok) return
  toast.add({
    title: "Could not show the folder",
    description: REFUSALS[result.code] ?? "Nothing opened.",
    timeout: 8_000,
  })
}

/**
 * What "Show folder" does: Finder for a thread of this Mac in the shell, else
 * the dialog, which the caller draws.
 */
export function useShowFolder({
  thread,
  home,
  thisMac,
}: {
  thread: string
  home: ThreadHome | null
  thisMac: boolean
}): { show: () => void; dialog: React.ReactNode } {
  const [open, setOpen] = React.useState(false)
  return {
    show: () => {
      if (shell !== undefined && thisMac) void showInFinder(thread)
      else setOpen(true)
    },
    dialog: home !== null && (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-slot="thread-folder-dialog">
          <DialogHeader>
            <DialogTitle>Folder of this chat</DialogTitle>
            <DialogDescription>
              {filesText(home)}, on the Mac that runs the chat.
            </DialogDescription>
          </DialogHeader>
          <code className="rounded-md bg-muted px-3 py-2 font-mono text-xs leading-5 wrap-anywhere select-all">
            {home.path}
          </code>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                navigator.clipboard.writeText(home.path).then(
                  () => toast.add({ title: "Path copied", timeout: 3_000 }),
                  () =>
                    toast.add({
                      title: "Could not copy the path",
                      description: "Select it in the dialog.",
                      timeout: 8_000,
                    }),
                )
              }}
            >
              <CopyIcon aria-hidden />
              Copy path
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
  }
}
