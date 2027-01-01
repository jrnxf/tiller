// Settings → Phone (no server spec 1 and 5.3): the switch of the door of the
// runner, its public address with a check, Tailscale as one way to get that
// address, the paired devices, and the push key of the iPhone app. The switch of
// Tailscale lets the runner make or remove its one rule. A command shows only
// where the runner may not run it.
import { shortAge } from "@jrnxf/tiller/chat/client"
import {
  deviceClientOf,
  doorPatchSchema,
  type Door,
  type DoorCheck,
  type DoorPatch,
  type DoorServe,
  type DoorTailscale,
  type RunnerDeviceRow,
} from "@jrnxf/tiller/chat/protocol"
import { useQuery, type UseQueryResult } from "@tanstack/react-query"
import * as React from "react"

import {
  doorCheckQuery,
  doorQuery,
  phoneClient,
  phonePairing,
  phonesQuery,
  tailscaleQuery,
  useChangeDoor,
  useRemovePhone,
  useServeTailscale,
} from "@/api/phone"
import {
  CLIENT_ICON,
  DeviceRowsSkeleton,
  lastUsedWords,
} from "@/components/access/device-rows"
import { PairingSheet } from "@/components/access/pairing-sheet"
import {
  AppleKeySetting,
  AppleKeySkeleton,
} from "@/components/apple-key-setting"
import { PairedFoldersRow } from "@/components/paired-folders-row"
import {
  SettingRow,
  SettingRowSkeleton,
  SettingsGroup,
} from "@/components/settings-row"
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
  CodeBlock,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { useNow } from "@/hooks/use-now"
import { remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

/** The number of devices on the last visit, for the skeleton. */
const PHONE_ROWS = "settings-phone-rows"

const NO_ADDRESS = "Type the address that your phone will open."
const BAD_ADDRESS = "Type an address such as https://mac.example.com."

function failed(what: string) {
  return (error: unknown) =>
    toast.add({
      title: `Could not ${what}`,
      description: error instanceof Error ? error.message : String(error),
      timeout: 8_000,
    })
}

/** The origin of a typed address, or null. A bare name gets `https://`. */
function originOf(typed: string): string | null {
  const text = typed.trim()
  if (text === "") return null
  const url = text.includes("://") ? text : `https://${text}`
  return doorPatchSchema.shape.origin.safeParse(url).data ?? null
}

/** A row that is one field with its Save button. */
function FieldRow({
  slot,
  title,
  description,
  error,
  canSave,
  onSave,
  className,
  ...input
}: {
  slot: string
  title: string
  description: string
  error: string | null
  canSave: boolean
  onSave: () => void
} & React.ComponentProps<typeof Input>) {
  const id = React.useId()
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave) onSave()
      }}
      className="not-first:border-t"
    >
      <SettingRow
        data-slot={slot}
        title={title}
        description={
          <span
            id={id}
            role={error === null ? undefined : "alert"}
            className={error === null ? undefined : "text-destructive"}
          >
            {error ?? description}
          </span>
        }
      >
        <div className="flex min-w-0 items-center gap-2">
          <Input
            aria-label={title}
            aria-describedby={id}
            aria-invalid={error !== null || undefined}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className={cn("h-7", className)}
            {...input}
          />
          <Button type="submit" variant="outline" size="sm" disabled={!canSave}>
            Save
          </Button>
        </div>
      </SettingRow>
    </form>
  )
}

/** What the door does now, under the switch. */
function doorLine(door: Door): { line: string; problem: boolean } {
  if (door.state === "port_taken") {
    return {
      line: `Another program uses port ${door.port}. Type another local port.`,
      problem: true,
    }
  }
  if (door.state === "failed") {
    return {
      line: `The runner cannot listen on port ${door.port}. It tries again.`,
      problem: true,
    }
  }
  return {
    line: "Paired devices can open your threads through the address below.",
    problem: false,
  }
}

