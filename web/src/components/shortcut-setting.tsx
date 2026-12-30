// The Shortcut group of Settings (desktop shell spec 5.14, issue 10): off by
// default, with a key picker. The key shows the window on a new thread, from
// any app. The picker turns down a key of the system and a key with one
// modifier, and a key that the system refuses keeps the old one, each with a
// line under the picker.
import * as React from "react"

import { SettingRow, SettingsGroup } from "@/components/settings-row"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  pickKey,
  setShortcut,
  shortcutLabel,
  useRefusedShortcut,
} from "@/lib/global-shortcut"
import { shell } from "@/lib/shell"
import { useWindowSettings } from "@/lib/window-settings"

import type { ShellApi } from "../../../desktop/contract"

/** The line under the picker when the system refuses the key. */
const KEY_REFUSED = "This key could not be set. Pick another."

/** The line under the picker for a key that it turns down. */
function blockedLine(why: "system" | "modifiers"): string {
  return why === "system"
    ? "macOS or most apps use this key. Pick another."
    : `Use two modifier keys or more, as ${shortcutLabel("Alt+Command+K")}.`
}

function ShortcutRow({ api }: { api: ShellApi }) {
  const { shortcut } = useWindowSettings()
  const refused = useRefusedShortcut()
  const [picking, setPicking] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  const [blocked, setBlocked] = React.useState<"system" | "modifiers" | null>(
    null,
  )
  const picker = React.useRef<HTMLButtonElement>(null)

  function send(key: string) {
    setSending(true)
    setShortcut(api, key)
      .catch((error: unknown) => {
        console.warn(`[shortcut] could not set the key: ${String(error)}`)
      })
      .finally(() => setSending(false))
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (!picking) return
    // The picker takes each key while it waits, so no key of the app runs.
    event.preventDefault()
    event.stopPropagation()
    if (event.key === "Escape") {
      setPicking(false)
      return
    }
    const pick = pickKey(event.nativeEvent)
    if (pick === null) return
    // A key that the picker turns down says why, and the picker waits on.
    if ("blocked" in pick) {
      setBlocked(pick.blocked)
      return
    }
    setBlocked(null)
    setPicking(false)
    send(pick.key)
  }

  return (
    <SettingRow
      data-slot="shortcut"
      data-key={shortcut ?? ""}
      title="Global shortcut"
      description={
        blocked !== null ? (
          <span
            data-slot="shortcut-blocked"
            data-why={blocked}
            role="alert"
            className="text-destructive"
          >
            {blockedLine(blocked)}
          </span>
        ) : refused !== null ? (
          <span
            data-slot="shortcut-refused"
            role="alert"
            className="text-destructive"
          >
            {KEY_REFUSED}
          </span>
        ) : (
          "Opens a new thread from any app."
        )
      }
    >
      <div className="flex items-center gap-2">
        {shortcut !== null && !picking && (
          <Kbd data-slot="shortcut-key">{shortcutLabel(shortcut)}</Kbd>
        )}
        <Button
          ref={picker}
          variant="outline"
          size="sm"
          data-slot="shortcut-pick"
          data-picking={picking ? "" : undefined}
          disabled={sending}
          aria-label={picking ? "Press the keys, or Escape to stop" : undefined}
          onClick={() => {
            setBlocked(null)
            setPicking((now) => !now)
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setPicking(false)}
        >
          {picking
            ? "Press the keys…"
            : shortcut === null
              ? "Set a key"
              : "Change"}
        </Button>
        {shortcut !== null && !picking && (
          <Button
            variant="ghost"
            size="sm"
            data-slot="shortcut-clear"
            disabled={sending}
            onClick={() => {
              setBlocked(null)
              send("")
              picker.current?.focus()
            }}
          >
            Clear
          </Button>
        )}
      </div>
    </SettingRow>
  )
}

/** The Shortcut group: the shell only, as the browser has no global key. */
export function ShortcutSetting() {
  if (!shell) return null
  return (
    <SettingsGroup label="Global" data-slot="shortcut-group">
      <ShortcutRow api={shell} />
    </SettingsGroup>
  )
}
