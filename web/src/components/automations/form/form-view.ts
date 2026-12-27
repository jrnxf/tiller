// What each part of the automation form reads and calls (automations spec
// 5.15). The page and its fields share one set of values, so no part can show
// an older one.
import * as React from "react"

import type {
  AutomationSettings,
  AutomationTrigger,
  ProviderInfo,
} from "@jrnxf/tiller/chat/protocol"

import type {
  FormBase,
  FormField,
  FormHand,
  FormValues,
  Mark,
  Problems,
} from "@/api/automation-form"
import type {
  LostPlace,
  PlaceOption,
  RunnerOption,
} from "@/api/automation-options"
import type { SummaryNames } from "@/api/automation-summary"

/** What the form shows. */
export type FormFacts = {
  edit: boolean
  phone: boolean
  /** The live automation, or the defaults of a new one. */
  base: FormBase
  values: FormValues
  /** What the owner typed in the cap: it can be no number yet. */
  capText: string | undefined
  /** The repository that a move to the runner of now left behind, or null. */
  lostPlace: LostPlace | null
  /** The problems that show now. */
  problems: Problems
  settings: AutomationSettings
  now: number
  device: string
  runners: readonly RunnerOption[]
  places: readonly PlaceOption[]
  providers: readonly ProviderInfo[]
  names: SummaryNames
}

export type FormView = FormFacts & {
  mark: (field: FormField) => Mark
  change: (hand: FormHand) => void
  pickRunner: (id: string) => void
  /** Puts a rule in the schedule, as the owner's own change. */
  applyRule: (trigger: AutomationTrigger) => void
  /** Shows a field and puts the focus in it. */
  goTo: (field: FormField) => void
  openSettings: () => void
}

const FormContext = React.createContext<FormView | null>(null)
export const FormProvider = FormContext.Provider

export function useForm(): FormView {
  const view = React.use(FormContext)
  if (view === null) throw new Error("This part is not inside the form.")
  return view
}
