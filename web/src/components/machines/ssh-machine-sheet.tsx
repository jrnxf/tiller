// "Add a machine over SSH" (desktop shell spec 5.26, issue 19), a step in
// the pane of the settings dialog (settings dialog spec 5.3). It asks for a
// host, then shows the four steps of the add as the main process
// runs them: connect, check, download and start. A host that ssh does not
// know stops at the connect step with its fingerprint, and ssh writes
// `known_hosts` only on "Trust and connect". A changed key, a refused
// sign-in and a host that does not answer stop with what to do. The app
// signs in with the owner's keys and agent only, so the step never asks for
// a password.
//
// Cancel returns to Machines. An add that runs goes on in the main process,
// and its card shows on Machines when it ends.
import { Field } from "@base-ui/react/field"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  CircleCheckIcon,
  CircleXIcon,
  KeyRoundIcon,
  LockIcon,
  WifiOffIcon,
} from "lucide-react"
import * as React from "react"

import { appVersionQuery, refreshRemoteMachines } from "@/api/remote-machines"
import { Button } from "@/components/ui/button"
import { CodeBlockCopyButton } from "@/components/ui/code-block"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { shell } from "@/lib/shell"
import { cn } from "@/lib/utils"

import type {
  RemoteFault,
  RemoteHostKey,
  RemoteMachine,
  RemoteProbe,
  RemoteStepName,
} from "../../../../desktop/contract"

const STEPS: { name: RemoteStepName; label: string }[] = [
  { name: "connect", label: "Connect" },
  { name: "check", label: "Check" },
  { name: "download", label: "Download" },
  { name: "start", label: "Start" },
]

type StepState = "wait" | "running" | "done" | "failed" | "ask"

type Phase =
  | { kind: "host" }
  | { kind: "running" }
  | { kind: "ask"; key: RemoteHostKey; trusting: boolean }
  | { kind: "failed"; fault: RemoteFault }
  | { kind: "done"; machine: RemoteMachine }

const idle: Record<RemoteStepName, StepState> = {
  connect: "wait",
  check: "wait",
  download: "wait",
  start: "wait",
}

/** "claude and codex found", from the agents that the check found. */
export function agentsWords(agents: string[]): string {
  if (agents.length === 0) return "no agent found"
  if (agents.length === 1) return `${agents[0]} found`
  return `${agents.slice(0, -1).join(", ")} and ${agents.at(-1)} found`
}

const CONNECT_FAULT: Partial<Record<RemoteFault["kind"], string>> = {
  "unknown-key": "waits for your answer",
  "changed-key": "host key changed",
  "no-sign-in": "no key was accepted",
  unreachable: "no connection",
}

function stepDetail(input: {
  name: RemoteStepName
  state: StepState
  host: string
  version: string
  probe: RemoteProbe | null
  fault: RemoteFault | null
}): string | null {
  const { name, state, host, version, probe, fault } = input
  if (state === "wait") return null
  if (state === "ask") return `${host} · ${CONNECT_FAULT["unknown-key"]}`
  if (state === "failed" && fault !== null) {
    if (name === "connect") {
      return `${host} · ${CONNECT_FAULT[fault.kind] ?? fault.message}`
    }
    return fault.message
  }
  switch (name) {
    case "connect":
      return state === "done" ? `${host} · key in known_hosts` : host
    case "check":
      return probe === null
        ? "Reads the system, the tools and the agents"
        : `${probe.os === "Darwin" ? "macOS" : probe.os} ${probe.cpu} · ${agentsWords(probe.agents)}`
    case "download":
      return state === "done"
        ? `runner ${version} · SHA256 matches SHA256SUMS · ~/.tiller/runner/versions/${version}/`
        : `runner ${version}${probe === null ? "" : ` for ${probe.asset.replace("tiller-runner-", "")}`}`
    case "start":
      return state === "done"
        ? "Runner up in the background"
        : "Starts the runner"
  }
}

