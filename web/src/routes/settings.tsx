// The settings sections of the settings dialog (settings dialog spec 4):
// General, Notifications, Approvals, Shortcut, Phone, Providers and Devices.
// The dialog in components/settings/settings-dialog.tsx picks the pane. The
// browser app hides Shortcut, Phone and Providers, and keeps the new thread
// defaults and the repository marks of the host.
import { runsOnChoices } from "@jrnxf/tiller/chat/client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { readsHub } from "@/api/access"
import { useAcpAgentsAnswered } from "@/api/acp-agents"
import { api } from "@/api/client"
import {
  HOST_SPEAKS,
  RUNS_ON_LABELS,
  appSettings,
  useAppSettings,
} from "@/api/new-thread-ports"
import { readsMacRunner } from "@/api/runner-settings"
import { DevicesGroup } from "@/components/access/devices-group"
import { AcpAgentsSetting } from "@/components/acp-agents-setting"
import { AppIconSetting } from "@/components/app-icon-setting"
import {
  DevicePushSetting,
  PhonePushSetting,
} from "@/components/device-push-setting"
import { NotificationsSetting } from "@/components/notifications-setting"
import { PhoneSettings } from "@/components/phone-settings"
import {
  ChoiceControl,
  ChoiceSkeleton,
  PlainValue,
  SettingRow,
  SettingsGroup,
  SwitchSkeleton,
  type Choice,
} from "@/components/settings-row"
import { ShortcutSetting } from "@/components/shortcut-setting"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { setChatWidth, useChatWidth, type ChatWidth } from "@/lib/chat-width"
import { atDoor, readsHost, shell } from "@/lib/shell"
import {
  setDarkTheme,
  setTheme,
  useDarkTheme,
  useTheme,
  type DarkTheme,
  type Theme,
} from "@/lib/theme"
import {
  setWindowSettings,
  useWindowSettings,
  type TurnEndAlert,
} from "@/lib/window-settings"
import { PAIR_PATH } from "@/routes/sign-in"

import type { ShellApi, ShowIn } from "../../../desktop/contract"

const themes: readonly Choice<Theme>[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
]

function ThemeSetting() {
  const theme = useTheme()
  return (
    <SettingRow
      data-slot="theme-setting"
      title="Theme"
      description="System follows the setting of this device."
    >
      <ChoiceControl
        label="Theme"
        value={theme}
        choices={themes}
        onChange={setTheme}
      />
    </SettingRow>
  )
}

const darkThemes: readonly Choice<DarkTheme>[] = [
  { value: "ink", label: "Ink" },
  { value: "charcoal", label: "Charcoal" },
  { value: "smoke", label: "Smoke" },
]

function DarkThemeSetting() {
  const dark = useDarkTheme()
  return (
    <SettingRow
      data-slot="dark-theme-setting"
      title="Dark theme"
      description="Used when the theme is dark, or System on a dark device."
    >
      <ChoiceControl
        label="Dark theme"
        value={dark}
        choices={darkThemes}
        onChange={setDarkTheme}
      />
    </SettingRow>
  )
}

const chatWidths: readonly Choice<ChatWidth>[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "wide", label: "Wide" },
  { value: "full", label: "Full" },
]

function ChatWidthSetting() {
  const width = useChatWidth()
  return (
    <SettingRow
      data-slot="chat-width-setting"
      title="Chat width"
      description="How wide messages and the composer can grow on a large screen."
    >
      <ChoiceControl
        label="Chat width"
        value={width}
        choices={chatWidths}
        onChange={setChatWidth}
      />
    </SettingRow>
  )
}

function RunsOnSetting() {
  const settings = useAppSettings()
  const choices = runsOnChoices(HOST_SPEAKS).map((value) => ({
    value,
    label: RUNS_ON_LABELS[value],
  }))
  // One choice is no choice: while no host runner speaks the protocol,
  // each new thread runs on this Mac.
  if (!HOST_SPEAKS) {
    return (
      <SettingRow
        data-slot="runs-on-setting"
        title="Where a new thread runs"
        description="The host runs no threads yet."
      >
        <PlainValue>{RUNS_ON_LABELS.mac}</PlainValue>
      </SettingRow>
    )
  }
  return (
    <SettingRow
      data-slot="runs-on-setting"
      title="Where a new thread runs"
      description="You can change it for each thread."
    >
      <ChoiceControl
        label="Where a new thread runs"
        value={settings.newThreadRunsOn}
        choices={choices}
        onChange={(newThreadRunsOn) =>
          appSettings.write({ ...appSettings.read(), newThreadRunsOn })
        }
      />
    </SettingRow>
  )
}