function CheckRow({
  door,
  check,
}: {
  door: Door
  check: UseQueryResult<DoorCheck>
}) {
  const { data, isError, isFetching, refetch } = check
  const on = door.state === "on"
  const problem =
    on && (isError || (data !== undefined && data.result !== "ok"))
  const line = !on
    ? "The check runs when the access is on."
    : isError
      ? "The runner did not answer the check."
      : data?.message
  return (
    <SettingRow
      data-slot="phone-check"
      data-result={on ? data?.result : undefined}
      title="Address check"
      description={
        line === undefined ? (
          <span aria-hidden className="flex h-4.5 items-center">
            <Skeleton render={<span />} className="h-3 w-56" />
          </span>
        ) : (
          <span
            role={problem ? "alert" : "status"}
            className={cn("wrap-anywhere", problem && "text-destructive")}
          >
            {line}
          </span>
        )
      }
    >
      <Button
        variant="outline"
        size="sm"
        className="relative"
        disabled={!on || isFetching}
        onClick={() => void refetch()}
      >
        {/* Over the words, so the button keeps its width. */}
        {on && isFetching && <Spinner className="absolute" />}
        <span className={on && isFetching ? "opacity-0" : undefined}>
          Check again
        </span>
      </Button>
    </SettingRow>
  )
}

/** The title and the line of each state. A known address is the title. */
const TAILSCALE_WORDS: Record<
  DoorTailscale["state"],
  { title: string; line: string }
> = {
  missing: {
    title: "Not installed",
    line: "Install it on this Mac and on your phone, or type the address of another HTTPS server that sends its requests to the local port.",
  },
  failed: {
    title: "No answer",
    line: "Tailscale is installed, and its command gave no usable answer.",
  },
  signed_out: {
    title: "Signed out",
    line: "Open Tailscale on this Mac and sign in.",
  },
  stopped: {
    title: "Not connected",
    line: "Open Tailscale on this Mac and connect it.",
  },
  no_certificates: {
    title: "No HTTPS certificates",
    line: "Turn on HTTPS certificates in the DNS page of the Tailscale admin console.",
  },
  no_port: {
    title: "No free port",
    line: "Tailscale serves something else at each HTTPS port that tiller tries. Remove one of those rules first.",
  },
  ready: {
    title: "Ready",
    line: "Turn this on, and your phone can open this Mac at this address.",
  },
  serving: {
    title: "On",
    line: "It sends the requests of your phone to this Mac.",
  },
}

/** The page of Tailscale that solves a state. */
const TAILSCALE_PAGE: Partial<
  Record<DoorTailscale["state"], { label: string; href: string }>
> = {
  missing: { label: "Get Tailscale", href: "https://tailscale.com/download" },
  no_certificates: {
    label: "Open the DNS page",
    href: "https://login.tailscale.com/admin/dns",
  },
}

function PageButton({ label, href }: { label: string; href: string }) {
  return (
    <Button
      variant="outline"
      size="sm"
      nativeButton={false}
      render={
        <a aria-label={label} href={href} target="_blank" rel="noreferrer" />
      }
    >
      {label}
    </Button>
  )
}

function TailscaleRows({
  tailscale,
  door,
  serving,
  pending,
  problem,
  disabled,
  onServe,
  onUse,
}: {
  tailscale: UseQueryResult<DoorTailscale>
  door: Door
  /** What the switch shows, which moves at the click. */
  serving: boolean
  pending: boolean
  /** Why the last click changed nothing. */
  problem: DoorServe["problem"]
  disabled: boolean
  onServe: (on: boolean) => void
  onUse: (origin: string) => void
}) {
  const { data, isError } = tailscale
  if (data === undefined && !isError) return <TailscaleSkeleton />
  const { state, origin } = data ?? { state: "failed" as const, origin: null }
  const page =
    problem?.link == null
      ? TAILSCALE_PAGE[state]
      : { label: "Open Tailscale", href: problem.link }
  return (
    <>
      <SettingRow
        data-slot="phone-tailscale"
        data-state={state}
        title={
          origin === null ? TAILSCALE_WORDS[state].title : new URL(origin).host
        }
        description={
          problem === null ? (
            TAILSCALE_WORDS[state].line
          ) : (
            <span role="alert" className="wrap-anywhere text-destructive">
              {problem.message}
            </span>
          )
        }
      >
        <div className="flex items-center gap-3">
          {/* Its place stays, and a fast change shows none. */}
          <span className="size-4 text-muted-foreground">
            {pending && (
              <span className="flex transition-opacity delay-300 starting:opacity-0">
                <Spinner />
              </span>
            )}
          </span>
          {page !== undefined && <PageButton {...page} />}
          {state === "serving" &&
            origin !== null &&
            door.origin !== null &&
            door.origin !== origin && (
              <Button
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => onUse(origin)}
              >
                Use this address
              </Button>
            )}
          {(state === "ready" || state === "serving") && (
            <Switch
              aria-label="Tailscale HTTPS"
              checked={serving}
              disabled={disabled}
              onCheckedChange={onServe}
            />
          )}
        </div>
      </SettingRow>
      {problem?.command != null && (
        <CodeBlock size="sm" data-slot="phone-command" className="mb-3">
          <div className="flex items-center gap-2 pe-2">
            <CodeBlockContent className="grow">
              {problem.command}
            </CodeBlockContent>
            <CodeBlockCopyButton
              value={problem.command}
              aria-label="Copy the command"
            />
          </div>
        </CodeBlock>
      )}
    </>
  )
}

