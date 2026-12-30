// Opens, moves and closes the settings dialog (settings dialog spec, 5.1
// and 5.2). The place lives in the `settings` search parameter of the page
// that shows, so the page stays under the dialog, Back walks out of it, and
// a reload keeps it open.
import { useRouter, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { type SettingsSectionId } from "@/components/nav"
import {
  placeOf,
  replacesEntry,
  valueOf,
  type SettingsPlace,
} from "@/components/settings/location"

/**
 * The last section of this window: ⌘, and the Settings row open it again.
 * A detail is not kept, as a closed dialog has no need of one.
 */
let lastSection: SettingsSectionId = "general"

/** The place of the dialog, or null when it is closed. */
export function useSettingsPlace(): SettingsPlace | null {
  const value = useRouterState({
    select: (state) =>
      (state.location.search as Record<string, unknown>).settings,
  })
  return React.useMemo(() => placeOf(value), [value])
}

export type SettingsControl = {
  /** Opens the dialog at a section or a detail, or the last section. */
  open: (section?: SettingsSectionId, detail?: string | null) => void
  /** Moves the open dialog to a place. */
  go: (place: SettingsPlace) => void
  /** Back of the pane: the entry before, when the dialog pushed this one. */
  back: (parent: SettingsPlace) => void
  close: () => void
}

/** The controls of the settings dialog. */
export function useSettings(): SettingsControl {
  const router = useRouter()

  return React.useMemo(() => {
    // The history state `settingsDepth` counts the entries the dialog
    // pushed: 1 for the entry that opened it, one more for each detail.
    // Close goes back that many, so Back after a close does not open the
    // dialog again.
    // The place at the time of the call, not of the last render.
    const placeNow = () =>
      placeOf(
        (router.state.location.search as Record<string, unknown>).settings,
      )
    const depthNow = (): number => {
      return router.history.location.state.settingsDepth ?? 0
    }
    // Whether the entry under this one shows the dialog too. A dialog that
    // a link opened has depth 0, and its first detail still has a place of
    // the dialog under it.
    const belowNow = (): boolean =>
      router.history.location.state.settingsBelow === true
    const move = (to: SettingsPlace | null, replace: boolean) => {
      if (to?.kind === "section") lastSection = to.section
      const location = router.buildLocation({
        to: ".",
        search: (prev: Record<string, unknown>) => {
          const { settings: _settings, ...rest } = prev
          return to === null ? rest : { ...rest, settings: valueOf(to) }
        },
        hash: (prev: string | undefined) => prev ?? "",
        // oxlint-disable-next-line typescript/no-explicit-any -- the search of the page under the dialog belongs to its own route, so no route type fits
      } as any)
      const depth = to === null ? 0 : replace ? depthNow() : depthNow() + 1
      const below = to !== null && (replace ? belowNow() : placeNow() !== null)
      void router.navigate({
        href: location.href,
        replace,
        state: { settingsDepth: depth, settingsBelow: below },
      })
    }
    return {
      open: (section, detail = null) => {
        const to: SettingsPlace = {
          kind: "section",
          section: section ?? lastSection,
          detail,
        }
        move(to, placeNow() !== null)
      },
      go: (to) => move(to, replacesEntry(placeNow(), to)),
      back: (parent) => {
        // An entry that the dialog pushed over another of its own goes
        // back to it. The first entry of the dialog moves in place.
        if (belowNow()) router.history.back()
        else move(parent, true)
      },
      close: () => {
        const depth = depthNow()
        if (depth === 0) {
          move(null, true)
          return
        }
        // Back past each entry the dialog pushed. A dialog that a link
        // opened is still on the entry there, so it closes in place.
        const stop = router.history.subscribe(() => {
          stop()
          if (placeNow() !== null) move(null, true)
        })
        router.history.go(-depth)
      },
    }
  }, [router])
}
