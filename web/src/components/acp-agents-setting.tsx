// The Providers group of Settings (more drivers spec 5.7 and 5.10): one row
// for each agent of the runner, then the Add agent form. A row says the
// version, the sign-in and the default model of new threads. An agent with a
// problem says it, with the command that fixes it. The runner checks an agent
// again while the page is open, so a row follows a fix in a terminal with no
// restart. The runner never gives back a value of the environment of an added
// agent: the row shows only the names, masked.
import {
  lastModel,
  newThreadModelPick,
  parseAcpAgentDraft,
  providerAnywhere,
  withLastModel,
  type AcpAgentDraft,
} from "@jrnxf/tiller/chat/client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import {
  agentsShape,
  sendAcpCommand,
  useAcpAgents,
  type AgentShape,
  type AgentsRead,
} from "@/api/acp-agents"
import { appSettings, useAppSettings } from "@/api/new-thread-ports"
import { protocolRepositoriesQuery } from "@/api/protocol-source"
import { PlainValue, SettingRow } from "@/components/settings-row"
import { Pick } from "@/components/thread/pick"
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
import { CodeBlockCopyButton } from "@/components/ui/code-block"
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
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { savedHeight, useSavedBox } from "@/hooks/use-saved-box"
import { cn } from "@/lib/utils"

import type { AgentStatus, ProviderInfo } from "@jrnxf/tiller/chat/protocol"

/** The text under the environment field (issue 11). */
export const ENV_NOTE =
  "Stored as plain text on this Mac. Sign in through the agent when you can."

const MASK = "••••••"

/** The text under the arguments field. */
const ARGS_NOTE = [
  "One for each line.",
  "Put keys in the environment, not here.",
]

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The runner did not answer."
}

