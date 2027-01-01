// The settings dialog (settings dialog spec, sections 3 to 5): a section
// list in three groups and one pane, over the page that shows. Its place is
// the `settings` search parameter (`./use-settings`). A wide window shows
// the list beside the pane. A phone shows the list, then pushes a section
// over it.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { loadAcpAgents } from "@/api/acp-agents"
import { startPlanLimits } from "@/api/limits"
import { queryClient } from "@/api/queries"
import { DoorMachines } from "@/components/door-machines"
import {
  SETTINGS_DIALOG_ID,
  settingsSections,
  type SettingsSectionId,
} from "@/components/nav"
import {
  PageHeader,
  PaneFrameContext,
  ScreenError,
  type PaneFrame,
  type PaneHeaderProps,
} from "@/components/page"
import { AutomationsSection } from "@/components/settings/automations-section"
import { MachineDetail, RepositoryDetail } from "@/components/settings/details"
import {
  parentOf,
  valueOf,
  type SettingsPlace,
} from "@/components/settings/location"
import {
  useSettings,
  useSettingsPlace,
} from "@/components/settings/use-settings"
import { navRow } from "@/components/thin-sidebar"
import {
  DialogPanelBody,
  DialogPanelContent,
  DialogPanelHeader,
  DialogPanelNav,
  DialogPanelNavLabel,
  DialogPanelPhoneBar,
  DialogPanelPhoneGroup,
} from "@/components/ui/dialog-panel"
import { WorkspaceColumn } from "@/components/workspace/parts"
import { useIsPhone } from "@/hooks/use-media-query"
import { atDoor, inPhoneApp } from "@/lib/shell"
import { MachinesScreen, OpenMachineContext } from "@/routes/machines"
import { RepositoriesScreen, RepositoriesSkeleton } from "@/routes/repositories"
import {
  GeneralSection,
  NotificationsSection,
  PhoneSection,
  ProvidersSection,
  sectionShows,
  ShortcutSection,
} from "@/routes/settings"
import { UsageScreen } from "@/routes/usage"

const CLOSE = "Close settings"

/**
 * A pane of the dialog. Each draws its header and its column through the
 * frame of the pane (`PaneFrameContext`), as a screen does on a page, so a
 * screen moves into the dialog as it is.
 */
type Pane = {
  Screen: (props: { detail: string | null }) => React.ReactNode
  /** The pane while its screen waits for its data, at its size. */
  Skeleton?: () => React.ReactNode
}

/** A section of setting groups, under its title. */
function GroupsScreen({
  id,
  Body,
}: {
  id: SettingsSectionId
  Body: () => React.ReactNode
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={labelOf(id)} />
      <WorkspaceColumn className="flex flex-col gap-5">
        <Body />
      </WorkspaceColumn>
    </div>
  )
}

function groups(id: SettingsSectionId, Body: () => React.ReactNode): Pane {
  return { Screen: () => <GroupsScreen id={id} Body={Body} /> }
}

/** Machines: the cards, and a card opens its detail. */
function MachinesPane({ detail }: { detail: string | null }) {
  const settings = useSettings()
  if (detail !== null) return <MachineDetail id={detail} />
  return (
    <OpenMachineContext.Provider
      value={(id) =>
        settings.go({ kind: "section", section: "machines", detail: id })
      }
    >
      <MachinesScreen />
    </OpenMachineContext.Provider>
  )
}

function RepositoriesPane({ detail }: { detail: string | null }) {
  if (detail !== null) return <RepositoryDetail repository={detail} />
  return <RepositoriesScreen />
}

/** Usage: the limits of this Mac start with the pane, as with the page. */
function UsagePane() {
  React.useEffect(() => startPlanLimits(queryClient), [])
  return <UsageScreen />
}

const panes: Record<SettingsSectionId, Pane> = {
  general: groups("general", GeneralSection),
  notifications: groups("notifications", NotificationsSection),
  shortcut: groups("shortcut", ShortcutSection),
  machines: atDoor
    ? groups("machines", DoorMachines)
    : { Screen: MachinesPane },
  phone: groups("phone", PhoneSection),
  repositories: { Screen: RepositoriesPane, Skeleton: RepositoriesSkeleton },
  providers: groups("providers", ProvidersSection),
  automations: groups("automations", AutomationsSection),
  usage: { Screen: UsagePane },
}

