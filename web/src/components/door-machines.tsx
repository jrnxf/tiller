// Settings → Machines at the door of a runner (no server spec 5.7): the machine
// of this page, each other machine that this device follows, and the field for
// the pairing link of one more.
import { useQuery } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import * as React from "react"

import {
  addMachine,
  linkAfterReload,
  machineOriginsQuery,
  removeMachine,
  runThere,
} from "@/api/machine-pairing"
import { HOME, useOtherMachines, type MachineFacts } from "@/api/other-machines"
import { useAllWaiting } from "@/api/outbox"
import { useOwnMachine } from "@/api/own-machine"
import { isAway, useRunnerViews } from "@/components/runner-state"
import { SettingRow, SettingsGroup } from "@/components/settings-row"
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
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"

import type { RunnerView } from "@jrnxf/tiller/chat/client"

/** What stops the threads of a machine here, or null. */
function troubleOf(
  machine: MachineFacts,
  view: RunnerView | undefined,
  /** Undefined: the home did not say it. */
  listed: boolean | undefined,
  home: string,
): string | null {
  if (machine.signedOut) {
    return "It does not know this device any more. Add it again with a new pairing link."
  }
  if (machine.replaced) {
    return "Another machine answers at this address. Add this one again at its new address, or remove it."
  }
  if (listed === false) {
    return `${home} does not list it any more. Add it in the tiller app on ${home}. Or ${runThere(`machine add ${machine.origin}`)}.`
  }
  if (view === undefined) return null
  if (view.state === "version") {
    return view.update === "app"
      ? `This page is too old for it. Update tiller on ${home}, then load the page again.`
      : "Its tiller is too old for this page. Update it there."
  }
  return isAway(view, machine.key) ? "It does not answer." : null
}

function MachineRow({
  machine,
  trouble,
  onLeft,
}: {
  machine: MachineFacts
  trouble: string | null
  /** The machine did not confirm the removal. */
  onLeft: (name: string) => void
}) {
  const router = useRouter()
  const [asking, setAsking] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const { key, name, origin } = machine
  const waiting = useAllWaiting().filter((one) => one.machine === key).length
  const remove = async () => {
    setBusy(true)
    const ended = await removeMachine(machine)
    if (!ended) onLeft(name)
    // An open thread of the machine has no place any more.
    await router.invalidate()
  }
  return (
    <SettingRow
      data-slot="machine-row"
      data-machine={key}
      data-trouble={trouble === null ? undefined : true}
      title={<span className="wrap-anywhere">{name}</span>}
      description={
        <>
          <span className="wrap-anywhere">{new URL(origin).host}</span>
          {trouble !== null && (
            <span role="status" className="block wrap-anywhere text-foreground">
              {trouble}
            </span>
          )}
        </>
      }
    >
      <Button
        variant="outline"
        size="sm"
        aria-label={`Remove ${name}`}
        data-command="remove-machine"
        className="relative"
        disabled={busy}
        onClick={() => setAsking(true)}
      >
        {busy && <Spinner className="absolute" />}
        <span className={busy ? "opacity-0" : undefined}>Remove</span>
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent data-slot="remove-machine-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">
              Remove {name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Its threads and automations leave this device. They stay on the
              machine.
              {waiting > 0 &&
                ` ${waiting === 1 ? "1 message or change" : `${waiting} messages or changes`} that ${waiting === 1 ? "waits" : "wait"} for it will be deleted.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setAsking(false)
                void remove()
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

function AddMachine({ home }: { home: string }) {
  const id = React.useId()
  const [link, setLink] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const add = React.useCallback(
    async (typed: string) => {
      setBusy(true)
      setError(null)
      try {
        // Null: the page loads again, so the field stays busy until then.
        if ((await addMachine(typed, home)) === null) return
        setLink("")
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "It did not work. Try again.",
        )
      }
      setBusy(false)
    },
    [home],
  )

  // The page loaded again for the policy that allows the machine.
  React.useEffect(() => {
    const waiting = linkAfterReload()
    if (waiting === null) return
    // oxlint-disable-next-line react/set-state-in-effect -- the link goes on after the reload, and the storage gives it only once
    setLink(waiting)
    void add(waiting)
  }, [add])

  return (
    <form
      data-slot="add-machine"
      noValidate
      className="flex flex-col gap-2 pt-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && link.trim() !== "") void add(link)
      }}
    >
      <label htmlFor={id} className="text-ui leading-5 font-medium">
        Pairing link
      </label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          name="machine-link"
          type="url"
          inputMode="url"
          placeholder="https://build.example.com/pair#…"
          aria-describedby={`${id}-line`}
          aria-invalid={error !== null || undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={busy}
          value={link}
          onChange={(event) => {
            setLink(event.target.value)
            setError(null)
          }}
        />
        <Button
          type="submit"
          variant="outline"
          data-command="add-machine"
          className="relative"
          disabled={busy || link.trim() === ""}
        >
          {busy && <Spinner className="absolute" />}
          <span className={busy ? "opacity-0" : undefined}>Add</span>
        </Button>
      </div>
      <p
        id={`${id}-line`}
        data-slot="add-machine-line"
        role={error === null ? undefined : "alert"}
        className={
          error === null
            ? "text-xs leading-4.5 text-pretty wrap-anywhere text-muted-foreground"
            : "text-xs leading-4.5 text-pretty wrap-anywhere text-destructive"
        }
      >
        {error ??
          `First add the machine in the tiller app on ${home}. Then run “./tiller-runner pair” on the machine, in “~/.tiller/runner/versions/<version>/”, and paste its link here.`}
      </p>
    </form>
  )
}

export function DoorMachines() {
  const machines = useOtherMachines()
  const views = useRunnerViews()
  const home = useOwnMachine(HOME)
  const { data: origins } = useQuery({
    ...machineOriginsQuery,
    enabled: machines.length > 0,
  })
  // The machines that went away with no word, until this pane closes.
  const [left, setLeft] = React.useState<readonly string[]>([])
  const homeView = views.get(HOME)
  return (
    <>
      <SettingsGroup label="On this device" data-slot="door-machines">
        <SettingRow
          data-slot="machine-row"
          data-machine={HOME}
          title={<span className="wrap-anywhere">{home.label}</span>}
          description={
            <>
              <span className="wrap-anywhere">{window.location.host}</span>
              <span className="block">
                {homeView !== undefined && isAway(homeView, HOME)
                  ? "It does not answer."
                  : "This page comes from it."}
              </span>
            </>
          }
        >
          {null}
        </SettingRow>
        {machines.map((machine) => (
          <MachineRow
            key={machine.key}
            machine={machine}
            trouble={troubleOf(
              machine,
              views.get(machine.key),
              origins?.includes(machine.origin),
              home.inline,
            )}
            onLeft={(name) => setLeft((names) => [...names, name])}
          />
        ))}
        {left.map((name) => (
          <p
            key={name}
            data-slot="machine-left"
            role="status"
            className="border-t py-2 text-xs leading-4.5 text-pretty wrap-anywhere"
          >
            {name} is gone from this device. It did not answer, so it still
            lists this device and can send it notifications. Remove this device
            there too: in Settings → Phone of tiller on {name}.
          </p>
        ))}
      </SettingsGroup>
      <SettingsGroup label="Add a machine">
        <AddMachine home={home.inline} />
      </SettingsGroup>
    </>
  )
}
