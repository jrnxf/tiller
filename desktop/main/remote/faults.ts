// The fault of a call to an added machine (desktop shell spec 5.26), in the
// words of the card: from ssh itself, or from the script that ran on the host.

import {
  type RemoteFault,
  type RemoteFaultKind,
  type RemoteStepName,
} from "../../contract"
import { parseScript } from "./install"
import { type SshFault, type SshResult } from "./ssh"

const SSH_MESSAGES: Record<SshFault["kind"], string> = {
  "unknown-key": "This Mac does not know the host key.",
  "changed-key": "The host key differs from the one this Mac knows.",
  "no-sign-in": "No key of yours opens this host.",
  unreachable: "The host does not answer.",
}

export function sshFault(fault: SshFault, step: RemoteStepName): RemoteFault {
  return {
    kind: fault.kind,
    step,
    message: SSH_MESSAGES[fault.kind],
    line: fault.line,
  }
}

export function fault(
  kind: RemoteFaultKind,
  step: RemoteStepName,
  message: string,
  line: string | null = null,
): RemoteFault {
  return { kind, step, message, line }
}

export function lastLine(text: string): string | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return lines.at(-1) ?? null
}

/** The fault of a script that ran over SSH, or null when it went well. */
export function scriptFault(
  result: SshResult,
  step: RemoteStepName,
): RemoteFault | null {
  if (result.fault !== null) return sshFault(result.fault, step)
  const output = parseScript(result.stdout)
  if (output.fail !== null) {
    const kinds: RemoteFaultKind[] = [
      "no-release",
      "download",
      "checksum",
      "missing",
      "stop",
    ]
    const kind = kinds.find((item) => item === output.fail?.kind) ?? "other"
    return fault(kind, step, output.fail.text, null)
  }
  if (output.startError !== null)
    return fault("start", "start", output.startError)
  if (result.status !== 0) {
    return fault(
      "other",
      step,
      `The script on the host exited with status ${result.status ?? "none"}.`,
      lastLine(result.stderr),
    )
  }
  return null
}