/** The sections that have content in this build, in their order. */
function shownSections() {
  return settingsSections.filter((section) => {
    const shows = (sectionShows as Partial<Record<string, () => boolean>>)[
      section.id
    ]
    return shows === undefined || shows()
  })
}

/** The place to show: General for a section that this build hides. */
function shownPlace(place: SettingsPlace): SettingsPlace {
  if (place.kind === "list") return place
  return shownSections().some(({ id }) => id === place.section)
    ? place
    : { kind: "section", section: "general", detail: null }
}

const sectionGroups = ["App", "Where work runs", "Account"] as const

/** The section a wide window shows for a place: General for the list. */
function wideSection(place: SettingsPlace): SettingsSectionId {
  return place.kind === "list" ? "general" : place.section
}

function labelOf(id: SettingsSectionId): string {
  return settingsSections.find((section) => section.id === id)?.label ?? id
}

/** Picks a section from the list. */
function usePickSection() {
  const settings = useSettings()
  return (id: SettingsSectionId) =>
    settings.go({ kind: "section", section: id, detail: null })
}

function WideList({ active }: { active: SettingsSectionId }) {
  const pick = usePickSection()
  const shown = shownSections()
  return (
    <DialogPanelNav
      title="Settings"
      aria-label="Settings sections"
      data-slot="settings-sections"
    >
      {sectionGroups.map((group) => {
        const rows = shown.filter((section) => section.group === group)
        if (rows.length === 0) return null
        return (
          <React.Fragment key={group}>
            <DialogPanelNavLabel>{group}</DialogPanelNavLabel>
            {rows.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-settings-section={id}
                data-active={id === active || undefined}
                aria-current={id === active ? "page" : undefined}
                onClick={() => pick(id)}
                className={navRow}
              >
                <Icon aria-hidden />
                {label}
              </button>
            ))}
          </React.Fragment>
        )
      })}
    </DialogPanelNav>
  )
}

function PhoneList() {
  const pick = usePickSection()
  const shown = shownSections()
  return (
    <nav
      aria-label="Settings sections"
      data-slot="settings-sections"
      className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-3 pb-10"
    >
      {sectionGroups.map((group) => {
        const rows = shown.filter((section) => section.group === group)
        if (rows.length === 0) return null
        return (
          <DialogPanelPhoneGroup key={group} label={group}>
            {rows.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-settings-section={id}
                onClick={() => pick(id)}
                className="flex min-h-12 w-full items-center gap-3 px-3.5 text-left text-base outline-none not-last:border-b focus-visible:bg-muted/60 active:bg-muted"
              >
                <Icon aria-hidden className="size-4.5 text-muted-foreground" />
                <span className="flex-1">{label}</span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-4 text-muted-foreground"
                />
              </button>
            ))}
          </DialogPanelPhoneGroup>
        )
      })}
    </nav>
  )
}

/** The back control of a place: its parent, by name, or none. */
function backOf(
  place: SettingsPlace,
  phone: boolean,
  back: (parent: SettingsPlace) => void,
): { label: string; onBack: () => void } | undefined {
  const parent = parentOf(place)
  if (parent === null) return undefined
  if (parent.kind === "list") {
    return phone ? { label: "Settings", onBack: () => back(parent) } : undefined
  }
  return { label: labelOf(parent.section), onBack: () => back(parent) }
}

/**
 * The frame of a pane: the header of the dialog, with the crumb of a
 * detail, and its column. A phone shows the bar, and the actions of the
 * screen in a row under it.
 */
function useFrame(
  section: SettingsSectionId,
  detail: string | null,
  phone: boolean,
): PaneFrame {
  const { back, close } = useSettings()
  // One frame for each place, so the screen under it keeps its state.
  return React.useMemo<PaneFrame>(() => {
    const backTo = backOf({ kind: "section", section, detail }, phone, back)
    function Header({ title, sub, toolbar, children }: PaneHeaderProps) {
      const actions =
        toolbar === undefined && children === undefined ? undefined : (
          <>
            {toolbar}
            {children}
          </>
        )
      if (phone) {
        return (
          <>
            {inPhoneApp && section === "usage" ? (
              // The phone app opens Usage as a screen of its own.
              <DialogPrimitive.Title className="sr-only">
                {title}
              </DialogPrimitive.Title>
            ) : (
              <DialogPanelPhoneBar
                title={title}
                closeLabel={CLOSE}
                onClose={close}
                {...(backTo === undefined ? {} : { back: backTo })}
              />
            )}
            {actions !== undefined && (
              <div
                data-slot="settings-pane-actions"
                // A screen can give only actions that do not show now.
                className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 empty:hidden"
              >
                {actions}
              </div>
            )}
          </>
        )
      }
      return (
        <DialogPanelHeader
          title={title}
          sub={sub}
          closeLabel={CLOSE}
          onClose={close}
          {...(backTo === undefined ? {} : { back: backTo })}
        >
          {actions}
        </DialogPanelHeader>
      )
    }
    function Column({
      className,
      children,
    }: {
      className?: string
      children: React.ReactNode
    }) {
      return <DialogPanelBody className={className}>{children}</DialogPanelBody>
    }
    return { Header, Column }
  }, [section, detail, phone, back, close])
}

