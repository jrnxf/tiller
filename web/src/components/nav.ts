import {
  BellIcon,
  BlocksIcon,
  BotIcon,
  CalendarClockIcon,
  CalendarIcon,
  ChartNoAxesColumnIcon,
  CircleAlertIcon,
  CommandIcon,
  KanbanIcon,
  ListIcon,
  ServerIcon,
  Settings2Icon,
  ShieldIcon,
  SmartphoneIcon,
  SquarePenIcon,
  TicketIcon,
  type LucideIcon,
} from "lucide-react"

/**
 * The screens that the "Go to" group of the palette lists (spec 5.11), by
 * id. The palette reads them from here, so the app keeps one list of
 * screens (app shape spec, row 24). Runs, Tickets, Known issues and Schedule
 * left the sidebar: the palette and an agent page reach them (spec 5.15).
 */
export const screens = {
  agents: { id: "agents", to: "/agents", label: "Agents", icon: BotIcon },
  board: { id: "board", to: "/board", label: "Board", icon: KanbanIcon },
  machines: {
    id: "machines",
    to: "/machines",
    label: "Machines",
    icon: ServerIcon,
  },
  usage: {
    id: "usage",
    to: "/usage",
    label: "Usage",
    icon: ChartNoAxesColumnIcon,
  },
  repositories: {
    id: "repositories",
    to: "/repositories",
    label: "Repositories",
    icon: BlocksIcon,
  },
  automations: {
    id: "automations",
    to: "/automations",
    label: "Automations",
    icon: CalendarClockIcon,
  },
  runs: { id: "runs", to: "/runs", label: "Runs", icon: ListIcon },
  tickets: {
    id: "tickets",
    to: "/tickets",
    label: "Tickets",
    icon: TicketIcon,
  },
  "known-issues": {
    id: "known-issues",
    to: "/known-issues",
    label: "Known issues",
    icon: CircleAlertIcon,
  },
  schedule: {
    id: "schedule",
    to: "/schedule",
    label: "Schedule",
    icon: CalendarIcon,
  },
} as const satisfies Record<
  string,
  { id: string; to: string; label: string; icon: LucideIcon }
>

/**
 * The new thread page (app shape spec 6.2). The app opens on it. On the
 * phone `/` is the home list, so the new thread opens above it at
 * `phoneTo` (thread screens issue 09): use `newThreadTo`.
 */
export const newThreadPage = {
  id: "new-thread",
  to: "/",
  phoneTo: "/threads/new",
  label: "New thread",
  icon: SquarePenIcon,
} as const

/** The path of the new thread page, for a phone or a wide window. */
export function newThreadTo(phone: boolean): "/" | "/threads/new" {
  return phone ? newThreadPage.phoneTo : newThreadPage.to
}

/** The settings page: ⌘, and the palette open it. */
export const settingsScreen = {
  id: "settings",
  to: "/settings",
  label: "Settings",
  icon: Settings2Icon,
} as const

/**
 * The sections of the settings dialog (settings dialog spec, section 4), in
 * their groups and their order. `id` is the stable logical id: the dialog is
 * `settings`, a section `settings/<id>`, a detail `settings/<id>/<detail>`.
 * The address names a section by its id (`?settings=machines/this-mac`).
 */
export const settingsSections = [
  { id: "general", group: "App", label: "General", icon: Settings2Icon },
  { id: "notifications", group: "App", label: "Notifications", icon: BellIcon },
  { id: "approvals", group: "App", label: "Approvals", icon: ShieldIcon },
  { id: "shortcut", group: "App", label: "Shortcut", icon: CommandIcon },
  {
    id: "machines",
    group: "Where work runs",
    label: "Machines",
    icon: ServerIcon,
  },
  {
    id: "repositories",
    group: "Where work runs",
    label: "Repositories",
    icon: BlocksIcon,
  },
  {
    id: "providers",
    group: "Where work runs",
    label: "Providers",
    icon: BotIcon,
  },
  {
    id: "automations",
    group: "Where work runs",
    label: "Automations",
    icon: CalendarClockIcon,
  },
  {
    id: "usage",
    group: "Account",
    label: "Usage",
    icon: ChartNoAxesColumnIcon,
  },
  { id: "devices", group: "Account", label: "Devices", icon: SmartphoneIcon },
] as const satisfies readonly {
  id: string
  group: "App" | "Where work runs" | "Account"
  label: string
  icon: LucideIcon
}[]

export type SettingsSectionId = (typeof settingsSections)[number]["id"]

/** The id of the settings dialog: the id of its key row (⌘,). */
export const SETTINGS_DIALOG_ID = "settings"
