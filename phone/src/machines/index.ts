// The machines of the app, with the Keychain and the network of the phone.
import { modelName } from "expo-device"

import live from "../../modules/tiller-live"
import pages from "../../modules/tiller-page"
import vault from "../../modules/tiller-vault"
import { createAlerts } from "./alerts"
import { createCopies } from "./copies"
import { phoneDevice } from "./device"
import { network } from "./network"
import { createPairing } from "./pairing"
import { onToken, phoneAlerts } from "./phone-alerts"
import { createMachines } from "./store"
import { appThreads } from "./threads"
import { waitingThreads } from "./waiting"

export const machines = createMachines({
  vault,
  send: network,
  forget: (runner) => pages.clear(runner).catch(() => undefined),
  copies: createCopies(phoneDevice),
})
export const threads = appThreads(machines, phoneDevice)
export const waiting = waitingThreads(machines)
export const pairing = createPairing({
  machines,
  send: network,
  // iOS gives the name that the owner chose only to an app with a permit.
  phoneName: modelName ?? "iPhone",
})

export const alerts = createAlerts({ machines, phone: phoneAlerts, live })
onToken(alerts.check)
live.addListener("onStartToken", alerts.check)