/** The command line of an agent, as a terminal takes it. */
function commandLine(agent: NonNullable<ProviderInfo["agent"]>): string {
  return [agent.command, ...agent.args]
    .map((part) => (/^[\w./:=@-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(" ")
}

/** The bar of a line under a title, while its text loads. */
function LineSkeleton({ className }: { className: string }) {
  return (
    <span className="flex h-4.5 items-center">
      <Skeleton className={className} />
    </span>
  )
}

const ButtonSkeleton = () => <Skeleton aria-hidden className="h-7 w-32" />

/** A command, with a button that copies it. */
function CommandText({ command }: { command: string }) {
  return (
    <>
      <code className="rounded-sm bg-muted px-1 py-0.5 font-mono wrap-anywhere text-foreground">
        {command}
      </code>
      {/* The button is higher than the line, and must not push it apart. */}
      <span className="-my-1 inline-flex align-middle">
        <CodeBlockCopyButton
          value={command}
          title="Copy the command"
          className="relative after:absolute after:-inset-2 after:hidden pointer-coarse:after:block"
        />
      </span>
    </>
  )
}

/** What the row says of an agent with no problem. Null: nothing is known. */
function goodState({ kind, status }: ProviderInfo) {
  if (status?.signedIn === true)
    return <span className="text-pass">Signed in</span>
  // Claude always needs a sign-in, so with no answer about it, "Ready" is a
  // guess. A Codex with no sign-in needs none, and ACP has no question for it.
  return kind === "claude" && status !== undefined ? null : "Ready"
}

/** The version, then the sign-in or the problem with its fix. */
function StatusLine({
  provider,
  status,
}: {
  provider: ProviderInfo
  status: AgentStatus
}) {
  const { version, problem, command, toSee } = status
  const state =
    problem === undefined ? (
      goodState(provider)
    ) : (
      <span className="text-attn">{problem}</span>
    )
  return (
    <span
      data-slot="agent-state"
      // The reason of an added agent can hold lines of its output. Its end can
      // say what to do, so a long one scrolls.
      className={cn(
        "block break-words whitespace-pre-wrap",
        command === undefined && "max-h-48 overflow-y-auto",
      )}
    >
      {version}
      {version !== undefined && state !== null && " · "}
      {state}
      {command !== undefined && (
        <>
          {" Run "}
          <CommandText command={command} />
          {toSee === true && " to see why."}
        </>
      )}
    </span>
  )
}

/**
 * The model of a new thread, as the new thread page starts with it. A pick
 * here is the last pick of the owner there.
 */
function ModelControl({ provider }: { provider: ProviderInfo }) {
  const settings = useAppSettings()
  const { data: rows, isPending } = useQuery(protocolRepositoriesQuery)
  // The settings of a folder can name another default model of Claude.
  if (provider.kind === "claude" && isPending) return <ButtonSkeleton />
  const here = providerAnywhere(provider, rows ?? null)
  const model = lastModel(settings, here)
  const pick = newThreadModelPick(
    here,
    model,
    model === null ? undefined : settings.lastEfforts[here.id],
  )
  if (here.models.length === 1) return <PlainValue>{pick.label}</PlainValue>
  return (
    <Pick
      pick={pick}
      label={`${here.label} model`}
      side="bottom"
      trigger={
        <Button
          variant="outline"
          size="sm"
          data-slot="agent-model"
          className="max-w-full min-w-0 max-sm:max-w-52"
        />
      }
      onPick={(next, option) => {
        const picked = option === "effort" ? pick.value : next
        const level =
          option === "effort"
            ? next
            : newThreadModelPick(here, picked, pick.effort?.value).effort?.value
        appSettings.write(
          withLastModel(appSettings.read(), here.id, picked, level),
        )
      }}
    />
  )
}

/** The state of a provider of a runner that sends no `status`. */
function statusOf(provider: ProviderInfo): AgentStatus {
  if (provider.status !== undefined) return provider.status
  const checking = provider.checking === true
  return {
    checked: !checking,
    checking,
    ...(provider.ready
      ? {}
      : { problem: provider.reason ?? "This agent is not ready." }),
  }
}

/**
 * Keeps the height of a row for the skeleton of the next visit: a problem can
 * take some lines. A row that still waits takes the saved height, before paint.
 */
function useRowHeight(id: string, waits: boolean) {
  const row = React.useRef<HTMLDivElement>(null)
  const key = `tiller.agent-row.${id}`
  useSavedBox(key, () => row.current, !waits)
  React.useLayoutEffect(() => {
    const node = row.current
    if (node === null || !waits) return
    const height = savedHeight(key, node.clientWidth)
    if (height === null) return
    node.style.minHeight = `${height}px`
    return () => {
      node.style.minHeight = ""
    }
  }, [key, waits])
  return row
}

function AgentRow({ provider }: { provider: ProviderInfo }) {
  const { agent } = provider
  const status = statusOf(provider)
  const row = useRowHeight(provider.id, !status.checked)
  const line = agent === undefined ? null : commandLine(agent)
  return (
    <SettingRow
      ref={row}
      narrow={agent === undefined && status.problem === undefined}
      data-slot="agent"
      data-agent={provider.kind === "acp" ? "acp" : provider.id}
      data-ready={provider.ready}
      title={provider.label}
      description={
        <>
          {status.checked ? (
            <StatusLine provider={provider} status={status} />
          ) : (
            <LineSkeleton className="h-3 w-40" />
          )}
          {agent !== undefined && line !== null && (
            <span className="mt-0.5 block font-mono wrap-anywhere">
              {status.checked && status.problem !== undefined ? (
                <CommandText command={line} />
              ) : (
                line
              )}
              {agent.env.map((name) => (
                <span key={name} className="block">
                  {name}={MASK}
                </span>
              ))}
            </span>
          )}
        </>
      }
    >
      {status.checked ? (
        provider.ready &&
        provider.models.length > 0 && <ModelControl provider={provider} />
      ) : (
        <ButtonSkeleton />
      )}
      {agent !== undefined && <RemoveAgent provider={provider} />}
    </SettingRow>
  )
}

/** A row before the first answer, in the shape that it will have. */
function AgentRowSkeleton({ id, env }: AgentShape) {
  const row = useRowHeight(id, true)
  return (
    <div
      ref={row}
      data-slot="agent-skeleton"
      aria-hidden
      className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 py-2 not-first:border-t"
    >
      <div
        className={cn(
          "flex min-w-0 grow flex-col gap-0.5",
          env === null ? "basis-32" : "basis-48",
        )}
      >
        <span className="flex h-5 items-center">
          <Skeleton className="h-3.5 w-20" />
        </span>
        <LineSkeleton className="h-3 w-40 max-w-full" />
        {Array.from({ length: env === null ? 0 : env + 1 }, (_, at) => (
          <LineSkeleton key={at} className="h-3 w-56" />
        ))}
      </div>
      <ButtonSkeleton />
    </div>
  )
}

/** The Remove button of an agent that the owner added, and its question. */
function RemoveAgent({ provider }: { provider: ProviderInfo }) {
  const client = useQueryClient()
  const [confirming, setConfirming] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  const remove = () => {
    setConfirming(false)
    setSending(true)
    sendAcpCommand(client, {
      id: crypto.randomUUID(),
      type: "acp_agent.remove",
      agent: provider.id,
    })
      .catch((error: unknown) => {
        toast.add({
          title: `${provider.label} was not removed.`,
          description: messageOf(error),
          timeout: 8_000,
        })
      })
      .finally(() => setSending(false))
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={sending}
        onClick={() => setConfirming(true)}
      >
        {sending && <Spinner />}
        Remove…
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-slot="acp-agent-remove-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {provider.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its threads keep their logs. The runner deletes its stored
              environment.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Remove agent
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

const EMPTY_DRAFT: AcpAgentDraft = { name: "", command: "", args: "", env: "" }

type Fault = { field: keyof AcpAgentDraft | null; message: string }

/** One field of the form: its label, its control and the line under it. */
function Field({
  id,
  label,
  note,
  children,
}: {
  id: string
  label: string
  /** The lines under the control. */
  note?: string | readonly string[]
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {note !== undefined && (
        <p id={`${id}-note`} className="text-xs text-muted-foreground">
          {typeof note === "string"
            ? note
            : note.map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
        </p>
      )}
    </div>
  )
}

function AddAgentForm({ onDone }: { onDone: () => void }) {
  const client = useQueryClient()
  const [draft, setDraft] = React.useState(EMPTY_DRAFT)
  const [fault, setFault] = React.useState<Fault | null>(null)
  const [sending, setSending] = React.useState(false)
  // One id for each draft: a second press after a failed send is a retry,
  // so the runner adds the agent one time (protocol rule 6).
  const [commandId, setCommandId] = React.useState(() => crypto.randomUUID())
  const props = (name: keyof AcpAgentDraft) => ({
    id: `acp-agent-${name}`,
    name,
    value: draft[name],
    disabled: sending,
    spellCheck: false,
    "aria-invalid": fault?.field === name ? true : undefined,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      const value = event.target.value
      setCommandId(crypto.randomUUID())
      setFault(null)
      setDraft((before) => ({ ...before, [name]: value }))
    },
  })
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (sending) return
    const parsed = parseAcpAgentDraft(draft)
    if (!parsed.ok) {
      setFault({ field: parsed.field, message: parsed.message })
      return
    }
    setSending(true)
    sendAcpCommand(client, {
      id: commandId,
      type: "acp_agent.add",
      ...parsed.value,
    })
      .then((receipt) => {
        if (receipt.state === "refused") {
          setFault({ field: null, message: receipt.reason.message })
          return
        }
        onDone()
      })
      .catch((error: unknown) => {
        setFault({ field: null, message: messageOf(error) })
      })
      .finally(() => setSending(false))
  }
  return (
    <form
      data-slot="acp-agent-form"
      className="grid gap-4"
      onSubmit={submit}
      autoComplete="off"
    >
      <Field id="acp-agent-name" label="Name">
        <Input {...props("name")} placeholder="Gemini CLI" autoFocus />
      </Field>
      <Field
        id="acp-agent-command"
        label="Command"
        note="A name that the PATH finds, or the full path."
      >
        <Input
          {...props("command")}
          placeholder="gemini"
          aria-describedby="acp-agent-command-note"
        />
      </Field>
      <Field id="acp-agent-args" label="Arguments" note={ARGS_NOTE}>
        <Textarea
          {...props("args")}
          placeholder="--acp"
          rows={2}
          aria-describedby="acp-agent-args-note"
        />
      </Field>
      <Field id="acp-agent-env" label="Environment" note={ENV_NOTE}>
        <Textarea
          {...props("env")}
          placeholder="NAME=value"
          rows={2}
          aria-describedby="acp-agent-env-note"
          data-1p-ignore
        />
      </Field>
      {fault !== null && (
        <p
          role="alert"
          data-slot="acp-agent-fault"
          className="text-xs break-words whitespace-pre-wrap text-destructive"
        >
          {fault.message}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={sending}>
          {sending && <Spinner />}
          Add agent
        </Button>
      </DialogFooter>
    </form>
  )
}

function AddAgentRow() {
  const [open, setOpen] = React.useState(false)
  return (
    <SettingRow
      data-slot="acp-agent-add"
      title="Add an agent"
      description="An agent that speaks the Agent Client Protocol, as Gemini CLI does."
    >
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Add agent…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-slot="acp-agent-dialog">
          <DialogHeader>
            <DialogTitle>Add an agent</DialogTitle>
            <DialogDescription>
              The runner starts the command to check it. It downloads nothing.
            </DialogDescription>
          </DialogHeader>
          <AddAgentForm onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </SettingRow>
  )
}

/** The runner did not answer: why, and a way to read it again. */
function AgentsErrorRow({ error, reading, readAgain }: AgentsRead) {
  return (
    <SettingRow
      data-slot="agents-error"
      title="This machine did not answer"
      description={
        <span className="block break-words text-destructive">
          {messageOf(error)}
        </span>
      }
    >
      <Button
        variant="outline"
        size="sm"
        disabled={reading}
        onClick={readAgain}
      >
        {reading && <Spinner />}
        Try again
      </Button>
    </SettingRow>
  )
}

/**
 * The rows of the Providers group. While the runner is down, the error is in
 * the place of the rows: an old state must not read as the one of now.
 */
export function AgentsSetting() {
  const read = useAcpAgents()
  return (
    <>
      {read.agents?.map((provider) => (
        <AgentRow key={provider.id} provider={provider} />
      ))}
      {read.error !== null && <AgentsErrorRow {...read} />}
      {read.agents === undefined &&
        read.error === null &&
        agentsShape().map((shape) => (
          <AgentRowSkeleton key={shape.id} {...shape} />
        ))}
      <AddAgentRow />
    </>
  )
}