function StepIcon({ state }: { state: StepState }) {
  const box = "flex size-5 items-center justify-center"
  switch (state) {
    case "done":
      return <CircleCheckIcon aria-hidden className="size-4 text-pass" />
    case "failed":
      return <CircleXIcon aria-hidden className="size-4 text-fail" />
    case "ask":
      return <KeyRoundIcon aria-hidden className="size-4 text-attn" />
    case "running":
      return (
        <span className="text-live">
          <Spinner aria-hidden />
        </span>
      )
    case "wait":
      return (
        <span className={box}>
          <span className="size-3 rounded-full border border-muted-foreground/40" />
        </span>
      )
  }
}

/** A command to run in Terminal, with Copy. */
function Command({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-background py-1 pr-1 pl-2.5 font-mono text-xs leading-5">
      <span className="min-w-0 flex-1 truncate">{text}</span>
      <CodeBlockCopyButton value={text} />
    </div>
  )
}

/** The line of ssh or of the host, as it was written. */
function RawLine({ line }: { line: string | null }) {
  if (line === null || line === "") return null
  return (
    <pre className="overflow-x-auto rounded-lg border bg-background px-2.5 py-2 font-mono text-xs leading-4 whitespace-pre-wrap text-muted-foreground">
      {line}
    </pre>
  )
}

function InlineCard({
  tone,
  icon: Icon,
  title,
  children,
  slot,
}: {
  tone: "attn" | "bad"
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  title: string
  children: React.ReactNode
  slot: string
}) {
  return (
    <div
      data-slot={slot}
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border p-3 text-xs leading-normal",
        tone === "attn"
          ? "border-attn-dot/60 bg-attn-soft"
          : "border-fail/35 bg-fail/6",
      )}
    >
      <div className="flex items-center gap-2 text-ui leading-5 font-medium">
        <Icon
          aria-hidden
          className={cn("size-4", tone === "attn" ? "text-attn" : "text-fail")}
        />
        {title}
      </div>
      {children}
    </div>
  )
}

function TrustCard({
  host,
  hostKey,
  trusting,
  onTrust,
  onCancel,
}: {
  host: string
  hostKey: RemoteHostKey
  trusting: boolean
  onTrust: () => void
  onCancel: () => void
}) {
  return (
    <InlineCard
      slot="ssh-trust"
      tone="attn"
      icon={KeyRoundIcon}
      title={`First connection to ${host}`}
    >
      <p className="text-muted-foreground">
        ssh does not know this host yet. Check the fingerprint on the host
        before you trust it.
      </p>
      <div className="rounded-lg border bg-background px-2.5 py-2 font-mono text-xs leading-normal break-all">
        <span className="block font-sans text-xs text-muted-foreground">
          {hostKey.type} key fingerprint
        </span>
        <span data-slot="ssh-fingerprint">{hostKey.fingerprint}</span>
      </div>
      <p className="text-muted-foreground">
        On {host}, run{" "}
        <code className="font-mono">
          ssh-keygen -lf /etc/ssh/ssh_host_{hostKey.type.toLowerCase()}_key.pub
        </code>
        . On "Trust and connect", ssh adds the key to{" "}
        <code className="font-mono">~/.ssh/known_hosts</code>.
      </p>
      <div className="flex gap-2">
        <Button size="sm" disabled={trusting} onClick={onTrust}>
          {trusting && <Spinner aria-hidden />}
          Trust and connect
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </InlineCard>
  )
}

