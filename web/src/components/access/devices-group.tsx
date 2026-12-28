// Settings → Devices (sign-in spec 5.11, issue 08): a row for each device
// that can reach the hub, with Rename and Remove, and "Pair a device", which
// opens the pairing sheet. No row shows a credential: the list has none
// (`deviceRowSchema`).
import { shortAge } from "@jrnxf/tiller/chat/client"
import {
  deviceClientOf,
  type DeviceClient,
  type DeviceRow,
} from "@jrnxf/tiller/chat/protocol"
import { useQuery } from "@tanstack/react-query"
import {
  EllipsisIcon,
  GlobeIcon,
  LaptopIcon,
  MonitorSmartphoneIcon,
  PencilIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import {
  CLIENT_LABEL,
  devicesQuery,
  removalWarning,
  useRemoveDevice,
  useRenameDevice,
} from "@/api/access"
import { PairingSheet } from "@/components/access/pairing-sheet"
import { SettingRow } from "@/components/settings-row"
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { useNow } from "@/hooks/use-now"
import { recall, remember } from "@/lib/remember"
import { cn } from "@/lib/utils"
import { PAIR_PATH } from "@/routes/sign-in"

export const CLIENT_ICON: Record<
  DeviceClient | "unknown",
  React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
  browser: GlobeIcon,
  "mac-app": LaptopIcon,
  "phone-app": SmartphoneIcon,
  unknown: MonitorSmartphoneIcon,
}

/** A use in the last minute reads "Now". */
const NOW_MS = 60_000

/** The longest name the hub takes (`deviceRenameSchema`). */
const NAME_MAX = 100

/** "Now", "Last used 2d ago", or "Paired 3h ago" for a device with no use. */
export function lastUsedWords(
  row: Pick<DeviceRow, "current" | "lastUsedAt" | "createdAt">,
  now: number,
): string {
  if (row.current) return "Now"
  if (row.lastUsedAt === null) {
    return `Paired ${shortAge(now - row.createdAt)} ago`
  }
  const age = now - row.lastUsedAt
  return age < NOW_MS ? "Now" : `Last used ${shortAge(age)} ago`
}

const menuTrigger =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-accent aria-expanded:text-foreground [&_svg]:size-4"

function failed(what: string, error: unknown) {
  toast.add({
    title: `Could not ${what}`,
    description: error instanceof Error ? error.message : String(error),
    timeout: 8_000,
  })
}

const REMOVAL_TEXT = {
  last: "You will need the command line of the host to pair again.",
  current:
    "This device signs out, and needs a new pairing code to sign in again.",
  other: "It can no longer reach the hub, and its open pages stop.",
} as const

