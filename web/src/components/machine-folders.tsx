// The folders of each machine that the owner added over SSH, in the
// Repositories section (no-server issue 23): the list, "Add", "Trust" and
// "Remove". The folder dialog of this Mac cannot show the disk of another
// machine, so the owner types the path. A page at a door has the same form for
// the machine that serves it, and only to add: the runner takes the folder while
// the owner lets paired devices add one (runner rule 9).
import { Field } from "@base-ui/react/field"
import { repositoryLabel } from "@jrnxf/tiller/chat/client"
import { InfoIcon } from "lucide-react"
import * as React from "react"

import {
  useAddsAtDoor,
  useMachineFolders,
  useRemoveMachineFolder,
  useTrustMachineFolder,
  useTrustRuns,
  type MachineFolder,
} from "@/api/machine-folders"
import { HOME, useOtherMachines } from "@/api/other-machines"
import { useOwnMachine } from "@/api/own-machine"
import {
  PAIRED_FOLDERS,
  PairedFoldersRow,
} from "@/components/paired-folders-row"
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
  DialogClose,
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

import type { Repository } from "@jrnxf/tiller/chat/protocol"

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
          <PairedFoldersRow machine={machine} name={name} />
        </>
      )}
      <FolderDialog
        open={trusting.open}
        onOpenChange={(open) => setTrusting((last) => ({ ...last, open }))}
        content={{ "data-slot": "machine-folder-dialog" }}
        machine={machine}
        name={name}
        on={on}
        off={off}
        title={`Trust a folder on ${name}?`}
        start={trusting.start}
        onTrusted={({ folder }, path) => {
          // No new row shows the path that the owner typed: it is a link to
          // another folder, or the list had the folder.
          const row = data?.find((one) => one.folder === folder)
          const shows = row === undefined || trusting.start !== ""
          if (folder === path && shows) return
          setNote(`${row?.covered ? "Already trusted" : "Trusted"}: ${folder}`)
        }}
      />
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

type FolderFormProps = FormProps & {
  title: string
  /** What the folder is for, before the warning. */
  lead?: string
  /** The path in the field when the dialog opens. */
  start?: string
  /** The machine trusts the folder now. `path`: what the owner typed. */
  onTrusted: (row: Repository, path: string) => void
}

/**
 * The form in its dialog. While the add runs, nothing closes it: the machine
 * can trust the folder after a close, and no text would say so. The add has a
 * time limit, so a silent machine gives the form back.
 */
function FolderDialog({
  open,
  onOpenChange,
  content,
  ...form
}: Omit<FolderFormProps, "onDone"> & {
  open: boolean
  onOpenChange: (open: boolean) => void
  content: React.ComponentProps<typeof DialogContent> & { "data-slot": string }
}) {
  const trust = useTrustMachineFolder(form.machine, form.name)
  const runs = useTrustRuns(form.machine)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !runs()) onOpenChange(next)
      }}
      onOpenChangeComplete={(now) => {
        // The form keeps its reason while it fades out.
        if (!now) trust.reset()
      }}
    >
      <DialogContent {...content}>
        <FolderForm
          {...form}
          trust={trust}
          runs={runs}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

/** The path and the trust in one step, so a wrong path stays to correct. */
function FolderForm({
  name,
  on,
  off,
  title,
  lead,
  start = "",
  trust,
  runs,
  onDone,
  onTrusted,
}: Omit<FolderFormProps, "machine"> & {
  trust: ReturnType<typeof useTrustMachineFolder>
  runs: () => boolean
}) {
  const [text, setText] = React.useState(start)
  const path = text.trim()
  // The runner takes a full path, or one from the home folder of its user.
  const relative = !/^(?:$|\/|~(?:$|\/))/.test(path)
  // For the first seconds with no answer there is no line about it (`off`), so
  // the send goes out and its failure says it.
  const ready =
    (on || off === null) && path !== "" && !relative && !trust.isPending
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || runs()) return
        trust.mutate(path, {
          onSuccess: (row) => {
            onTrusted(row, path)
            onDone()
          },
        })
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {lead !== undefined && `${lead} `}
          {TRUST_WARNING}
        </DialogDescription>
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
          placeholder="~/dev/app"
          readOnly={trust.isPending}
          onChange={(event) => {
            trust.reset()
            setText(event.target.value)
          }}
        />
        <Field.Description className="text-xs leading-4 text-muted-foreground">
          The full path on {name}. It starts with{" "}
          <code className="font-mono">/</code> or{" "}
          <code className="font-mono">~/</code>.
        </Field.Description>
      </Field.Root>
      <FormNote error={trust.error} off={off} />
      <DialogFooter>
        <DialogClose
          disabled={trust.isPending}
          render={<Button variant="outline" />}
        >
          Cancel
        </DialogClose>
        <Button type="submit" disabled={!ready}>
          {trust.isPending && <Spinner />}
          {start === "" ? "Trust and add" : "Trust"}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Where a browser says to add a folder while the switch is off. */
export const ADD_ON_MAC = "Add a repository in tiller on the Mac"

/** Why, with the name of the switch. */
export const ADD_ON_MAC_WHY = `“${PAIRED_FOLDERS}” is off.`

/** The same as one line, for a page with no menu. Null while it is not off. */
export function AddOnMacLine({ className }: { className?: string }) {
  if (useAddsAtDoor(HOME) !== false) return null
  return (
    <p
      data-slot="add-folder-off"
      className={cn("flex gap-1.5 text-muted-foreground", className)}
    >
      <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">
        {ADD_ON_MAC}. {ADD_ON_MAC_WHY}
      </span>
    </p>
  )
}

/**
 * "Add a repository" of a browser: a folder of the machine that serves the
 * page. It stays open when the switch goes off, with the reason in the form.
 */
export function AddAtDoorDialog({
  open,
  onOpenChange,
  onAdded,
  finalFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** `path`: what the owner typed. */
  onAdded: (row: Repository, path: string) => void
  /** Gets the focus when the form closes. */
  finalFocus?: React.ComponentProps<typeof DialogContent>["finalFocus"]
}) {
  const view = useRunnerView(HOME)
  const { inline: name } = useOwnMachine(HOME)
  return (
    <FolderDialog
      open={open}
      onOpenChange={onOpenChange}
      content={{
        "data-slot": "add-folder-dialog",
        // At the top of a phone: the keyboard covers the lower half.
        className:
          "max-sm:top-[calc(1rem+env(safe-area-inset-top))] max-sm:translate-y-0 sm:max-w-100",
        finalFocus,
      }}
      machine={HOME}
      name={name}
      on={view.state === "ok"}
      off={viewLine(view, HOME, name)}
      title="Add a repository"
      lead={`A folder on ${name}. New threads can start in it.`}
      onTrusted={onAdded}
    />
  )
}