function FaultCard({
  host,
  version,
  fault,
  onRetry,
}: {
  host: string
  version: string
  fault: RemoteFault
  onRetry: () => void
}) {
  const retry = (
    <div className="flex">
      <Button size="sm" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
  switch (fault.kind) {
    case "changed-key":
      return (
        <InlineCard
          slot="ssh-fault"
          tone="bad"
          icon={AlertTriangleIcon}
          title={`The host key of ${host} changed`}
        >
          <p className="text-muted-foreground">
            Someone may be between this Mac and {host}, or the host was set up
            again. The app stopped, and it does not try again.
          </p>
          <p className="text-muted-foreground">
            If you know why it changed, remove the old key in Terminal, then try
            again and check the new fingerprint.
          </p>
          <Command text={`ssh-keygen -R ${host.replace(/^.*@/, "")}`} />
          <RawLine line={fault.line} />
          {retry}
        </InlineCard>
      )
    case "no-sign-in":
      return (
        <InlineCard
          slot="ssh-fault"
          tone="bad"
          icon={LockIcon}
          title={`Could not sign in to ${host}`}
        >
          <p className="text-muted-foreground">
            The app signs in with your SSH keys and ssh-agent, never with a
            password. Add your key on {host} once, then try again.
          </p>
          <Command text={`ssh-copy-id ${host}`} />
          <RawLine line={fault.line} />
          {retry}
        </InlineCard>
      )
    case "unknown-key":
      // A Cancel in the trust dialog, or a host that showed another key.
      return (
        <InlineCard
          slot="ssh-fault"
          tone="bad"
          icon={KeyRoundIcon}
          title={`ssh did not store the host key of ${host}`}
        >
          <p className="text-muted-foreground">{fault.message}</p>
          <RawLine line={fault.line} />
          {retry}
        </InlineCard>
      )
    case "unreachable":
      return (
        <InlineCard
          slot="ssh-fault"
          tone="bad"
          icon={WifiOffIcon}
          title={`Cannot reach ${host}`}
        >
          <p className="text-muted-foreground">
            Check that the host is on, and that this Mac is on its network or
            VPN.
          </p>
          <RawLine line={fault.line ?? fault.message} />
          {retry}
        </InlineCard>
      )
    case "no-release":
      return (
        <p className="text-xs leading-normal text-muted-foreground">
          This app ({version}) has no release, so there is no runner build to
          download. Use a released version of the app to add a machine.
        </p>
      )
    default:
      return (
        <InlineCard
          slot="ssh-fault"
          tone="bad"
          icon={CircleXIcon}
          title={faultTitle(fault, host)}
        >
          <p className="text-muted-foreground">{fault.message}</p>
          <RawLine line={fault.line} />
          {retry}
        </InlineCard>
      )
  }
}

function faultTitle(fault: RemoteFault, host: string): string {
  switch (fault.kind) {
    case "unsupported":
      return `${host} cannot run the runner`
    case "checksum":
      return "The download does not match SHA256SUMS"
    case "download":
      return "The download failed"
    case "duplicate":
      return `This Mac has the runner on ${host} already`
    case "start":
      return "The runner did not start"
    default:
      return `The ${fault.step} step failed on ${host}`
  }
}

/** The user of an ssh host such as `dev@build-box`, or a placeholder. */
function loginUser(host: string): string {
  const at = host.lastIndexOf("@")
  return at > 0 ? host.slice(0, at) : "<user>"
}

/**
 * The notices of a machine: a runner that the app did not start, a runner of
 * another version than the app, one that sends no push to the phone of this
 * Mac, a host that ends it at logout, and automations that stop at a reboot.
 */
export function machineNotices(
  machine: RemoteMachine,
  appVersion = "",
): string[] {
  const notices: string[] = []
  if (machine.managed === "other") {
    notices.push(
      `A runner that this app did not start serves ${machine.host}. The app keeps it as it is.`,
    )
  } else if (appVersion !== "" && machine.version !== appVersion) {
    notices.push(
      `${machine.host} runs runner ${machine.version}, and this app is ${appVersion}. To run ${appVersion}, remove the runner from the host, then add the machine again.`,
    )
  }
  if (machine.pushKey === "own") {
    notices.push(
      `${machine.host} sends no notifications to a phone that uses tiller through this Mac. A device of ${machine.host} has notifications with the key of that host. Turn them off on that device, then reconnect ${machine.host}.`,
    )
  } else if (
    machine.pushKey === null &&
    machine.state === "up" &&
    machine.version === appVersion
  ) {
    notices.push(
      `${machine.host} sends no notifications to a phone that uses tiller through this Mac yet. Reconnect ${machine.host}.`,
    )
  }
  // A service runs outside each session, so a logout does not end it.
  if (machine.atReboot === "starts") return notices
  if (machine.atReboot === "stops") {
    notices.push(
      `The automations on ${machine.host} stop at a reboot, until this app connects again.`,
    )
    if (machine.lostEnv.length > 0) {
      notices.push(
        `tiller does not run as a service on ${machine.host}, because the service would not have ${machine.lostEnv.join(", ")}. Export it in the profile of your login shell there, such as ~/.profile. The next change of an automation tries again.`,
      )
    }
  }
  if (machine.stopsAtLogout && machine.logoutScope === "no-linger") {
    notices.push(
      `${machine.host} ends your processes at logout, and linger is off for your user, so the runner stops at logout. To keep it, run loginctl enable-linger on the host. At its next start, the runner moves to a user scope that lives past a logout. With no polkit on the host, the host admin runs sudo loginctl enable-linger ${loginUser(machine.host)}.`,
    )
  } else if (machine.stopsAtLogout && machine.logoutScope === null) {
    notices.push(
      `${machine.host} ends your processes at logout, so the runner stops when the SSH session ends. It runs in your session, so linger alone does not keep it. To keep it, ask the host admin to set KillUserProcesses=no in a file whose name ends in .conf under /etc/systemd/logind.conf.d/, such as 90-keep-processes.conf, and reload systemd-logind. This changes every user on the host.`,
    )
  }
  return notices
}

/** What the app says when the runner made itself a service there, or null. */
export function serviceNote(machine: RemoteMachine): string | null {
  return machine.atReboot === "starts"
    ? `tiller runs there as a service. It starts again after ${machine.host} reboots.`
    : null
}

function AddBody({
  active,
  onClose,
}: {
  active: boolean
  onClose: () => void
}) {
  const client = useQueryClient()
  const version = useQuery(appVersionQuery).data ?? ""
  const [host, setHost] = React.useState("")
  const [phase, setPhase] = React.useState<Phase>({ kind: "host" })
  const [steps, setSteps] = React.useState(idle)
  const [probe, setProbe] = React.useState<RemoteProbe | null>(null)
  // The host of the add that runs: state for the render, a ref for the
  // listener of the steps.
  const [running, setRunning] = React.useState("")
  const runningRef = React.useRef("")
  const trimmed = host.trim()

  React.useEffect(() => {
    if (shell === undefined) return
    return shell.onRemoteAddStep((step) => {
      if (step.host !== runningRef.current) return
      if (step.probe !== undefined) setProbe(step.probe)
      setSteps((current) => ({ ...current, [step.step]: step.state }))
    })
  }, [])

  const add = async () => {
    if (shell === undefined || trimmed === "") return
    runningRef.current = trimmed
    setRunning(trimmed)
    setSteps(idle)
    setProbe(null)
    setPhase({ kind: "running" })
    const result = await shell.addRemoteMachine(trimmed)
    refreshRemoteMachines(client)
    if (result.ok) {
      setSteps({
        connect: "done",
        check: "done",
        download: "done",
        start: "done",
      })
      setPhase({ kind: "done", machine: result.machine })
      return
    }
    if (result.fault.kind === "unknown-key" && result.key !== null) {
      setSteps({ ...idle, connect: "ask" })
      setPhase({ kind: "ask", key: result.key, trusting: false })
      return
    }
    setSteps((current) => ({ ...current, [result.fault.step]: "failed" }))
    setPhase({ kind: "failed", fault: result.fault })
  }

  const trust = async (key: RemoteHostKey) => {
    if (shell === undefined) return
    setPhase({ kind: "ask", key, trusting: true })
    const result = await shell.trustRemoteHost(running, key.fingerprint)
    if (!result.ok) {
      setSteps({ ...idle, connect: "failed" })
      setPhase({ kind: "failed", fault: result.fault })
      return
    }
    await add()
  }

  const reset = () => {
    runningRef.current = ""
    setRunning("")
    setSteps(idle)
    setProbe(null)
    setPhase({ kind: "host" })
  }

  const fault = phase.kind === "failed" ? phase.fault : null
  const shownHost = running === "" ? trimmed : running

  return (
    <>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <Field.Root className="flex flex-col gap-1.5">
          <Field.Label className="text-ui leading-4 font-medium">
            Host
          </Field.Label>
          <Input
            name="host"
            value={host}
            autoFocus={active}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="user@host"
            disabled={phase.kind !== "host"}
            onChange={(event) => setHost(event.target.value)}
          />
          <Field.Description className="text-xs leading-4 text-muted-foreground">
            A name from <code className="font-mono">~/.ssh/config</code>, or{" "}
            <code className="font-mono">user@host</code>. The app uses your SSH
            keys and agent.
          </Field.Description>
        </Field.Root>
        {phase.kind === "host" ? (
          <p className="text-xs leading-normal text-muted-foreground">
            The app connects, checks the host, has the host download the runner{" "}
            {version}, and starts it in the background.
          </p>
        ) : (
          <ol data-slot="ssh-steps" className="flex flex-col">
            {STEPS.map(({ name, label }, index) => {
              const state = steps[name]
              const detail = stepDetail({
                name,
                state,
                host: shownHost,
                version,
                probe,
                fault: fault?.step === name ? fault : null,
              })
              return (
                <li
                  key={name}
                  data-step={name}
                  data-state={state}
                  className={cn(
                    "relative grid grid-cols-[20px_1fr] gap-x-2.5",
                    index < STEPS.length - 1 &&
                      "pb-3.5 before:absolute before:top-5.5 before:bottom-0.5 before:left-[9.5px] before:w-px before:bg-border",
                  )}
                >
                  <span className="flex size-5 items-center justify-center">
                    <StepIcon state={state} />
                  </span>
                  <div className="min-w-0">
                    <div
                      className={cn(
                        "text-ui leading-5",
                        state === "wait"
                          ? "text-muted-foreground"
                          : "font-medium",
                      )}
                    >
                      {label}
                    </div>
                    {detail !== null && (
                      <div className="text-xs leading-4 [overflow-wrap:anywhere] text-muted-foreground">
                        {detail}
                      </div>
                    )}
                  </div>
                  {state === "ask" && phase.kind === "ask" && (
                    <div className="col-start-2 mt-2.5">
                      <TrustCard
                        host={shownHost}
                        hostKey={phase.key}
                        trusting={phase.trusting}
                        onTrust={() => void trust(phase.key)}
                        onCancel={reset}
                      />
                    </div>
                  )}
                  {state === "failed" &&
                    fault !== null &&
                    fault.step === name && (
                      <div className="col-start-2 mt-2.5">
                        <FaultCard
                          host={shownHost}
                          version={version}
                          fault={fault}
                          onRetry={() => void add()}
                        />
                      </div>
                    )}
                </li>
              )
            })}
          </ol>
        )}
        {phase.kind === "done" && (
          <div
            data-slot="ssh-done"
            className="flex flex-col items-center gap-1 py-2 text-center"
          >
            <CircleCheckIcon aria-hidden className="size-6 text-pass" />
            <div className="text-ui leading-5 font-medium">
              {phase.machine.host.replace(/^.*@/, "")} is ready
            </div>
            <div className="text-xs leading-4 text-muted-foreground">
              {serviceNote(phase.machine) ?? "Runner up in the background."}
            </div>
            {machineNotices(phase.machine, version).map((notice) => (
              <p
                key={notice}
                className="mt-2 rounded-lg bg-attn-soft px-3 py-2 text-left text-xs leading-4"
              >
                {notice}
              </p>
            ))}
          </div>
        )}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
      <div className="flex justify-end gap-2 pt-5">
        <Footer
          phase={phase}
          canConnect={trimmed !== "" && shell !== undefined}
          onConnect={() => void add()}
          onClose={onClose}
        />
      </div>
    </>
  )
}

function Footer({
  phase,
  canConnect,
  onConnect,
  onClose,
}: {
  phase: Phase
  canConnect: boolean
  onConnect: () => void
  onClose: () => void
}) {
  const close = (label: string, variant: "default" | "outline" = "outline") => (
    <Button variant={variant} onClick={onClose}>
      {label}
    </Button>
  )
  switch (phase.kind) {
    case "host":
      return (
        <>
          {close("Cancel")}
          <Button disabled={!canConnect} onClick={onConnect}>
            Connect
          </Button>
        </>
      )
    case "running":
    case "ask":
      return close("Cancel")
    case "done":
      return close("Done", "default")
    case "failed":
      return close("Close")
  }
}

/**
 * Add over SSH as a step in the pane of the settings dialog (settings
 * dialog spec 5.3). Cancel, Done and Close return to Machines.
 */
export function SshMachineStep({ onClose }: { onClose: () => void }) {
  return (
    <div data-slot="ssh-machine-step" className="flex flex-col gap-4">
      <p className="text-ui leading-5 text-muted-foreground">
        Run threads on a Linux box, a home server or another Mac.
      </p>
      <AddBody active onClose={onClose} />
    </div>
  )
}
