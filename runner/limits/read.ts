import { planLimits } from "."
import { codexAnsweredNotReady, codexProvider } from "../providers/codex"

import type { PlanLimits } from "@jrnxf/tiller/chat/protocol"

/**
 * The answer of `GET /v1/limits`. The Codex probe reads the limits with the
 * provider list and keeps them for 10m. The read waits for the probe only
 * when there is no Codex reading yet. After that, a probe runs in the
 * background, and the read answers with the windows it has. A Codex whose
 * last probe answered not ready (signed out) gives no reading, so the read
 * starts no probe and does not wait: the app reads each 30s, and a probe can
 * take 5s.
 */
export async function readLimits(): Promise<PlanLimits[]> {
  if (codexAnsweredNotReady()) return planLimits.list()
  const probe = codexProvider()
  if (!planLimits.list().some(({ provider }) => provider === "codex")) {
    await probe
  }
  return planLimits.list()
}
