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
import { cn } from "@/lib/utils"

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
  // The dialogs stand outside the rows: a machine that goes off takes the rows
  // away, and an open dialog keeps its text and says why an act failed.
  const [trusting, setTrusting] = React.useState({ open: false, start: "" })
  const [removing, setRemoving] = React.useState<{
    open: boolean
    folder: MachineFolder | null
  }>({ open: false, folder: null })
  // The path that the machine trusts, when no new row shows what was typed.
  const [note, setNote] = React.useState<string | null>(null)
  const openTrust = (start: string) => {
    setNote(null)
    setTrusting({ open: true, start })
  }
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
              folder={folder}
              onTrust={() => openTrust(folder.folder)}
              onRemove={() => {
                setNote(null)
                setRemoving({ open: true, folder })
              }}
            />
          ))}
          <SettingRow
            data-slot="machine-folder-add"
            title="Add a repository"
            description={
              <span role="status" className="wrap-anywhere">
                {note ?? `New threads on ${name} can start in it.`}
              </span>
            }
          >
            <Button variant="outline" size="sm" onClick={() => openTrust("")}>
              Add…
            </Button>
          </SettingRow>
        </>
      )}
      <Dialog
        open={trusting.open}
        onOpenChange={(open) => setTrusting((last) => ({ ...last, open }))}
      >
        <DialogContent data-slot="machine-folder-dialog">
          <FolderForm
            machine={machine}
            name={name}
            on={on}
            off={off}
            folders={data ?? []}
            start={trusting.start}
            onNote={setNote}
            onDone={() => setTrusting((last) => ({ ...last, open: false }))}
          />
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={removing.open}
        onOpenChange={(open) => setRemoving((last) => ({ ...last, open }))}
      >
        <AlertDialogContent data-slot="machine-folder-remove-confirm">
          {removing.folder !== null && (
            <RemoveForm
              machine={machine}
              name={name}
              on={on}
              off={off}
              folder={removing.folder}
              onDone={() => setRemoving((last) => ({ ...last, open: false }))}
            />
          )}
        </AlertDialogContent>
      </AlertDialog>
    </SettingsGroup>
  )
}

function FolderRow({
  folder,
  onTrust,
  onRemove,
}: {
  folder: MachineFolder
  onTrust: () => void
  onRemove: () => void
}) {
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
        </>
      }
    >
      <div className="flex gap-2">
        {folder.exists && !folder.covered && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Trust ${path}`}
            onClick={onTrust}
          >
            Trust
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          aria-label={`Remove ${path}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
    </SettingRow>
  )
}

type FormProps = Machine & {
  /** The machine answers, so an act can work. */
  on: boolean
  /** Why it does not answer, or null. */
  off: string | null
  onDone: () => void
}

/** Why the last act failed, else why no act can work now. */
function FormNote({ error, off }: { error: Error | null; off: string | null }) {
  const text = error?.message ?? off
  if (text === null) return null
  return (
    <p
      role="alert"
      className={cn(
        "text-xs wrap-anywhere",
        error === null ? "text-muted-foreground" : "text-destructive",
      )}
    >
      {text}
    </p>
  )
}

function RemoveForm({
  machine,
  name,
  on,
  off,
  folder,
  onDone,
}: FormProps & { folder: MachineFolder }) {
  const remove = useRemoveMachineFolder(machine, name)
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Remove this folder?</AlertDialogTitle>
        <code className="block rounded-md bg-muted px-2 py-1.5 text-left font-mono text-xs break-all">
          {folder.folder}
        </code>
        <AlertDialogDescription>
          {folder.losesTrust &&
            `${name} no longer trusts it, and a turn that runs in it stops. `}
          Its threads and its files stay.
        </AlertDialogDescription>
        <FormNote error={remove.error} off={off} />
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          disabled={!on || remove.isPending}
          onClick={() => remove.mutate(folder.id, { onSuccess: onDone })}
        >
          {remove.isPending && <Spinner />}
          Remove
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  )
}

/** The path and the trust in one step, so a wrong path stays to correct. */
function FolderForm({
  machine,
  name,
  on,
  off,
  folders,
  start,
  onNote,
  onDone,
}: FormProps & {
  /** The list of the machine now. */
  folders: readonly MachineFolder[]
  /** The path in the field when the dialog opens. */
  start: string
  onNote: (note: string) => void
}) {
  const trust = useTrustMachineFolder(machine, name)
  const [text, setText] = React.useState(start)
  const path = text.trim()
  // The runner takes only a full path. It does not know the shell's `~`.
  const relative = path !== "" && !path.startsWith("/")
  const ready = on && path !== "" && !relative && !trust.isPending
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready) return
        trust.mutate(path, {
          onSuccess: ({ folder }) => {
            onDone()
            // No new row shows the path that the owner typed: it is a link to
            // another folder, or the list had the folder.
            const row = folders.find((one) => one.folder === folder)
            if (folder === path && (row === undefined || start !== "")) return
            onNote(`${row?.covered ? "Already trusted" : "Trusted"}: ${folder}`)
          },
        })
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
          readOnly={trust.isPending}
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
      <FormNote error={trust.error} off={off} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready}>
          {trust.isPending && <Spinner />}
          {start === "" ? "Trust and add" : "Trust"}
        </Button>
      </DialogFooter>
    </form>
  )
}
