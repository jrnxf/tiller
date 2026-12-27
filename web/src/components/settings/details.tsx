// The details of the settings dialog (settings dialog spec 4): This Mac,
// the host, a machine over SSH, and a repository. Each draws its header and
// its column through the pane of the dialog, as a screen does.
import { useSuspenseQuery } from "@tanstack/react-query"

import { readsHub } from "@/api/access"
import { remoteMachinesQuery } from "@/api/remote-machines"
import { pairingTitle, PairingStep } from "@/components/access/pairing-sheet"
import { HubSettings } from "@/components/hub-settings"
import { MacSettings } from "@/components/mac-settings"
import { SshMachineStep } from "@/components/machines/ssh-machine-sheet"
import { PageHeader } from "@/components/page"
import { useSettings } from "@/components/settings/use-settings"
import { WorkspaceColumn } from "@/components/workspace/parts"
import { repositoryParams } from "@/lib/repository-params"
import { readsHost, shell } from "@/lib/shell"
import {
  ADD_SSH_DETAIL,
  HOST_DETAIL,
  HostCard,
  MAC_DETAIL,
  PAIR_DETAIL,
  RemoteMachineCard,
  ThisMacCard,
} from "@/routes/machines"
import { RepositorySettingsGroups } from "@/routes/repository-settings"

const detailScreen = "flex h-full min-h-0 flex-col"

/** A detail whose machine or repository this app does not know. */
function MissingDetail({ title, line }: { title: string; line: string }) {
  return (
    <div data-screen="settings-detail" className={detailScreen}>
      <PageHeader title={title} />
      <WorkspaceColumn>
        <p
          data-slot="detail-missing"
          className="text-ui leading-5 text-muted-foreground"
        >
          {line}
        </p>
      </WorkspaceColumn>
    </div>
  )
}

/** This Mac: its card, then the settings of its runner and of the hub. */
function ThisMacDetail() {
  return (
    <div data-screen="machine-detail" className={detailScreen}>
      <PageHeader title="This Mac" />
      <WorkspaceColumn className="flex flex-col gap-6">
        <ThisMacCard />
        <MacSettings />
        <HubSettings />
      </WorkspaceColumn>
    </div>
  )
}

/** The host: its card, with the last 24h open. */
function HostDetail() {
  return (
    <div data-screen="machine-detail" className={detailScreen}>
      <PageHeader title="Host" />
      <WorkspaceColumn className="flex flex-col gap-3">
        <HostCard open />
      </WorkspaceColumn>
    </div>
  )
}

/** A machine over SSH, by its `user@host`: its card and its actions. */
function RemoteDetail({ host }: { host: string }) {
  const { data } = useSuspenseQuery(remoteMachinesQuery)
  const machine = data.find((row) => row.host === host)
  if (machine === undefined) {
    return (
      <MissingDetail
        title={host}
        line="This Mac has no machine by this name."
      />
    )
  }
  return (
    <div data-screen="machine-detail" className={detailScreen}>
      <PageHeader title={host.replace(/^.*@/, "")} />
      <WorkspaceColumn className="flex flex-col gap-3">
        <RemoteMachineCard machine={machine} />
      </WorkspaceColumn>
    </div>
  )
}

/** Pair a machine: the code of a new runner, as a step in the pane. */
function PairMachineDetail() {
  return (
    <div data-screen="machine-step" className={detailScreen}>
      <PageHeader title={pairingTitle("runner")} />
      <WorkspaceColumn>
        <PairingStep kind="runner" />
      </WorkspaceColumn>
    </div>
  )
}

/** Add over SSH, as a step in the pane. Its last button returns. */
function AddSshDetail() {
  const settings = useSettings()
  return (
    <div data-screen="machine-step" className={detailScreen}>
      <PageHeader title="Add a machine over SSH" />
      <WorkspaceColumn>
        <SshMachineStep
          onClose={() =>
            settings.back({
              kind: "section",
              section: "machines",
              detail: null,
            })
          }
        />
      </WorkspaceColumn>
    </div>
  )
}

/** The detail of a machine, by its id in the dialog. */
export function MachineDetail({ id }: { id: string }) {
  if (id === PAIR_DETAIL && readsHub) return <PairMachineDetail />
  if (id === ADD_SSH_DETAIL && shell !== undefined) return <AddSshDetail />
  if (id === MAC_DETAIL && shell !== undefined) return <ThisMacDetail />
  if (id === HOST_DETAIL && readsHost) return <HostDetail />
  if (shell !== undefined && id !== MAC_DETAIL && id !== HOST_DETAIL) {
    return <RemoteDetail host={id} />
  }
  return (
    <MissingDetail title={id} line="This app has no machine by this name." />
  )
}

/** A repository, by its `owner/name`: the settings of its new threads. */
export function RepositoryDetail({ repository }: { repository: string }) {
  if (repositoryParams(repository).name === "") {
    return (
      <MissingDetail
        title={repository}
        line="A repository name has an owner and a name."
      />
    )
  }
  return (
    <div data-screen="repository-settings" className={detailScreen}>
      <PageHeader
        title={<span className="font-mono text-sm">{repository}</span>}
      />
      <WorkspaceColumn className="flex flex-col gap-5">
        <RepositorySettingsGroups repository={repository} />
      </WorkspaceColumn>
    </div>
  )
}
