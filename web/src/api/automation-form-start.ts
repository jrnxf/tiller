// What a screen hands to the form of an automation (automations spec 5.15).
// It goes in the state of the history entry (`HistoryState.automationForm`),
// not in the URL: the text is the owner's own words. A reload keeps it.
import type {
  AutomationDraft,
  AutomationDraftField,
} from "@jrnxf/tiller/chat/protocol"

export type AutomationFormStart = {
  /** The sentence that the owner typed. "" with none. */
  text: string
  /** What the runner read in that text. Null: nothing was read. */
  draft: AutomationDraft | null
  /** The field to open the form at. Null: its top. */
  field: AutomationDraftField | null
}
