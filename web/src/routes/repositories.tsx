// The repositories of the thread list and of the runner.
import {
  CLAUDE_PROVIDER,
  modeName,
  repositoryMode,
  TRUST_RUNNER_DOWN,
  trustFolder,
  type AppSettings,
} from "@jrnxf/tiller/chat/client"
import { useQueryClient } from "@tanstack/react-query"
import { PlusIcon } from "lucide-react"
import * as React from "react"

import { useAddsAtDoor } from "@/api/machine-folders"
import {
  appChooseFolder,
  useAppSettings,
  type ChooseFolder,
} from "@/api/new-thread-ports"
import { HOME } from "@/api/other-machines"
import { useOwnMachine } from "@/api/own-machine"
import {
  protocolClient,
  protocolRepositoriesQuery,
  useRunnerFolders,
} from "@/api/protocol-source"
import { readsMacRunner } from "@/api/runner-settings"
import { type RepositoryRow } from "@/api/workspace-view"
import { useRepositoryRows } from "@/app/repository-rows"
import { GitCommandsGroup } from "@/components/git-commands-setting"
import {
  AddAtDoorDialog,
  AddOnMacLine,
  MachineFolderGroups,
} from "@/components/machine-folders"
import { PageHeader } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { useSettings } from "@/components/settings/use-settings"
import { TrustDialog } from "@/components/trust-dialog"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { OpenGroupContext, WorkspaceColumn } from "@/components/workspace/parts"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

/**
 * The columns: the mark, the name, where threads run, the default mode, the
 * open threads. A narrow window hides the mode.
 */
const columns =
  "grid grid-cols-[1rem_minmax(0,1fr)_7rem_4rem] items-center gap-x-3 sm:grid-cols-[1rem_minmax(0,1fr)_7.5rem_7.5rem_4rem]"

/** A cell that a narrow window hides. */
const wideCell = "hidden truncate text-xs text-muted-foreground sm:block"

const head = "truncate text-xs font-medium text-muted-foreground"

/**
 * The default mode of the new threads of a row: its own setting, else the
 * default of the provider. A folder with no repository has no setting.
 */
function modeOf(settings: AppSettings, row: RepositoryRow): string {
  return modeName(
    repositoryMode(settings, row.repository ?? undefined, CLAUDE_PROVIDER) ??
      CLAUDE_PROVIDER.defaultMode,
  )
}

/**
 * The name of a row. A repository opens its detail in the settings dialog,
 * and the button covers the row. A folder with no repository has no detail
 * (spec 5.14).
 */