const showInKey = ["show-in"] as const

const showInChoices: readonly Choice<ShowIn>[] = [
  { value: "dock", label: "Dock" },
  { value: "menu-bar", label: "Menu bar" },
  { value: "both", label: "Both" },
]

/** "Show the app in": the Dock, the menu bar item, or both (spec 5.14). */
function ShowInSetting({ api }: { api: ShellApi }) {
  const client = useQueryClient()
  const { data } = useQuery({
    queryKey: showInKey,
    queryFn: () => api.getShowIn(),
  })
  return (
    <SettingRow
      data-slot="show-in-setting"
      title="Show the app in"
      description="The menu bar item shows the threads that need you."
    >
      {data === undefined ? (
        <ChoiceSkeleton className="w-46" />
      ) : (
        <ChoiceControl
          label="Show the app in"
          value={data}
          choices={showInChoices}
          onChange={(where) => {
            client.setQueryData(showInKey, where)
            api
              .setShowIn(where)
              .catch((error: unknown) => {
                console.warn(`[tray] could not set the place: ${String(error)}`)
                toast.add({
                  title: "The app could not move there.",
                  description: "Try again.",
                  timeout: 8_000,
                })
              })
              .then(() => client.invalidateQueries({ queryKey: showInKey }))
          }}
        />
      )}
    </SettingRow>
  )
}

const openAtLoginKey = ["open-at-login"] as const

/** "Open the app at login": the login item of the app, as the system reads it. */
function OpenAtLoginSetting({ api }: { api: ShellApi }) {
  const client = useQueryClient()
  const { data } = useQuery({
    queryKey: openAtLoginKey,
    queryFn: async () => (await api.getOpenAtLogin()) === true,
  })
  const [sending, setSending] = React.useState(false)
  return (
    <SettingRow data-slot="open-at-login" title="Open the app at login">
      {data === undefined ? (
        <SwitchSkeleton />
      ) : (
        <Switch
          aria-label="Open the app at login"
          checked={data}
          disabled={sending}
          onCheckedChange={(on) => {
            setSending(true)
            // The switch shows what the system holds after the write: an
            // app with no signature can see the call fail with no error.
            api
              .setOpenAtLogin(on)
              .catch((error: unknown) => {
                console.warn(`[login] could not set the item: ${String(error)}`)
              })
              .then(() =>
                client.invalidateQueries({ queryKey: openAtLoginKey }),
              )
              .finally(() => setSending(false))
          }}
        />
      )}
    </SettingRow>
  )
}

const turnEndChoices: readonly Choice<TurnEndAlert>[] = [
  { value: "background", label: "In the background" },
  { value: "always", label: "Always" },
  { value: "never", label: "Never" },
]

/** The two alerts of this Mac, kept in the window (spec 5.18). */
function MacAlertSettings() {
  const settings = useWindowSettings()
  return (
    <>
      <SettingRow
        data-slot="alert-needs-you"
        title="Alert on this Mac when a thread needs you"
        description="An approval or a question."
      >
        <Switch
          aria-label="Alert on this Mac when a thread needs you"
          checked={settings.alertNeedsYou}
          onCheckedChange={(alertNeedsYou) =>
            setWindowSettings({ alertNeedsYou })
          }
        />
      </SettingRow>
      <SettingRow
        data-slot="alert-turn-end"
        title="Alert on this Mac when a turn ends"
        description="In the background: only while you use another app."
      >
        <ChoiceControl
          label="Alert on this Mac when a turn ends"
          value={settings.alertTurnEnd}
          choices={turnEndChoices}
          onChange={(alertTurnEnd) => setWindowSettings({ alertTurnEnd })}
        />
      </SettingRow>
    </>
  )
}

