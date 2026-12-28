// The pairing sheet (sign-in spec 5.11, issue 08): the QR code, the code in
// groups of four, Copy link and the time left, then "Paired: <name>" when a
// redeem on another device used it. The owner's pick of spec 6.1.2: a
// one-time link with a QR code and a typed code.
//
// Security (spec section 4): the sheet shows the code only while the
// pairing is open, Copy link copies the link of the hub with the code after
// `#`, and closing an open sheet ends the pairing (`DELETE
// /v1/pairings/:id`), so a code that the owner no longer shows stops working.
// A close or a reload of the tab ends it too, and so does the end time on the
// clock of the browser, which can run ahead of the clock of the hub.
import {
  deviceClientOf,
  pairingStateOf,
  type AccessKind,
  type PairedBy,
  type Pairing,
} from "@jrnxf/tiller/chat/protocol"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CircleCheckIcon, CopyIcon, TimerOffIcon } from "lucide-react"
import * as React from "react"
import { encode } from "uqr"

import {
  CLIENT_LABEL,
  createPairing,
  endPairing,
  endPairingOnPageHide,
  readPairing,
  refreshAccess,
  type PairingSource,
} from "@/api/access"
import { ApiRequestError } from "@/api/client"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

/** The sheet reads the pairing this often, so "Paired" shows within 2s. */
export const PAIRING_POLL_MS = 1_000

type Phase =
  | { kind: "making" }
  | { kind: "open"; pairing: Pairing }
  | { kind: "used"; by: PairedBy }
  | { kind: "ended" }
  | { kind: "failed" }

/** "ABCD-EFGH-JKLM": the groups that the sign-in page takes as typed. */
export function codeGroups(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code
}

/** "9m left", then "45s left" in the last minute. No space before the unit. */
export function timeLeft(ms: number): string {
  const secs = Math.max(0, Math.ceil(ms / 1000))
  return secs >= 60 ? `${Math.ceil(secs / 60)}m left` : `${secs}s left`
}

/** The client after the name, so a name that draws blank still reads. */
function pairedLabel(by: PairedBy): string {
  const client =
    by.client === "runner" ? "Runner" : CLIENT_LABEL[deviceClientOf(by.client)]
  return `${by.name} · ${client}`
}

function fromHub(
  kind: AccessKind,
  words: Pick<PairingSource, "title" | "line" | "description">,
): PairingSource {
  return {
    id: kind,
    ...words,
    pairedLine:
      "The code no longer works. You can rename or remove the new one in the list.",
    failedTitle: "The hub made no code",
    create: () => createPairing(kind),
    read: readPairing,
    end: endPairing,
    endOnPageHide: endPairingOnPageHide,
    onUsed: (client) => refreshAccess(client, kind),
  }
}

const hubPairing: Record<AccessKind, PairingSource> = {
  device: fromHub("device", {
    title: "Pair a device",
    line: "Open the link on the new device, or type the code in its sign-in page.",
    description: "A code for a phone, a browser or a Mac app.",
  }),
  runner: fromHub("runner", {
    title: "Pair a machine",
    line: "On that Mac, open Settings → Hub in the app, and paste the link or type the code.",
    description: "A code for the runner of another Mac.",
  }),
}

/** The QR code of the link, drawn as one path. Dark on white, for a camera. */
function QrCode({ text }: { text: string }) {
  const qr = React.useMemo(() => encode(text, { border: 2 }), [text])
  const path = React.useMemo(() => {
    let d = ""
    for (const [y, row] of qr.data.entries()) {
      for (const [x, dark] of row.entries()) {
        if (dark) d += `M${x} ${y}h1v1h-1z`
      }
    }
    return d
  }, [qr])
  return (
    <svg
      data-slot="pairing-qr"
      role="img"
      aria-label="The QR code of the pairing link"
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      shapeRendering="crispEdges"
      className="size-full rounded-lg bg-white text-black"
    >
      <path d={path} fill="currentColor" />
    </svg>
  )
}

/** The middle of an open sheet: the QR code, the code and Copy link. */
function OpenPairing({ pairing }: { pairing: Pairing }) {
  const now = useNow()
  return (
    <>
      <div className="mx-auto size-52">
        <QrCode text={pairing.link} />
      </div>
      <div className="flex flex-col items-center gap-1">
        <code
          data-slot="pairing-code"
          aria-label="Pairing code"
          className="font-mono text-lg leading-7 font-medium tracking-wider select-all"
        >
          {codeGroups(pairing.code)}
        </code>
        <span
          data-slot="pairing-time-left"
          className="text-xs leading-4 text-muted-foreground num"
        >
          {timeLeft(pairing.expiresAt - now)}
        </span>
      </div>
      <Button
        variant="outline"
        className="self-center"
        onClick={() => {
          navigator.clipboard.writeText(pairing.link).then(
            () => toast.add({ title: "Link copied", timeout: 3_000 }),
            () =>
              toast.add({
                title: "Could not copy the link",
                description: "Type the code on the new device.",
                timeout: 8_000,
              }),
          )
        }}
      >
        <CopyIcon aria-hidden />
        Copy link
      </Button>
    </>
  )
}

