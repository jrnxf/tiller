import * as React from "react"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

// "Trust this folder?" (thread screens spec 5.13, issues 06 and 12): before
// the first thread in a folder that the owner has not trusted, and after
// "Add a repository" of the Repositories screen. "Cancel" sends nothing.
import type { RepositorySetup } from "@jrnxf/tiller/chat/protocol"

/** What the trust of a folder allows. */
export const TRUST_WARNING =
  "The agent runs the hooks and the MCP servers of this repository on its first turn. Its settings can also give the agent more access, or let it run commands with no question. Only trust a folder whose code you know."

export function TrustDialog({
  folder,
  setup = null,
  action,
  slot,
  pending,
  error,
  onCancel,
  onTrust,
}: {
  /** The folder to trust. Null: the dialog is closed. */
  folder: string | null
  /**
   * The setup script of the folder, which the trust approves (runner issue
   * 30). Null: the folder has none, or the caller shows none.
   */
  setup?: RepositorySetup | null
  /** The label of the trust button: "Trust and start" or "Trust and add". */
  action: string
  /** The `data-slot` of the dialog. */
  slot: string
  /** The mark is on its way to the runner. */
  pending: boolean
  /** The refusal of the runner that keeps the dialog open. */
  error: string | null
  onCancel: () => void
  onTrust: (folder: string, setup: RepositorySetup | null) => void
}) {
  // The path and the steps stay while the dialog closes, so its text does
  // not jump.
  const [shown, setShown] = React.useState(folder)
  if (folder !== null && folder !== shown) setShown(folder)
  const [steps, setSteps] = React.useState(setup)
  if (folder !== null && setup !== steps) setSteps(setup)
  return (
    <AlertDialog
      open={folder !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogContent data-slot={slot}>
        <AlertDialogHeader>
          <AlertDialogTitle>Trust this folder?</AlertDialogTitle>
          <code className="block rounded-md bg-muted px-2 py-1.5 text-left font-mono text-xs break-all">
            {shown}
          </code>
          <AlertDialogDescription>{TRUST_WARNING}</AlertDialogDescription>
          {steps !== null && (
            <>
              <p className="text-sm text-muted-foreground">
                It also approves the setup script of new worktrees:
              </p>
              <SetupSteps setup={steps} />
            </>
          )}
          {error !== null && (
            <p
              role="alert"
              data-slot={`${slot}-error`}
              className="text-sm wrap-anywhere text-destructive"
            >
              {error}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            autoFocus
            disabled={pending}
            onClick={() => {
              if (folder !== null) onTrust(folder, setup)
            }}
          >
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** One word of an argv, quoted when a shell would split it. */
function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word)
    ? word
    : `'${word.replaceAll("'", "'\\''")}'`
}

/** The steps of a setup script, each with its name and its argv. */
export function SetupSteps({ setup }: { setup: RepositorySetup }) {
  return (
    <ol
      data-slot="new-thread-setup-steps"
      className="grid max-h-48 w-full gap-1 overflow-y-auto rounded-md bg-muted px-2 py-1.5 text-left"
    >
      {setup.steps.map((step, index) => (
        // The steps are a fixed list: the index is their key.
        <li key={index} className="min-w-0 text-xs">
          <span className="font-medium">{step.name}</span>
          <code className="block font-mono break-all text-muted-foreground">
            {step.run.map(shellWord).join(" ")}
          </code>
        </li>
      ))}
    </ol>
  )
}