function ApprovalsSetting() {
  return (
    <SettingRow
      data-slot="ask-before-push"
      title="Ask before a push or a pull request"
      description="For runs on the host."
    >
      {/* The host asks each time, and no setting changes it yet. */}
      <Switch
        aria-label="Ask before a push or a pull request"
        checked
        disabled
      />
    </SettingRow>
  )
}

/**
 * Sign out (sign-in spec 5.5): the hub removes the credential of this
 * browser and clears its cookie. The page then shows the sign-in page.
 */
function SignOutSetting() {
  const [sending, setSending] = React.useState(false)
  return (
    <SettingRow
      data-slot="sign-out"
      title="Sign out"
      description="This device then needs a new pairing code to sign in."
    >
      <Button
        variant="outline"
        size="sm"
        disabled={sending}
        onClick={() => {
          setSending(true)
          api
            .delete("/v1/devices/current")
            .then(() => window.location.replace(PAIR_PATH))
            .catch((error: unknown) => {
              console.warn(`[sign-out] the hub refused: ${String(error)}`)
              toast.add({
                title: "This device could not sign out.",
                description: "Try again.",
                timeout: 8_000,
              })
              setSending(false)
            })
        }}
      >
        {sending && <Spinner />}
        Sign out
      </Button>
    </SettingRow>
  )
}

/**
 * The sections of the settings dialog that come from the groups of the
 * Settings screen (settings dialog spec, section 4). Each one is the body of
 * its pane: its groups, in order.
 */
export function GeneralSection() {
  return (
    <>
      <SettingsGroup label="Look" data-slot="look">
        <ThemeSetting />
        <DarkThemeSetting />
        <ChatWidthSetting />
        <AppIconSetting />
      </SettingsGroup>
      {shell && (
        <SettingsGroup label="App" data-slot="app">
          <ShowInSetting api={shell} />
          <OpenAtLoginSetting api={shell} />
        </SettingsGroup>
      )}
      {/* The door serves one machine: there is nothing to choose. */}
      {!atDoor && (
        <SettingsGroup label="New threads" data-slot="new-threads">
          <RunsOnSetting />
        </SettingsGroup>
      )}
    </>
  )
}

export function NotificationsSection() {
  return (
    <>
      {shell && (
        <SettingsGroup label="This Mac" data-slot="mac-alerts">
          <MacAlertSettings />
        </SettingsGroup>
      )}
      <SettingsGroup label="Push" data-slot="notifications">
        {atDoor ? (
          <DevicePushSetting />
        ) : readsHost ? (
          <NotificationsSetting />
        ) : (
          <PhonePushSetting />
        )}
      </SettingsGroup>
    </>
  )
}

export function ApprovalsSection() {
  return (
    <SettingsGroup label="Host" data-slot="approvals">
      <ApprovalsSetting />
    </SettingsGroup>
  )
}

/** The shell only: the browser has no global key. */
export const ShortcutSection = ShortcutSetting

/**
 * The agents of the runner. The number of rows is not known until the list
 * answers, so the group waits for it, and no row moves under the pointer.
 */
export function ProvidersSection() {
  const answered = useAcpAgentsAnswered()
  if (!answered) return null
  return (
    <SettingsGroup label="On this Mac" data-slot="providers">
      <AcpAgentsSetting />
    </SettingsGroup>
  )
}

export function DevicesSection() {
  return (
    <>
      {readsHub && (
        <SettingsGroup label="Paired with the hub" data-slot="devices">
          <DevicesGroup />
        </SettingsGroup>
      )}
      {readsHost && (
        <SettingsGroup label="This device" data-slot="this-device">
          <SignOutSetting />
        </SettingsGroup>
      )}
    </>
  )
}

/** Phone: the door of the runner of this Mac, and its paired phones. */
export function PhoneSection() {
  return <PhoneSettings />
}

/** Which sections have content in this build (spec, section 4). */
export const sectionShows = {
  notifications: () => true,
  // A page from a runner has none of these yet.
  approvals: () => !atDoor,
  machines: () => !atDoor,
  automations: () => !atDoor,
  shortcut: () => shell !== undefined,
  providers: () => readsMacRunner,
  phone: () => readsMacRunner,
  devices: () => readsHub || readsHost,
} as const
