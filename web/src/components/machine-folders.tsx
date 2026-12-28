// The folders of each machine that the owner added over SSH, in the
// Repositories section (no-server issue 23): the list, "Add", "Trust" and
// "Remove". The folder dialog of this Mac cannot show the disk of another
// machine, so the owner types the path. A page at a door shows none of this:
// only the socket of a machine trusts a folder (runner rule 9).
import { Field } from "@base-ui/react/field"
import { repositoryLabel } from "@jrnxf/tiller/chat/client"
import * as React from "react"

import {
  useMachineFolders,
  useRemoveMachineFolder,
  useTrustMachineFolder,
  type MachineFolder,
} from "@/api/machine-folders"
import { useOtherMachines } from "@/api/other-machines"
import { useRunnerView, viewLine } from "@/components/runner-state"
import {
  SettingRow,
  SettingRowSkeleton,
  SettingsGroup,
} from "@/components/settings-row"
import { TRUST_WARNING } from "@/components/trust-dialog"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { shell } from "@/lib/shell"

/** The machine of a group: the key of its source, and its name. */
type Machine = { machine: string; name: string }

/** One group for each added machine. */
export function MachineFolderGroups({ className }: { className?: string }) {
  const machines = useOtherMachines()
  if (shell === undefined) return null
  return machines.map(({ key, name }) => (
    <MachineFolderGroup
      key={key}
      machine={key}
      name={name}
      className={className}
    />
  ))
}

function MachineFolderGroup({
  machine,
  name,
  className,
}: Machine & { className?: string }) {
  const view = useRunnerView(machine)
  const on = view.state === "ok"
  const { data, isError, refetch } = useMachineFolders(machine, on)
  const off = viewLine(view, machine, name)
  return (
    <SettingsGroup
      label={`Folders on ${name}`}
      data-slot="machine-folders"
      className={className}
    >
      {off !== null ? (
        <p
          data-slot="machine-folders-off"
          className="flex min-h-13 items-center py-2 text-ui text-muted-foreground"
        >
          {off}
        </p>
      ) : data === undefined && !isError ? (
        <SettingRowSkeleton />
      ) : !data ? (
        <p
          role="alert"
          className="flex min-h-13 flex-wrap items-center gap-2 py-2 text-ui text-destructive"
        >
          The folders did not load.
          <Button size="xs" variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        </p>
      ) : (
        <>
          {data.map((folder) => (
            <FolderRow
              key={folder.id}
              machine={machine}
              name={name}
              folder={folder}
            />
          ))}
          <AddFolderRow machine={machine} name={name} />
        </>
      )}
    </SettingsGroup>
  )
}

function FolderRow({
  machine,
  name,
  folder,
}: Machine & { folder: MachineFolder }) {
  const remove = useRemoveMachineFolder(machine, name)
  const [confirming, setConfirming] = React.useState(false)
  const [trusting, setTrusting] = React.useState(false)
  const state = !folder.exists
    ? "The folder is gone"
    : folder.covered
      ? null
      : "Not trusted"
  const { folder: path, repository } = folder
  return (
    <SettingRow
      data-slot="machine-folder-row"
      data-folder={path}
      title={
        repositoryLabel({ folder: path, ...(repository && { repository }) }) ??
        path
      }
      description={
        <>
          <span className="font-mono wrap-anywhere">{path}</span>
          {state !== null && ` · ${state}`}
          {remove.isError && (
            <span role="alert" className="block text-destructive">
              {remove.error.message}
            </span>
          )}
        </>
      }
    >
      <div className="flex gap-2">
        {folder.exists && !folder.covered && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Trust ${path}`}
            onClick={() => setTrusting(true)}
          >
            Trust
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          aria-label={`Remove ${path}`}
          disabled={remove.isPending}
          onClick={() => setConfirming(true)}
        >
          Remove
        </Button>
      </div>
      <FolderDialog
        machine={machine}
        name={name}
        start={path}
        open={trusting}
        onOpenChange={setTrusting}
      />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-slot="machine-folder-remove-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this folder?</AlertDialogTitle>
            <code className="block rounded-md bg-muted px-2 py-1.5 text-left font-mono text-xs break-all">
              {path}
            </code>
            <AlertDialogDescription>
              {folder.losesTrust &&
                `${name} no longer trusts it, and a turn that runs in it stops. `}
              Its threads and its files stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                remove.mutate(folder.id)
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingRow>
  )
}

function AddFolderRow({ machine, name }: Machine) {
  const [open, setOpen] = React.useState(false)
  return (
    <SettingRow
      data-slot="machine-folder-add"
      title="Add a repository"
      description={`New threads on ${name} can start in it.`}
    >
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Add…
      </Button>
      <FolderDialog
        machine={machine}
        name={name}
        start=""
        open={open}
        onOpenChange={setOpen}
      />
    </SettingRow>
  )
}

type FolderDialogProps = Machine & {
  /** The path in the field when the dialog opens. */
  start: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

function FolderDialog({ open, onOpenChange, ...form }: FolderDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="machine-folder-dialog">
        <FolderForm {...form} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

/** The path and the trust in one step, so a wrong path stays to correct. */
function FolderForm({
  machine,
  name,
  start,
  onDone,
}: Omit<FolderDialogProps, "open" | "onOpenChange"> & { onDone: () => void }) {
  const trust = useTrustMachineFolder(machine, name)
  const [text, setText] = React.useState(start)
  const path = text.trim()
  // The runner takes only a full path. It does not know the shell's `~`.
  const relative = path !== "" && !path.startsWith("/")
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (path === "" || relative || trust.isPending) return
        trust.mutate(path, { onSuccess: onDone })
      }}
    >
      <DialogHeader>
        <DialogTitle>Trust a folder on {name}?</DialogTitle>
        <DialogDescription>{TRUST_WARNING}</DialogDescription>
      </DialogHeader>
      <Field.Root invalid={relative} className="flex flex-col gap-1.5">
        <Field.Label className="text-ui leading-4 font-medium">
          Folder
        </Field.Label>
        <Input
          name="folder"
          value={text}
          autoFocus
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="/home/user/app"
          disabled={trust.isPending}
          onChange={(event) => {
            trust.reset()
            setText(event.target.value)
          }}
        />
        <Field.Description className="text-xs leading-4 text-muted-foreground">
          The full path on {name}. It starts with{" "}
          <code className="font-mono">/</code>.
        </Field.Description>
      </Field.Root>
      {trust.isError && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {trust.error.message}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={path === "" || relative || trust.isPending}
        >
          {trust.isPending && <Spinner />}
          {start === "" ? "Trust and add" : "Trust"}
        </Button>
      </DialogFooter>
    </form>
  )
}