function DeviceLine({
  row,
  rows,
  now,
}: {
  row: DeviceRow
  /** Each row of the list, for the warning of a removal. */
  rows: readonly DeviceRow[]
  now: number
}) {
  const client = deviceClientOf(row.client)
  const Icon = CLIENT_ICON[client]
  const [renaming, setRenaming] = React.useState(false)
  const [removing, setRemoving] = React.useState(false)
  const remove = useRemoveDevice()
  const rename = useRenameDevice()
  const meta = [CLIENT_LABEL[client], lastUsedWords(row, now)]
  if (row.lastAddress !== null) meta.push(row.lastAddress)
  return (
    <div
      data-slot="device-row"
      data-current={row.current || undefined}
      data-expired={row.expired || undefined}
      className="flex min-h-13 items-center gap-3 py-2 not-first:border-t"
    >
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 grow flex-col gap-0.5">
        <p className="flex min-w-0 items-center gap-2 text-ui leading-5">
          <span
            className={cn(
              "truncate font-medium",
              row.expired && "text-muted-foreground",
            )}
          >
            {row.name}
          </span>
          {row.current && (
            <span
              data-slot="device-current"
              className="shrink-0 rounded-full border px-1.5 text-xs leading-4 text-foreground"
            >
              This device
            </span>
          )}
          {row.expired && (
            <span
              data-slot="device-expired"
              className="shrink-0 rounded-full bg-fg7 px-1.5 text-xs leading-4 text-muted-foreground"
            >
              Expired
            </span>
          )}
        </p>
        <p className="truncate text-xs leading-4.5 text-muted-foreground num">
          {meta.join(" · ")}
        </p>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-slot="device-menu-trigger"
          render={
            <button
              type="button"
              aria-label={`Actions for ${row.name}`}
              className={menuTrigger}
            />
          }
        >
          <EllipsisIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          <DropdownMenuItem onClick={() => setRenaming(true)}>
            <PencilIcon aria-hidden />
            Rename…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => setRemoving(true)}
          >
            <Trash2Icon aria-hidden />
            Remove…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <RenameDeviceDialog
        open={renaming}
        onOpenChange={setRenaming}
        name={row.name}
        onRename={(name) =>
          rename.mutate(
            { id: row.id, name },
            { onError: (error) => failed("rename the device", error) },
          )
        }
      />
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent data-slot="remove-device-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              Remove {row.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {REMOVAL_TEXT[removalWarning(row, rows)]}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setRemoving(false)
                remove.mutate(row.id, {
                  onSuccess: () => {
                    // The hub cleared the cookie of this browser.
                    if (row.current) window.location.replace(PAIR_PATH)
                  },
                  onError: (error) => failed("remove the device", error),
                })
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

function RenameDeviceDialog({
  open,
  onOpenChange,
  name,
  onRename,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  onRename: (name: string) => void
}) {
  const [text, setText] = React.useState(name)
  const [wasOpen, setWasOpen] = React.useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) setText(name)
  }
  const next = text.trim()
  const valid = next !== "" && next.length <= NAME_MAX
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="rename-device-dialog">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!valid) return
            onOpenChange(false)
            if (next !== name) onRename(next)
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename the device</DialogTitle>
            <DialogDescription>
              The name shows in this list and in the alert of a new pairing.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Name"
            value={text}
            maxLength={NAME_MAX}
            onChange={(event) => setText(event.target.value)}
            onFocus={(event) => event.target.select()}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The number of devices on the last visit, kept for the skeleton. */
const DEVICE_ROWS = "settings-device-rows"

/** One skeleton row for each device of the last visit, or one row on a
 * first visit. So the list takes no new space when it loads. */
export function DeviceRowsSkeleton({ name = DEVICE_ROWS }: { name?: string }) {
  const saved = recall<number>(name) ?? 1
  const count = Number.isInteger(saved) ? Math.min(Math.max(1, saved), 100) : 1
  return Array.from({ length: count }, (_, index) => (
    <DeviceRowSkeleton key={index} />
  ))
}

/** One row in the shape of a device row. */
function DeviceRowSkeleton() {
  return (
    <div
      aria-hidden
      className="flex min-h-13 items-center gap-3 py-2 not-first:border-t"
    >
      <Skeleton className="size-4 shrink-0" />
      <div className="flex min-w-0 grow flex-col gap-0.5">
        <span className="flex h-5 items-center">
          <Skeleton className="h-3 w-36" />
        </span>
        <span className="flex h-4.5 items-center">
          <Skeleton className="h-2.5 w-56" />
        </span>
      </div>
      <Skeleton className="size-7 shrink-0" />
    </div>
  )
}

function DeviceRows() {
  const { data, isPending, isError, refetch } = useQuery(devicesQuery)
  const now = useNow()
  React.useEffect(() => {
    if (data) remember(DEVICE_ROWS, data.length)
  }, [data])
  if (isPending) return <DeviceRowsSkeleton />
  if (isError) {
    return (
      <div className="flex min-h-13 items-center gap-3 py-2">
        <p
          role="alert"
          className="grow text-xs leading-4.5 text-muted-foreground"
        >
          The devices did not load.
        </p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    )
  }
  // The current device first, then the newest use.
  const rows = data.toSorted(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt),
  )
  return (
    <>
      {rows.map((row) => (
        <DeviceLine key={row.id} row={row} rows={rows} now={now} />
      ))}
    </>
  )
}

/** The rows of the Devices group, and "Pair a device". */
export function DevicesGroup() {
  const [pairing, setPairing] = React.useState(false)
  return (
    <>
      <DeviceRows />
      <SettingRow
        data-slot="pair-device"
        title="Pair a device"
        description="Show a code to sign in a phone, a browser or a Mac app."
      >
        <Button variant="outline" size="sm" onClick={() => setPairing(true)}>
          Pair a device
        </Button>
      </SettingRow>
      <PairingSheet kind="device" open={pairing} onOpenChange={setPairing} />
    </>
  )
}
