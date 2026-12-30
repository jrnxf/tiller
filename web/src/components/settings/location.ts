// The place of the settings dialog in the address (settings dialog spec,
// section 5.1): `?settings=<section>` or `?settings=<section>/<detail>`, on
// the page that shows under the dialog. `?settings=all` is the section list
// of the phone. Pure, so a unit test covers each rule.
import { settingsSections, type SettingsSectionId } from "@/components/nav"

/** The section list of the phone. A wide window shows General for it. */
export const SECTION_LIST = "all"

/** Where the dialog is: the list, a section, or a detail of a section. */
export type SettingsPlace =
  | { kind: "list" }
  | { kind: "section"; section: SettingsSectionId; detail: string | null }

const sectionIds: ReadonlySet<string> = new Set(
  settingsSections.map((section) => section.id),
)

function isSection(id: string): id is SettingsSectionId {
  return sectionIds.has(id)
}

/**
 * The place of a `settings` value, or null when the dialog is closed. An
 * unknown section opens General, so an old or a broken link still opens the
 * dialog. A detail is the rest of the value after the first slash, so a
 * repository detail keeps its own slash (`repositories/acme/web`).
 */
export function placeOf(value: unknown): SettingsPlace | null {
  if (typeof value !== "string") return null
  if (value === SECTION_LIST) return { kind: "list" }
  const slash = value.indexOf("/")
  const id = slash === -1 ? value : value.slice(0, slash)
  const rest = slash === -1 ? "" : value.slice(slash + 1)
  if (!isSection(id))
    return { kind: "section", section: "general", detail: null }
  return { kind: "section", section: id, detail: rest === "" ? null : rest }
}

/** The `settings` value of a place. */
export function valueOf(place: SettingsPlace): string {
  if (place.kind === "list") return SECTION_LIST
  return place.detail === null
    ? place.section
    : `${place.section}/${place.detail}`
}

/**
 * The place that Back of the pane opens: a detail goes to its section, and
 * a section goes to the list. The list has none: Back closes the dialog.
 */
export function parentOf(place: SettingsPlace): SettingsPlace | null {
  if (place.kind === "list") return null
  if (place.detail !== null) return { ...place, detail: null }
  return { kind: "list" }
}

/**
 * Whether a move from one place to another replaces the history entry. A
 * move into a detail, or from the list into a section, pushes an entry, so
 * Back returns. A move between sections replaces it, so Back from any
 * section closes the dialog in one step.
 */
export function replacesEntry(
  from: SettingsPlace | null,
  to: SettingsPlace,
): boolean {
  if (from === null) return false
  if (to.kind === "list") return true
  if (to.detail !== null) return false
  if (from.kind === "list") return false
  return true
}