/**
 * A pane whose screen failed shows the error under its header, as the
 * error screen of a route does, and the rest of the app goes on. The pane
 * has a key for each place, so a move to another place starts again.
 */
class PaneErrorBoundary extends React.Component<
  { title: string; children: React.ReactNode },
  { error: unknown }
> {
  override state: { error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  override render() {
    if (this.state.error === null) return this.props.children
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title={this.props.title} />
        <ScreenError
          error={this.state.error}
          what={`the ${this.props.title.toLowerCase()}`}
          missing={`No ${this.props.title.toLowerCase()} found.`}
        />
      </div>
    )
  }
}

/** One section or detail, in the frame of the pane. */
function Pane({
  place,
  phone,
}: {
  place: Extract<SettingsPlace, { kind: "section" }>
  phone: boolean
}) {
  const frame = useFrame(place.section, place.detail, phone)
  const { Screen, Skeleton } = panes[place.section]
  return (
    <div
      data-settings-pane={place.section}
      data-settings-detail={place.detail ?? undefined}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <PaneFrameContext.Provider value={frame}>
        <PaneErrorBoundary title={labelOf(place.section)}>
          <React.Suspense
            fallback={Skeleton === undefined ? null : <Skeleton />}
          >
            <Screen detail={place.detail} />
          </React.Suspense>
        </PaneErrorBoundary>
      </PaneFrameContext.Provider>
    </div>
  )
}

/** The place a wide window shows: General for the list. */
function widePlace(
  place: SettingsPlace,
): Extract<SettingsPlace, { kind: "section" }> {
  return place.kind === "list"
    ? { kind: "section", section: wideSection(place), detail: null }
    : place
}

/** The phone: the list, or a section pushed over it. */
function PhoneSettings({ place }: { place: SettingsPlace }) {
  const settings = useSettings()
  if (place.kind === "section") {
    return <Pane key={valueOf(place)} place={place} phone />
  }
  return (
    <>
      <DialogPanelPhoneBar
        title="Settings"
        closeLabel={CLOSE}
        onClose={settings.close}
      />
      <PhoneList />
    </>
  )
}

/**
 * The dialog. It keeps the last place while it closes, so the pane does not
 * empty during the closing motion.
 */
export function SettingsDialog() {
  const asked = useSettingsPlace()
  const place = React.useMemo(
    () => (asked === null ? null : shownPlace(asked)),
    [asked],
  )
  const settings = useSettings()
  const phone = useIsPhone()
  const popup = React.useRef<HTMLDivElement>(null)
  const [shown, setShown] = React.useState<SettingsPlace | null>(place)
  if (place !== null && place !== shown) setShown(place)
  const open = place !== null
  // The agents of the runner load when the dialog opens, so Providers has its
  // rows when the owner gets there.
  React.useEffect(() => {
    if (open) loadAcpAgents(queryClient)
  }, [open])
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) settings.close()
      }}
    >
      <DialogPanelContent
        ref={popup}
        // The dialog itself takes the focus, so no row shows a focus ring
        // before the owner uses a key. Tab then reaches the list.
        initialFocus={popup}
        tabIndex={-1}
        data-dialog={SETTINGS_DIALOG_ID}
      >
        {shown !== null &&
          (phone ? (
            <PhoneSettings place={shown} />
          ) : (
            <>
              <WideList active={wideSection(shown)} />
              <Pane
                key={valueOf(widePlace(shown))}
                place={widePlace(shown)}
                phone={false}
              />
            </>
          ))}
      </DialogPanelContent>
    </DialogPrimitive.Root>
  )
}