function RowName({ row }: { row: RepositoryRow }) {
  const settings = useSettings()
  const name = "truncate text-left text-ui font-medium"
  const repository = row.repository
  if (repository === null) {
    return (
      <span className={name} title={row.key}>
        {row.label}
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={() =>
        settings.go({
          kind: "section",
          section: "repositories",
          detail: repository,
        })
      }
      data-slot="repository-settings-link"
      title={row.key}
      aria-label={`The settings of ${row.label}`}
      className={cn(
        name,
        "rounded-sm outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50",
      )}
    >
      {row.label}
    </button>
  )
}

function Row({ row, mode }: { row: RepositoryRow; mode: string }) {
  const open = React.useContext(OpenGroupContext)
  const machine = useOwnMachine(row.machine)
  return (
    <li
      data-slot="repository-row"
      data-repository={row.key}
      className={cn(
        columns,
        "group/row relative h-9.5 rounded-md px-2 hover:bg-muted/60",
      )}
    >
      <RepoMark
        label={row.label}
        repository={row.repository ?? undefined}
        machine={row.machine}
      />
      <RowName row={row} />
      <span className="truncate text-xs text-muted-foreground">
        {machine.label}
      </span>
      <span data-slot="repository-mode" className={wideCell}>
        {mode}
      </span>
      <span className="relative z-10 flex h-full items-center justify-end">
        <span
          data-slot="repository-open"
          className={cn(
            "text-ui num",
            row.open === 0 && "text-muted-foreground",
            row.open > 0 &&
              "group-focus-within/row:invisible group-hover/row:invisible pointer-coarse:invisible",
          )}
        >
          {row.open}
        </span>
        {row.open > 0 && (
          // A touch screen has no hover, so the button shows there all the time.
          <span className="absolute right-0 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
            <Button
              variant="outline"
              size="xs"
              data-slot="repository-open-action"
              aria-label={`Open the threads of ${row.label}`}
              // 24px, with taps in the 38px of the row on a touch screen:
              // the rows have no space between them.
              className="relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2"
              onClick={() => open(row.key)}
            >
              Open
            </Button>
          </span>
        )}
      </span>
    </li>
  )
}

function Head() {
  return (
    <div className={cn(columns, "h-7 px-2")}>
      <span />
      <span className={head}>Repository</span>
      <span className={head}>New threads run on</span>
      <span className={cn(head, "hidden sm:block")}>Default mode</span>
      <span className={cn(head, "text-right")}>Open</span>
    </div>
  )
}

/** The line when the runner does not answer "Trust and add". */
const ADD_RUNNER_DOWN =
  "The runner did not answer. Add it again when it answers."

/** A step of "Add a repository" that can fail, with a toast of its own. */
type AddStep = "folder" | "add" | "list"

/** The id of the toast that each step shows now, if any. */
const shownToast: Partial<Record<AddStep, string>> = {}

/**
 * The number of the last "Trust and add" that reached its toasts. It sits
 * beside `shownToast`, so an add on a screen the owner left and came back to
 * still sees the newer add.
 */
let latestAdd = 0

/** Closes the toast of a step, if one shows. */
function closeAddToast(step: AddStep) {
  const id = shownToast[step]
  if (id === undefined) return
  delete shownToast[step]
  toast.close(id)
}

/**
 * Why an add or the list read after it failed, in a toast: it shows at any
 * scroll of the list, it moves no row, and it has a Close button. It stays
 * until Close, because a failed add puts no row in the list, and a screen
 * reader reads it at once. A repeat closes the old toast and adds a new one
 * with a new id, so it shows again and is read out again, and one Close
 * still clears it.
 */
function addFailed(step: AddStep, title: string, failure: unknown) {
  closeAddToast(step)
  shownToast[step] = toast.add({
    title,
    description: failure instanceof Error ? failure.message : String(failure),
    timeout: 0,
    priority: "high",
  })
}

/**
 * On a phone only the plus shows, with the same name: the words do not fit
 * beside the title there.
 */
function AddButton(
  props: Pick<React.ComponentProps<typeof Button>, "onClick" | "ref">,
) {
  const phone = useIsPhone()
  return (
    <Button
      variant="outline"
      size={phone ? "icon-sm" : "sm"}
      data-slot="add-repository"
      aria-label="Add a repository"
      // 28px, with taps in 44px on a touch screen.
      className="relative pointer-coarse:after:absolute pointer-coarse:after:-inset-2.25"
      {...props}
    >
      {phone ? <PlusIcon aria-hidden /> : "Add a repository"}
    </Button>
  )
}

/**
 * "Add a repository" (thread screens issue 12, item 4): the folder dialog,
 * then "Trust this folder?", then the runner's mark. The new row comes from
 * the list read again. A source with no list hides the button.
 */
function AddRepository({ chooseFolder }: { chooseFolder: ChooseFolder }) {
  const queries = useQueryClient()
  const [folder, setFolder] = React.useState<string | null>(null)
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function choose() {
    try {
      const picked = await chooseFolder()
      // The dialog opened, also when the owner cancels it, so an old failure
      // to open it no longer holds.
      closeAddToast("folder")
      if (picked === null) return
      setError(null)
      setFolder(picked)
    } catch (failure) {
      addFailed("folder", "The folder dialog did not open.", failure)
    }
  }

  async function trust(path: string) {
    if (pending) return
    setPending(true)
    setError(null)
    const client = await protocolClient()
    const outcome =
      client === null
        ? ({ kind: "start" } as const)
        : await trustFolder(path, (one) => client.addRepository(one, true))
    setPending(false)
    if (outcome.kind === "stay") {
      setError(outcome.message)
      return
    }
    // An older add whose list read ends later must not close the toasts of
    // this one. A "stay" touches no toast, so it takes no number.
    const run = ++latestAdd
    setFolder(null)
    if (outcome.kind === "close") {
      addFailed(
        "add",
        "The repository was not added.",
        outcome.message === TRUST_RUNNER_DOWN
          ? ADD_RUNNER_DOWN
          : outcome.message,
      )
    }
    // The new row comes from the list read again. A read that fails keeps
    // the last rows and the button, and says so in a toast, unless the add
    // failed first: its toast says more, and a runner that is down fails
    // both.
    await queries.invalidateQueries(protocolRepositoriesQuery)
    const read = queries.getQueryState(protocolRepositoriesQuery.queryKey)
    if (outcome.kind === "close") return
    // A newer add started while this read ran: its outcome rules the
    // toasts.
    if (run !== latestAdd) return
    // The add worked, so an old "not added" leaves, also when the read
    // failed. With a read that worked it leaves in the frame of the new row.
    closeAddToast("add")
    if (read?.status === "error") {
      addFailed("list", "The list did not load again.", read.error)
      return
    }
    // The read worked: the new row shows, so an old read failure leaves
    // with it.
    closeAddToast("list")
  }

  return (
    <>
      <AddButton onClick={() => void choose()} />
      <TrustDialog
        folder={folder}
        action="Trust and add"
        slot="add-repository-trust"
        pending={pending}
        error={error}
        onCancel={() => setFolder(null)}
        onTrust={(path) => void trust(path)}
      />
    </>
  )
}

/**
 * The same in a browser: the form for the path, which holds the trust step. The
 * new row comes from the list read again. A folder that makes no new row gets a
 * toast: the list has it, or another folder of its repository.
 */
function AddAtDoor({ rows }: { rows: readonly RepositoryRow[] }) {
  const [open, setOpen] = React.useState(false)
  const opener = React.useRef<HTMLButtonElement>(null)
  const listed = useRunnerFolders()
  return (
    <>
      <AddButton ref={opener} onClick={() => setOpen(true)} />
      <AddAtDoorDialog
        open={open}
        onOpenChange={setOpen}
        onAdded={({ folder, repository }) => {
          const known = listed?.some((one) => one.folder === folder) === true
          const merged =
            typeof repository === "string" &&
            rows.some((one) => one.repository === repository)
          if (!known && !merged) return
          toast.add({
            title: known ? "Already in the list" : "Added to its repository",
            description: folder,
          })
        }}
        finalFocus={opener}
      />
    </>
  )
}

export function RepositoriesScreen() {
  const { rows, settled } = useRepositoryRows()
  const settings = useAppSettings()
  // Null when the source has no runner list: then "Add a repository" hides.
  const runnerFolders = useRunnerFolders()
  const addsAtDoor = useAddsAtDoor(HOME)
  // The rows wait for each read of them, so none comes in under the
  // owner's pointer.
  if (!settled) return <RepositoriesSkeleton />
  return (
    <div data-screen="repositories" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Repositories">
        {runnerFolders !== null && appChooseFolder !== null && (
          <AddRepository chooseFolder={appChooseFolder} />
        )}
        {addsAtDoor === true && <AddAtDoor rows={rows} />}
      </PageHeader>
      <WorkspaceColumn>
        {rows.length === 0 ? (
          <p
            data-slot="repositories-empty"
            className="rounded-xl border px-3.5 py-5 text-ui leading-5 text-muted-foreground"
          >
            No repositories yet. The repository or folder of each new thread
            shows here.
          </p>
        ) : (
          <>
            <Head />
            <ul className="flex flex-col">
              {rows.map((row) => (
                <Row key={row.key} row={row} mode={modeOf(settings, row)} />
              ))}
            </ul>
          </>
        )}
        {/* The approvals live on the runner of this Mac (runner spec 5.11). */}
        {readsMacRunner && <GitCommandsGroup className="mt-6" />}
        <MachineFolderGroups className="mt-6" />
        <AddOnMacLine className="mt-6 px-2 text-ui leading-5" />
      </WorkspaceColumn>
    </div>
  )
}

/** The Repositories screen while the threads load: the table at its size. */
export function RepositoriesSkeleton() {
  return (
    <div
      data-screen="repositories"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Repositories" />
      <WorkspaceColumn>
        <Head />
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className={cn(columns, "h-9.5 px-2")}>
            <Skeleton className="size-4" />
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-3 w-16" />
            <Skeleton className="hidden h-3 w-14 sm:block" />
            <Skeleton className="h-3.5 w-4 justify-self-end" />
          </div>
        ))}
      </WorkspaceColumn>
    </div>
  )
}
