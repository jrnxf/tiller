// The iPhone alerts group of Settings → Phone (phone app spec 5.5): the push
// key that the owner made at Apple, and a test alert. The runner never gives
// the key back, so the row shows only its id. The text of the key lives in the
// form until the runner has it.
import {
  appleKeyPutSchema,
  type AppleKeyPut,
  type AppleKeyState,
} from "@jrnxf/tiller/chat/protocol"
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import {
  appleKeyQuery,
  useAddAppleKey,
  useRemoveAppleKey,
  useTestAppleKey,
} from "@/api/phone"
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"

const EMPTY: AppleKeyPut = { key: "", keyId: "", teamId: "" }

type Name = keyof AppleKeyPut

const FAULTS: Record<Name, string> = {
  key: "Choose the .p8 file, or paste its text.",
  keyId: "The key id has 10 letters and digits.",
  teamId: "The team id has 10 letters and digits.",
}

/** What to do about the word that Apple gave when it refused the key. */
const FAULT_HELP: Record<string, string> = {
  InvalidProviderToken: "Check the key id and the team id, or add a new key.",
  ExpiredProviderToken: "Check the clock of this Mac.",
  BadEnvironmentKeyIdInToken: "Add a key for both Sandbox and Production.",
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The runner did not answer."
}

const phonesText = (count: number) =>
  count === 1 ? "1 phone" : `${count} phones`

/** The id in the name that Apple gives the file: `AuthKey_ABC1234567.p8`. */
function keyIdOf(file: string): string | null {
  return /^AuthKey_([A-Z0-9]{10})\b/.exec(file)?.[1] ?? null
}

