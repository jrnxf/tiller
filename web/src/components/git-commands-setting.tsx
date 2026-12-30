// The Git commands group of the Repositories section (runner spec 5.11): each git shell
// setting that the owner approved on this Mac, with its key, its config
// file, its whole text and its time. "Remove" takes the approval back: the
// runner stops a running turn of that repository, and the next thread asks
// again.
import { commandParts, shortAge } from "@jrnxf/tiller/chat/client"
import * as React from "react"

import {
  useGitCommandApprovals,
  useRemoveGitCommandApproval,
} from "@/api/git-commands"
import { SettingRowSkeleton, SettingsGroup } from "@/components/settings-row"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { GitCommandApproval } from "@jrnxf/tiller/chat/protocol"

/** The group, when the runner of this Mac has approvals to list. */
export function GitCommandsGroup({ className }: { className?: string }) {
  const { data, isPending, isError, refetch } = useGitCommandApprovals()
  // A runner from before the approvals answers 404: no group.
  if (data === null) return null
  return (
    <SettingsGroup
      label="Git commands"
      data-slot="git-commands"
      className={className}
    >
      {isPending ? (
        <SettingRowSkeleton />
      ) : isError || data === undefined ? (
        <p
          role="alert"
          className="flex min-h-13 flex-wrap items-center gap-2 py-2 text-ui text-destructive"
        >
          The approvals did not load.
          <Button size="xs" variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        </p>
      ) : data.length === 0 ? (
        <p className="flex min-h-13 items-center py-2 text-ui text-muted-foreground">
          No git command has your approval. A thread asks when its repository
          sets one.
        </p>
      ) : (
        data.map((approval) => (
          <ApprovalRow key={approval.id} approval={approval} />
        ))
      )}
    </SettingsGroup>
  )
}

function ApprovalRow({ approval }: { approval: GitCommandApproval }) {
  const remove = useRemoveGitCommandApproval()
  const [confirming, setConfirming] = React.useState(false)
  const age = useClockValue((now) => shortAge(now - approval.approvedAt))
  return (
    <div
      role="group"
      aria-label={approval.key}
      data-slot="git-command-approval-row"
      className="grid gap-1.5 py-2 not-first:border-t"
    >
      <div className="flex items-center gap-4">
        <div className="flex min-w-0 grow flex-col gap-0.5">
          <p className="font-mono text-ui leading-5 font-medium wrap-anywhere">
            {approval.key}
          </p>
          <p className="text-xs leading-4.5 text-muted-foreground">
            <span className="font-mono wrap-anywhere">{approval.file}</span>
            <span className="num"> · {age}</span>
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={remove.isPending}
          onClick={() => setConfirming(true)}
        >
          Remove
        </Button>
      </div>
      <pre className="m-0 rounded-md bg-muted px-2 py-1.5 font-mono text-xs/5 wrap-anywhere whitespace-pre-wrap">
        {commandParts(approval.value).map((part, index) => (
          <span
            // The parts are a fixed list for one text: the index is their key.
            key={index}
            className={cn(
              part.hidden && "rounded-sm bg-attn-soft px-0.5 text-attn",
            )}
          >
            {part.text}
          </span>
        ))}
      </pre>
      {remove.isError && (
        <p role="alert" className="text-xs text-destructive">
          {remove.error.message}
        </p>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-slot="git-command-remove-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this approval?</AlertDialogTitle>
            <AlertDialogDescription>
              A turn that runs in this repository stops. The next thread asks
              again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                remove.mutate(approval.id)
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
