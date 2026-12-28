// The machines that the owner added over SSH, as sources of the desktop shell
// (no-server issue 22). The app holds the connection to each one and says
// which runner answers there. This file puts them in `./other-machines`, so
// each screen reads them as it reads the other machines of a paired device. The
// name of each one is the name in Machines: the host that the owner typed.
import { shell } from "../lib/shell"
import { setShellMachines } from "./other-machines"

import type { RemoteLink } from "../../../desktop/contract"

/** "build-box" for "dev@build-box". */
export function hostName(host: string): string {
  return host.replace(/^.*@/, "")
}

let started: Promise<void> | null = null

/**
 * Follows the added machines, from the first call. It resolves when the page
 * knows them, which waits for no machine: the app answers from its own list.
 */
export function shellMachines(): Promise<void> {
  started ??= follow()
  return started
}

async function follow(): Promise<void> {
  if (shell === undefined) return
  const app = shell
  /** The count of the lists. Only the newest one sets the machines. */
  let count = 0
  let latest: Promise<void> | null = null
  const take = async (links: RemoteLink[]) => {
    const mine = ++count
    const cards = await app.remoteMachines().catch(() => [])
    if (mine !== count) return
    setShellMachines(
      links.flatMap(({ id, runnerId, state }) => {
        // The app does not know the runner there, so there is no path to it.
        if (runnerId === null) return []
        const card = cards.find((one) => one.id === id)
        const name =
          card === undefined ? "Another machine" : hostName(card.host)
        return [{ runner: runnerId, name, link: state }]
      }),
    )
  }
  app.onRemoteLinks((links) => {
    latest = take(links)
  })
  try {
    const links = await app.remoteLinks()
    // An event that came first is newer.
    latest ??= take(links)
  } catch {
    // The next event gives the list.
  }
  await latest
}