function TailscaleSkeleton() {
  return (
    <div aria-hidden>
      <SettingRowSkeleton />
    </div>
  )
}

function PhoneRow({ row, now }: { row: RunnerDeviceRow; now: number }) {
  const [removing, setRemoving] = React.useState(false)
  const remove = useRemovePhone()
  const Icon = CLIENT_ICON[deviceClientOf(row.client)]
  const push =
    row.lastPushAt === null
      ? "No push yet"
      : `Last push ${shortAge(now - row.lastPushAt)} ago`
  return (
    <div
      data-slot="phone-row"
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
          {row.expired && (
            <span className="shrink-0 rounded-full bg-fg7 px-1.5 text-xs leading-4 text-muted-foreground">
              Expired
            </span>
          )}
        </p>
        <p className="truncate text-xs leading-4.5 text-muted-foreground num">
          {[phoneClient(row), lastUsedWords(row, now), push].join(" · ")}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Remove ${row.name}`}
        disabled={remove.isPending}
        onClick={() => setRemoving(true)}
      >
        Remove
      </Button>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent data-slot="remove-phone-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              Remove {row.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              It can no longer open your threads, and its open pages stop. It
              needs a new code to pair again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setRemoving(false)
                remove.mutate(row.id, { onError: failed("remove the device") })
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

function PhoneRows({ phones }: { phones: UseQueryResult<RunnerDeviceRow[]> }) {
  const { data, refetch } = phones
  const now = useNow()
  React.useEffect(() => {
    if (data) remember(PHONE_ROWS, data.length)
  }, [data])
  if (data === undefined) {
    if (!phones.isError) return <DeviceRowsSkeleton name={PHONE_ROWS} />
    return (
      <SettingRow
        title="The devices did not load"
        description="The runner did not answer."
      >
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </SettingRow>
    )
  }
  if (data.length === 0) {
    return (
      <p
        data-slot="phones-empty"
        className="flex min-h-14 items-center text-xs text-muted-foreground"
      >
        No device is paired.
      </p>
    )
  }
  const rows = data.toSorted(
    (a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt),
  )
  return rows.map((row) => <PhoneRow key={row.id} row={row} now={now} />)
}

function PhoneSkeleton() {
  return (
    <>
      <SettingsGroup label="Access" aria-hidden>
        <SettingRowSkeleton />
        <SettingRowSkeleton />
        <SettingRowSkeleton />
        <SettingRowSkeleton />
      </SettingsGroup>
      <SettingsGroup label="Tailscale" aria-hidden>
        <TailscaleSkeleton />
      </SettingsGroup>
      <SettingsGroup label="Paired devices" aria-hidden>
        <DeviceRowsSkeleton name={PHONE_ROWS} />
        <SettingRowSkeleton />
        <SettingRowSkeleton />
      </SettingsGroup>
      <AppleKeySkeleton />
    </>
  )
}

export function PhoneSettings() {
  const { data: door, isError, refetch } = useQuery(doorQuery)
  if (door !== undefined) return <PhoneGroups door={door} />
  if (!isError) return <PhoneSkeleton />
  return (
    <SettingsGroup label="Access">
      <SettingRow
        data-slot="phone-failed"
        title="The phone access did not load"
        description="The runner of this Mac did not answer."
      >
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </SettingRow>
    </SettingsGroup>
  )
}

type AddressChange = { origin: string; turnOn: boolean }

/** Says before a change of the address what it does to the paired devices. */
function AddressDialog({
  slot,
  title,
  line,
  action,
  open,
  onCancel,
  onConfirm,
}: {
  slot: string
  title: string
  line: string
  action: string
  open: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
    >
      <AlertDialogContent data-slot={slot}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{line}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function PhoneGroups({ door }: { door: Door }) {
  const tailscale = useQuery(tailscaleQuery(door))
  // The owner turned the access on, so the code shows once a phone can use it.
  const [wantsCode, setWantsCode] = React.useState(false)
  const check = useQuery(
    doorCheckQuery(door, {
      serving: tailscale.data?.state === "serving",
      waiting: wantsCode,
    }),
  )
  const phones = useQuery(phonesQuery)
  const change = useChangeDoor()
  const serve = useServeTailscale()
  const address = React.useRef<HTMLInputElement>(null)
  // What the owner typed, or null while the field follows the runner.
  const [typed, setTyped] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [port, setPort] = React.useState<string | null>(null)
  const [pairing, setPairing] = React.useState(false)
  // A change of the address that waits for the owner, as it signs phones out.
  const [asking, setAsking] = React.useState<AddressChange | null>(null)
  // The end of the Tailscale rule waits too, as it takes their address away.
  const [ending, setEnding] = React.useState(false)
  // Another window or the command can turn the access off too.
  const [wasOn, setWasOn] = React.useState(door.on)

  if (wasOn !== door.on) {
    setWasOn(door.on)
    if (!door.on) setWantsCode(false)
  }

  // An answer from before the access was off can still be here, so wait for
  // the door and for the check that runs now.
  if (
    wantsCode &&
    door.state === "on" &&
    !check.isFetching &&
    check.data?.result === "ok" &&
    phones.data !== undefined
  ) {
    setWantsCode(false)
    if (phones.data.length === 0) setPairing(true)
  }

  // Before Tailscale serves its address, nothing answers there.
  const served =
    tailscale.data?.state === "serving" ? tailscale.data.origin : null
  const shown = typed ?? door.origin ?? served ?? ""
  const origin = originOf(shown)
  const nextPort = port === null ? door.port : Number(port)
  const portValid = doorPatchSchema.shape.port.safeParse(nextPort).success
  // A list that did not load can hold phones.
  const hasPhones = phones.data?.length !== 0

  const send = (what: string, patch: DoorPatch, onSuccess?: () => void) =>
    change.mutate(patch, {
      onError: (cause) => {
        setWantsCode(false)
        failed(what)(cause)
      },
      ...(onSuccess === undefined ? {} : { onSuccess }),
    })
  const sendAddress = ({ origin: next, turnOn }: AddressChange) => {
    setError(null)
    if (turnOn) setWantsCode(true)
    send(
      turnOn ? "turn on the access" : "save the address",
      { origin: next, ...(turnOn ? { on: true } : {}) },
      () => setTyped(null),
    )
  }
  const changeAddress = (next: string | null, turnOn: boolean) => {
    if (next === null) {
      setError(shown.trim() === "" ? NO_ADDRESS : BAD_ADDRESS)
      address.current?.focus()
      return
    }
    const signsOut = door.origin !== null && next !== door.origin && hasPhones
    if (signsOut) setAsking({ origin: next, turnOn })
    else sendAddress({ origin: next, turnOn })
  }

  const serveTailscale = (next: boolean, stored: string | null = null) => {
    setError(null)
    setWantsCode(false)
    serve.mutate(next, {
      onError: failed(next ? "turn on Tailscale" : "turn off Tailscale"),
      onSuccess: (answer) => {
        const { origin: own, on: open } = answer.door
        // The owner's own server can answer at the stored address, so the
        // access goes on there also when Tailscale does not serve it.
        if (stored !== null && !open) {
          sendAddress({ origin: stored, turnOn: true })
          return
        }
        if (!next || !open || own !== answer.tailscale.origin) return
        setTyped(null)
        if (answer.problem === null) setWantsCode(true)
      },
    })
  }

  // A switch moves at the click, and goes back when the runner refuses.
  const busy = change.isPending || serve.isPending
  const byTailscale =
    door.origin === null || door.origin === tailscale.data?.origin
  const on =
    (change.isPending ? change.variables.on : undefined) ??
    (serve.isPending && byTailscale ? serve.variables : undefined) ??
    door.on
  // A problem is over when Tailscale is in another state.
  const problem =
    !serve.isPending && serve.data?.tailscale.state === tailscale.data?.state
      ? (serve.data?.problem ?? null)
      : null
  const status = doorLine(door)
  return (
    <>
      <SettingsGroup label="Access">
        <SettingRow
          data-slot="phone-switch"
          data-state={door.state}
          title="Phone access"
          description={
            <span
              role={status.problem ? "alert" : undefined}
              className={status.problem ? "text-destructive" : undefined}
            >
              {status.line}
            </span>
          }
        >
          <Switch
            aria-label="Phone access"
            checked={on}
            disabled={busy}
            onCheckedChange={(next) => {
              // With no address, Tailscale gives one. The stored address can
              // be the one of Tailscale too, with its rule gone.
              const lost =
                tailscale.data?.state === "ready" &&
                (door.origin === null
                  ? shown.trim() === ""
                  : origin === door.origin && byTailscale)
              if (next && lost) serveTailscale(true, door.origin)
              else if (next) changeAddress(origin, true)
              else {
                setWantsCode(false)
                send("turn off the access", { on: false })
              }
            }}
          />
        </SettingRow>
        <FieldRow
          slot="phone-address"
          title="Public address"
          description="The HTTPS address that your phone opens."
          error={error}
          ref={address}
          type="url"
          inputMode="url"
          placeholder="https://mac.example.com"
          className="w-64"
          value={shown}
          onChange={(event) => {
            setError(null)
            setTyped(event.target.value)
          }}
          canSave={!busy && shown !== "" && origin !== door.origin}
          onSave={() => changeAddress(origin, false)}
        />
        <CheckRow door={door} check={check} />
        <FieldRow
          slot="phone-port"
          title="Local port"
          description={`Your HTTPS server sends its requests to http://127.0.0.1:${door.port}.`}
          error={portValid ? null : "Type a port from 1024 to 65535."}
          inputMode="numeric"
          className="w-20"
          value={port ?? String(door.port)}
          onChange={(event) => setPort(event.target.value)}
          canSave={!busy && portValid && nextPort !== door.port}
          onSave={() =>
            send("save the port", { port: nextPort }, () => setPort(null))
          }
        />
      </SettingsGroup>
      <SettingsGroup label="Tailscale">
        <TailscaleRows
          tailscale={tailscale}
          door={door}
          serving={
            serve.isPending
              ? serve.variables
              : tailscale.data?.state === "serving"
          }
          pending={serve.isPending}
          problem={problem}
          disabled={busy}
          onServe={(next) => {
            if (!next && door.origin !== null && byTailscale && hasPhones) {
              setEnding(true)
            } else serveTailscale(next)
          }}
          onUse={(next) => changeAddress(next, false)}
        />
      </SettingsGroup>
      <SettingsGroup label="Paired devices">
        <PhoneRows phones={phones} />
        <SettingRow
          data-slot="pair-phone"
          title="Pair a phone"
          description={
            door.state === "on"
              ? "Show a code to scan with the camera of the phone."
              : "Turn on the phone access first."
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={door.state !== "on"}
            onClick={() => setPairing(true)}
          >
            Pair a phone
          </Button>
        </SettingRow>
        <PairedFoldersRow />
      </SettingsGroup>
      <AppleKeySetting />
      <AddressDialog
        slot="change-address-dialog"
        title="Change the address?"
        line="Each paired device must open the new address and pair again."
        action="Change"
        open={asking !== null}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null)
          if (asking !== null) sendAddress(asking)
        }}
      />
      <AddressDialog
        slot="end-tailscale-dialog"
        title="Turn off Tailscale?"
        line="The phone access goes off, and your paired devices lose this address. If Tailscale gives the same address later, they work again. At another address, each one must pair again."
        action="Turn off"
        open={ending}
        onCancel={() => setEnding(false)}
        onConfirm={() => {
          setEnding(false)
          serveTailscale(false)
        }}
      />
      <PairingSheet
        source={phonePairing}
        open={pairing}
        onOpenChange={setPairing}
      />
    </>
  )
}
