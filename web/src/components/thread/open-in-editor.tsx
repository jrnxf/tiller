// "Open in" of the details card (desktop shell issue 17): two parts. The
// main part opens the folder of the thread in the app used last, and the
// menu picks another app. ⌘O (`open-in-editor` of the key table) does what
// the main part does. Only the shell shows it, for a thread of this Mac.

import { ChevronDownIcon, CodeIcon, FolderOpenIcon } from "lucide-react"
import * as React from "react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useOpenInEditor } from "@/lib/editor"
import { keyAria, keyLabel, keyRow, matchesKey } from "@/lib/keys"
import { openLayer } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

import type { Editor } from "../../../../desktop/contract"

/** The icon of an app: its own, or a folder for Finder. */
export function EditorIcon({ editor }: { editor: Editor | undefined }) {
  if (editor?.icon !== null && editor?.icon !== undefined) {
    return <img src={editor.icon} alt="" className="size-4 rounded-xs" />
  }
  return editor?.id === "finder" ? <FolderOpenIcon /> : <CodeIcon />
}

/** ⌘O opens the thread in the app used last, also while the card is closed. */
export function useOpenInEditorKey(thread: string | null): void {
  const { openLast } = useOpenInEditor(thread ?? "")
  React.useEffect(() => {
    if (thread === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      if (!matchesKey(event, "open-in-editor")) return
      if (document.querySelector(openLayer) !== null) return
      event.preventDefault()
      openLast()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [thread, openLast])
}

const PART =
  "rounded-sm underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"

/** "Open in Finder", with the other apps in its menu. */
export function OpenIn({ thread }: { thread: string }) {
  const { editors, current, open } = useOpenInEditor(thread)
  const chord = keyRow("open-in-editor").chord
  // The list loads once per start, and it is at the end of its line.
  if (current === undefined) return null
  return (
    <span data-slot="open-in-editor" className="flex min-w-0 gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-command="open-in-editor"
              aria-label={`Open in ${current.name}`}
              aria-keyshortcuts={keyAria(chord)}
              onClick={() => open(current)}
              className={cn(PART, "max-w-34 truncate hover:underline")}
            />
          }
        >
          Open in {current.name}
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">
          Open in {current.name}
          <Kbd>{keyLabel(chord)}</Kbd>
        </TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              data-command="open-in-another-app"
              aria-label="Open in another app"
              className={cn(
                PART,
                "-mr-1 flex size-5 items-center justify-center text-muted-foreground hover:bg-muted aria-expanded:bg-muted",
              )}
            />
          }
        >
          <ChevronDownIcon className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          {editors.map((editor) => (
            <DropdownMenuItem key={editor.id} onClick={() => open(editor)}>
              <EditorIcon editor={editor} />
              {editor.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}