/** The middle of the sheet while the hub makes the pairing: the same size. */
function MakingPairing() {
  return (
    <>
      <Skeleton className="mx-auto size-52" />
      <div className="flex flex-col items-center gap-1">
        <span className="flex h-7 items-center">
          <Skeleton className="h-4.5 w-44" />
        </span>
        <span className="flex h-4 items-center">
          <Skeleton className="h-3 w-14" />
        </span>
      </div>
      <Skeleton className="h-8 w-28 self-center" />
    </>
  )
}

/** A state of the sheet after the code: paired, ended or failed. */
function Outcome({
  icon,
  slot,
  title,
  line,
  action,
}: {
  icon: React.ReactNode
  slot: string
  title: string
  line: string
  action?: React.ReactNode
}) {
  return (
    <div
      data-slot={slot}
      role="status"
      className="flex flex-col items-center gap-2 py-6 text-center"
    >
      {icon}
      <p className="text-ui leading-5 font-medium break-all">{title}</p>
      <p className="text-xs leading-4.5 text-muted-foreground">{line}</p>
      {action}
    </div>
  )
}

/** A 404 on the read: the hub holds the pairing no more. */
function isGone(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 404
}

/** Ends a pairing that the sheet no longer shows. It still ends at its time. */
function endQuietly(source: PairingSource, id: string): void {
  source.end(id).catch((error: unknown) => {
    console.warn(`[pairing] the end of ${id} failed: ${String(error)}`)
  })
}

/**
 * Makes a pairing when it mounts, reads it each second, and ends it when the
 * sheet closes while it is open (`active` turns false), or on unmount.
 */