function AppleKeyForm({
  replaces,
  onDone,
}: {
  replaces: boolean
  onDone: () => void
}) {
  const add = useAddAppleKey()
  const file = React.useRef<HTMLInputElement>(null)
  const [draft, setDraft] = React.useState(EMPTY)
  const [fault, setFault] = React.useState<{
    field: Name | null
    message: string
  } | null>(null)

  const change = (next: Partial<AppleKeyPut>) => {
    setFault(null)
    setDraft((before) => ({ ...before, ...next }))
  }
  const props = (name: Name) => ({
    id: `apple-key-${name}`,
    name,
    value: draft[name],
    disabled: add.isPending,
    spellCheck: false,
    autoCapitalize: "off",
    autoCorrect: "off",
    "data-1p-ignore": true,
    "aria-invalid": fault?.field === name || undefined,
    "aria-describedby": fault === null ? undefined : "apple-key-fault",
  })
  const readFile = async (chosen: File) => {
    // A key is about 250 bytes. A large file is another file.
    if (chosen.size > 4096) {
      setFault({ field: "key", message: "This file is not a push key." })
      return
    }
    const keyId = keyIdOf(chosen.name)
    change({
      key: await chosen.text(),
      ...(keyId === null ? {} : { keyId }),
    })
  }
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (add.isPending) return
    const parsed = appleKeyPutSchema.safeParse({
      key: draft.key.trim(),
      keyId: draft.keyId.trim(),
      teamId: draft.teamId.trim(),
    })
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0] as Name
      setFault({ field, message: FAULTS[field] })
      document.getElementById(`apple-key-${field}`)?.focus()
      return
    }
    add.mutate(parsed.data, {
      onSuccess: onDone,
      onError: (error) => setFault({ field: null, message: messageOf(error) }),
    })
  }
  return (
    <form
      data-slot="apple-key-form"
      className="grid gap-4"
      onSubmit={submit}
      autoComplete="off"
      noValidate
    >
      <div className="grid gap-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="apple-key-key">Key</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={add.isPending}
            onClick={() => file.current?.click()}
          >
            Choose file…
          </Button>
          <input
            ref={file}
            type="file"
            accept=".p8"
            aria-label="Key file"
            className="hidden"
            onChange={(event) => {
              const chosen = event.target.files?.[0]
              // The same file can be chosen again after an edit.
              event.target.value = ""
              if (chosen === undefined) return
              readFile(chosen).catch(() =>
                setFault({ field: "key", message: "The file did not open." }),
              )
            }}
          />
        </div>
        <Textarea
          {...props("key")}
          placeholder="-----BEGIN PRIVATE KEY-----"
          className="field-sizing-fixed h-30 resize-none break-all"
          onChange={(event) => change({ key: event.target.value })}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="apple-key-keyId">Key id</Label>
          <Input
            {...props("keyId")}
            placeholder="ABC1234567"
            maxLength={10}
            onChange={(event) =>
              change({ keyId: event.target.value.toUpperCase() })
            }
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="apple-key-teamId">Team id</Label>
          <Input
            {...props("teamId")}
            placeholder="DEF1234567"
            maxLength={10}
            onChange={(event) =>
              change({ teamId: event.target.value.toUpperCase() })
            }
          />
        </div>
      </div>
      {fault !== null && (
        <p
          id="apple-key-fault"
          role="alert"
          className="text-xs wrap-anywhere text-destructive"
        >
          {fault.message}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" className="relative" disabled={add.isPending}>
          {/* Over the words, so the button keeps its width. */}
          {add.isPending && <Spinner className="absolute" />}
          <span className={add.isPending ? "opacity-0" : undefined}>
            {replaces ? "Replace key" : "Add key"}
          </span>
        </Button>
      </DialogFooter>
    </form>
  )
}

function KeyRow({ state: { keyId, fault } }: { state: AppleKeyState }) {
  const [adding, setAdding] = React.useState(false)
  const [removing, setRemoving] = React.useState(false)
  const remove = useRemoveAppleKey()
  const added = keyId !== null
  return (
    <SettingRow
      data-slot="apple-key"
      data-state={added ? (fault === null ? "added" : "fault") : "none"}
      title="Apple push key"
      description={
        !added ? (
          "The iPhone app gets its alerts through Apple, with a key from your developer account."
        ) : fault === null ? (
          <span className="num">Added, key id {keyId}</span>
        ) : (
          <span role="alert" className="wrap-anywhere text-destructive">
            Apple refused the key {keyId}: {fault}. {FAULT_HELP[fault]}
          </span>
        )
      }
    >
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={remove.isPending}
          onClick={() => setAdding(true)}
        >
          {added ? "Replace…" : "Add key…"}
        </Button>
        {added && (
          <Button
            variant="outline"
            size="sm"
            disabled={remove.isPending}
            onClick={() => setRemoving(true)}
          >
            Remove…
          </Button>
        )}
      </div>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent data-slot="apple-key-dialog" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {added ? "Replace the push key" : "Add a push key"}
            </DialogTitle>
            <DialogDescription>
              Make a key for Apple Push Notifications service in your Apple
              developer account. It stays on this Mac, and tiller never shows it
              again.
            </DialogDescription>
          </DialogHeader>
          <AppleKeyForm replaces={added} onDone={() => setAdding(false)} />
        </DialogContent>
      </Dialog>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent data-slot="remove-apple-key-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the push key?</AlertDialogTitle>
            <AlertDialogDescription>
              The iPhone app gets no more alerts. This Mac deletes the key, and
              the key stays valid at Apple.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setRemoving(false)
                remove.mutate(undefined, {
                  onError: (error) =>
                    toast.add({
                      title: "Could not remove the push key",
                      description: messageOf(error),
                      timeout: 8_000,
                    }),
                })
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

function TestRow({ phones }: { phones: number }) {
  const test = useTestAppleKey()
  const problem = test.isError ? messageOf(test.error) : test.data?.problem
  // A test can remove the last phone, and its result says so.
  if (phones === 0 && test.isIdle) return null
  return (
    <SettingRow
      data-slot="apple-key-test"
      title="Test alert"
      description={
        <span
          role={problem ? "alert" : "status"}
          className={problem ? "wrap-anywhere text-destructive" : undefined}
        >
          {problem
            ? `The alert did not go out: ${problem}`
            : test.data
              ? `Sent to ${phonesText(test.data.sent)}.`
              : `Goes to ${phonesText(phones)}.`}
        </span>
      }
    >
      <Button
        variant="outline"
        size="sm"
        className="relative"
        disabled={test.isPending || phones === 0}
        onClick={() => test.mutate()}
      >
        {test.isPending && <Spinner className="absolute" />}
        <span className={test.isPending ? "opacity-0" : undefined}>
          Send a test alert
        </span>
      </Button>
    </SettingRow>
  )
}

export function AppleKeySkeleton() {
  return (
    <SettingsGroup label="iPhone app" aria-hidden>
      <SettingRowSkeleton />
    </SettingsGroup>
  )
}

export function AppleKeySetting() {
  const { data, isError, refetch } = useQuery(appleKeyQuery)
  if (data === undefined && !isError) return <AppleKeySkeleton />
  return (
    <SettingsGroup label="iPhone app">
      {data === undefined ? (
        <SettingRow
          title="The push key did not load"
          description="The runner did not answer."
        >
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </SettingRow>
      ) : (
        <>
          <KeyRow state={data} />
          {/* A new key starts with no result of the old one. */}
          {data.keyId !== null && (
            <TestRow key={data.keyId} phones={data.phones} />
          )}
        </>
      )}
    </SettingsGroup>
  )
}
