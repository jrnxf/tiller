// The unsaved work of the automation form. As a draft of a thread, it stays
// when the owner leaves and comes back, also after a reload.
import { z } from "zod"

import { formStateSchema, holdsWork, type FormState } from "./automation-form"

const PREFIX = "automation-form.v1:"
const listSchema = z.array(formStateSchema)

/** The values that the storage refused (a private window, a full store). */
const unsaved = new Map<string, unknown>()

function read(key: string): unknown {
  if (unsaved.has(key)) return unsaved.get(key)
  try {
    return JSON.parse(localStorage.getItem(PREFIX + key) ?? "null")
  } catch {
    return null
  }
}

/** `value` null: nothing would be missed. */
function write(key: string, value: unknown): void {
  unsaved.delete(key)
  try {
    if (value === null) localStorage.removeItem(PREFIX + key)
    else localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    if (value !== null) unsaved.set(key, value)
  }
}

const asideKey = (id: string | null) => `${id ?? "new"}:aside`

/** The form that was left with changes, or null. `id` null: a new one. */
export function keptForm(id: string | null): FormState | null {
  const parsed = formStateSchema.safeParse(read(id ?? "new"))
  return parsed.success ? parsed.data : null
}

/** Keeps the form, or drops it when it holds no work. */
export function keepForm(id: string | null, form: FormState | null): void {
  write(id ?? "new", form !== null && holdsWork(form) ? form : null)
}

/** The forms that another sentence put aside, from the oldest. */
export function asideForms(id: string | null): FormState[] {
  const parsed = listSchema.safeParse(read(asideKey(id)))
  return parsed.success ? parsed.data : []
}

export function keepAside(id: string | null, forms: readonly FormState[]) {
  write(asideKey(id), forms.length === 0 ? null : forms)
}

let round = 0
const readers = new Set<() => void>()

/** A change of it makes an open form start again from what is kept. */
export const formRound = {
  get: () => round,
  subscribe: (reader: () => void) => {
    readers.add(reader)
    return () => readers.delete(reader)
  },
  next: () => {
    round += 1
    for (const reader of readers) reader()
  },
}

/**
 * Brings a form back after a cancel. The work of a form that opened since
 * goes aside. `open` goes to the screen of the form.
 */
export async function bringBack(
  id: string | null,
  form: FormState,
  open: () => Promise<void>,
): Promise<void> {
  const since = keptForm(id)
  if (since !== null) keepAside(id, [...asideForms(id), since])
  keepForm(id, form)
  await open()
  formRound.next()
}