function PairingBody({
  source,
  active,
  inPane = false,
}: {
  source: PairingSource
  active: boolean
  /** In the pane of the settings dialog, which gives its own padding. */
  inPane?: boolean
}) {
  const client = useQueryClient()
  const [phase, setPhase] = React.useState<Phase>({ kind: "making" })
  // The id of the pairing that this sheet holds open, for the end on close.
  const held = React.useRef<string | null>(null)
  // Each make and the unmount count one up: an older answer is ended.
  const generation = React.useRef(0)
  const live = React.useRef(active)
  React.useEffect(() => {
    live.current = active
  }, [active])

  const start = React.useCallback(() => {
    generation.current += 1
    const mine = generation.current
    // No abort: a pairing that the hub made after a close must still end.
    source.create().then(
      (pairing) => {
        if (mine !== generation.current || !live.current) {
          endQuietly(source, pairing.id)
          return
        }
        held.current = pairing.id
        setPhase({ kind: "open", pairing })
      },
      (error: unknown) => {
        if (mine !== generation.current) return
        console.warn(`[pairing] no pairing was made: ${String(error)}`)
        setPhase({ kind: "failed" })
      },
    )
  }, [source])

  React.useEffect(() => {
    start()
    return () => {
      generation.current += 1
      const id = held.current
      held.current = null
      if (id !== null) endQuietly(source, id)
    }
  }, [source, start])

  // The close: the pairing ends at once, while the sheet slides out.
  React.useEffect(() => {
    if (active) return
    const id = held.current
    held.current = null
    if (id !== null) endQuietly(source, id)
  }, [active, source])

  // A close or a reload of the tab runs no cleanup of React, so the code
  // would stay live until its end time.
  React.useEffect(() => {
    const onPageHide = () => {
      const id = held.current
      held.current = null
      if (id !== null) source.endOnPageHide(id)
    }
    window.addEventListener("pagehide", onPageHide)
    return () => window.removeEventListener("pagehide", onPageHide)
  }, [source])

  const now = useNow()
  const open = phase.kind === "open" ? phase.pairing : null
  const { data: status, error } = useQuery({
    queryKey: ["access", "pairing", open?.id],
    queryFn: ({ signal }) =>
      open === null ? null : source.read(open.id, signal),
    enabled: open !== null && active && open.expiresAt > now,
    refetchInterval: (query) =>
      isGone(query.state.error) ? false : PAIRING_POLL_MS,
    refetchIntervalInBackground: true,
    retry: (count, failure) => !isGone(failure) && count < 3,
    gcTime: 0,
  })
  const gone = isGone(error)

  // The code shows only while the pairing is open: a redeem or the end
  // time takes it away.
  const read =
    open !== null && status != null && status.id === open.id ? status : null
  const state = read === null ? "open" : pairingStateOf(read.state)
  // The hub itself says the pairing is used or ended. A 404 does not count:
  // a proxy can answer it while the hub restarts, and the code may still
  // work there.
  const hubEnded = state !== "open"
  const shown: Phase =
    open === null
      ? phase
      : state === "used" && read?.usedBy != null
        ? { kind: "used", by: read.usedBy }
        : hubEnded || gone || open.expiresAt <= now
          ? { kind: "ended" }
          : phase

  // A pairing that the hub used or ended needs no end, and after a redeem
  // the list reads the new row. A pairing that ended only on the clock of
  // the browser, or on a 404, may still be open on the hub, so it ends there
  // too. A DELETE that gets a 404 does no harm.
  React.useEffect(() => {
    if (shown.kind === "open") return
    const id = held.current
    held.current = null
    if (id !== null && shown.kind === "ended" && !hubEnded)
      endQuietly(source, id)
    if (shown.kind === "used") source.onUsed(client)
  }, [client, hubEnded, source, shown.kind])

  const again = (
    <Button
      variant="outline"
      size="sm"
      className="mt-1"
      onClick={() => {
        setPhase({ kind: "making" })
        start()
      }}
    >
      Make a new code
    </Button>
  )

  return (
    <div
      data-slot="pairing-body"
      className={cn("flex flex-col gap-4", !inPane && "px-4 pb-4")}
    >
      {shown.kind === "making" && <MakingPairing />}
      {shown.kind === "open" && <OpenPairing pairing={shown.pairing} />}
      {shown.kind === "used" && (
        <Outcome
          slot="pairing-paired"
          icon={<CircleCheckIcon aria-hidden className="size-6 text-pass" />}
          title={`Paired: ${pairedLabel(shown.by)}`}
          line={source.pairedLine}
        />
      )}
      {shown.kind === "ended" && (
        <Outcome
          slot="pairing-ended"
          icon={
            <TimerOffIcon
              aria-hidden
              className="size-6 text-muted-foreground"
            />
          }
          title="This code ended"
          line="It no longer works."
          action={again}
        />
      )}
      {shown.kind === "failed" && (
        <Outcome
          slot="pairing-failed"
          icon={
            <TimerOffIcon
              aria-hidden
              className="size-6 text-muted-foreground"
            />
          }
          title={source.failedTitle}
          line="Check the connection, then try again."
          action={again}
        />
      )}
      {(shown.kind === "making" || shown.kind === "open") && (
        <p className="text-center text-xs leading-4.5 text-muted-foreground">
          {source.line}
        </p>
      )}
    </div>
  )
}

/**
 * Pair a machine as a step in the pane of the settings dialog (settings
 * dialog spec 5.3): its line, then the code. A move away ends the pairing,
 * as a close of the sheet does.
 */
export function PairingStep({ kind }: { kind: AccessKind }) {
  return (
    <div
      data-slot="pairing-step"
      data-kind={kind}
      className="flex flex-col gap-4"
    >
      <p className="text-ui leading-5 text-muted-foreground">
        {hubPairing[kind].description}
      </p>
      <PairingBody source={hubPairing[kind]} active inPane />
    </div>
  )
}

/** The title of the pairing of a device or a runner. */
export function pairingTitle(kind: AccessKind): string {
  return hubPairing[kind].title
}

/** The pairing sheet: of the hub for a `kind`, or of another `source`. */
export function PairingSheet({
  kind = "device",
  source = hubPairing[kind],
  open,
  onOpenChange,
}: {
  kind?: AccessKind
  source?: PairingSource
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  // Each open is a new pairing. The body stays while the sheet slides out,
  // so its content does not vanish before the sheet does.
  const [session, setSession] = React.useState(0)
  const [shown, setShown] = React.useState(open)
  const [wasOpen, setWasOpen] = React.useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setSession((count) => count + 1)
      setShown(true)
    }
  }
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(next) => {
        if (!next) setShown(false)
      }}
    >
      <SheetContent
        data-slot="pairing-sheet"
        data-kind={source.id}
        className="w-full overflow-y-auto sm:max-w-sm"
      >
        <SheetHeader>
          <SheetTitle>{source.title}</SheetTitle>
          <SheetDescription>{source.description}</SheetDescription>
        </SheetHeader>
        {shown && <PairingBody key={session} source={source} active={open} />}
      </SheetContent>
    </Sheet>
  )
}
