// The form of an automation, "Say it, then check it" (automations spec 5.15):
// the sentence, what tiller understood, then each field in the groups of a
// settings page. The route gives it loaded data.
import { CannotWait, placeOf, providerLabelOf } from "@jrnxf/tiller/chat/client"
import {
  readsSentences,
  withEventRepository,
  type Automation,
  type AutomationDraft,
  type ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"
import { useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import { GROUPS, groupsOf, LimitRow, type FieldDef } from "./form-fields"
import { FieldMark, FieldProblem, FormButton } from "./form-parts"
import {
  FormProvider,
  useForm,
  type FormFacts,
  type FormView,
} from "./form-view"
import { SentenceField } from "./sentence-field"
import { NoteRow, UnderstoodCard, UnderstoodSkeleton } from "./understood-card"
import { useAutomationActs } from "@/api/automation-acts"
import { previewOf } from "@/api/automation-draft-view"
import {
  changedElsewhere,
  createOf,
  baseOfPicked,
  dateIn,
  emptyForm,
  fieldOfRefusal,
  holdsWork,
  leavesThread,
  markOf,
  patchOf,
  problemsOf,
  valuesOf,
  withBase,
  withDraft,
  withHand,
  withText,
  withoutHand,
  withRunner,
  type FormBase,
  type FormField,
  type FormState,
  type Mark,
  type Problems,
} from "@/api/automation-form"
import {
  asideForms,
  bringBack,
  formRound,
  keepAside,
  keepForm,
  keptForm,
} from "@/api/automation-form-drafts"
import { lostPlaceOf, modelWords, samePlaceOn } from "@/api/automation-options"
import { ApiRequestError } from "@/api/client"
import { formOfTrigger, sameTrigger } from "@/api/schedule-parts"
import { readSentence, useSentenceDraft } from "@/api/use-sentence-draft"
import { PageHeader, SectionLabel } from "@/components/page"
import { useSettings } from "@/components/settings/use-settings"
import { PhoneSheet } from "@/components/thread/thread-phone"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { toast } from "@/components/ui/toast"
import { scrollMotion, useIsPhone } from "@/hooks/use-media-query"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { AutomationFormStart } from "@/api/automation-form-start"
import type { PlaceOption } from "@/api/automation-options"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const TRY = [
  "remind me to check the deploy every weekday at 9",
  "every weekday at 9, write my standup from yesterday's commits",
  "every hour on weekdays, tell me when main goes red",
]

/** What the route loaded for the form. */
export type FormData = Pick<FormView, "base" | "runners" | "device"> & {
  /** The limits and the defaults of a machine. Each one has its own. */
  settingsOf: (runner: string | null) => FormView["settings"]
  names: Omit<FormView["names"], "model">
  /** The live automation, also a deleted one. Null for a new one. */
  live: Automation | null
  /** The runner that reads the sentence of a reminder. */
  reader: string | null
  /** The folders and the providers of a runner. */
  placesOf: (runner: string | null) => PlaceOption[]
  /** `place`: the default model differs by folder. */
  providersOf: (
    runner: string | null,
    place: ThreadPlace | null,
  ) => FormView["providers"]
  /** The runner told its providers. For another machine, its threads tell some. */
  knowsProviders: (runner: string) => boolean
}

/** False for no machine, and for one that the app is not connected to. */
const isConnected = (runners: FormData["runners"], runner: string | null) =>
  runners.some(({ id, state }) => id === runner && state !== "removed")

/**
 * A new form on a machine that is still there. The folder of a removed one
 * means nothing on the next one, so the same repository there replaces it.
 */
function onConnected(form: FormState, data: FormData): FormState {
  const old = form.picked
  if (old !== undefined && isConnected(data.runners, old.runner)) return form
  const { runner, model, place } = data.base
  const next = { ...form, picked: { runner, model, place } }
  const said = form.hand.place ?? form.draft?.fields.place
  if (old === undefined || said == null || form.hand.runner !== undefined) {
    return next
  }
  const there = samePlaceOn(said, data.placesOf(runner))
  return {
    ...next,
    hand: { ...form.hand, place: there === null ? null : placeOf(there) },
  }
}

type Start = { form: FormState; back: boolean; aside: FormState[] }

/**
 * The form of the first render. What the screen before handed over wins over
 * the kept work, unless the kept work grew out of it (a reload).
 */
function startOf(
  id: string | null,
  start: AutomationFormStart | null,
  data: FormData,
): Start {
  const fit = (form: FormState) =>
    id === null ? onConnected(form, data) : form
  const found = keptForm(id)
  const kept = found === null ? null : fit(found)
  const aside = asideForms(id).map(fit)
  if (start === null || (start.text.trim() === "" && start.draft === null)) {
    const form = kept ?? aside.at(-1) ?? null
    return {
      form: form ?? fit(emptyForm),
      back: form !== null,
      aside: kept === null ? aside.slice(0, -1) : aside,
    }
  }
  const handed = JSON.stringify([start.text, start.draft, start.defaults])
  if (kept?.handed === handed) return { form: kept, back: false, aside }
  const { text, draft, defaults } = start
  const read = draft === null ? null : text.trim()
  return {
    form: fit({
      ...emptyForm,
      text,
      draft,
      read,
      handed,
      // The preview that led here showed its own.
      picked:
        id === null && defaults != null
          ? {
              runner: defaults.runner,
              model: {
                provider: defaults.provider,
                model: defaults.model,
                effort: defaults.effort ?? null,
              },
              place: defaults.place ?? null,
            }
          : undefined,
    }),
    back: false,
    aside: kept === null ? aside : [...aside, kept],
  }
}

/** The field of the form that a screen before it names. */
const startField = (start: AutomationFormStart | null): FormField | null =>
  start === null || start.field === null
    ? null
    : start.field === "trigger"
      ? "schedule"
      : start.field

const LABELS: Record<FormField, string> = {
  kind: "kind",
  name: "name",
  prompt: "prompt",
  schedule: "start",
  timeZone: "time zone",
  place: "repository",
  runner: "run place",
  model: "model",
  result: "result",
  quiet: "quiet runs",
  mode: "permission mode",
  cap: "runs a day",
}

const listWords = (words: readonly string[]) =>
  words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`

const fieldDef = (field: FormField): FieldDef | undefined =>
  GROUPS.flatMap(({ fields }) => fields).find((one) => one.field === field)

/** The group of a field, as a list of one or none. */
const groupIdOf = (field: FormField | null): string[] =>
  GROUPS.filter(({ fields }) => fields.some((one) => one.field === field)).map(
    ({ id }) => id,
  )

const opensSheet = (phone: boolean, field: FormField) =>
  phone && fieldDef(field)?.inline !== true

export function AutomationForm({
  id,
  start,
  data,
}: {
  id: string | null
  start: AutomationFormStart | null
  data: FormData
}) {
  const { live, runners, device } = data
  const edit = id !== null
  const phone = useIsPhone()
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const { open } = useSettings()
  const acts = useAutomationActs()
  const now = useClockValue((at) => Math.floor(at / MINUTE)) * MINUTE

  const [first] = React.useState(() => ({
    ...startOf(id, start, data),
    base: data.base,
  }))
  const [form, setForm] = React.useState(first.form)
  const [back, setBack] = React.useState(first.back)
  const [aside, setAside] = React.useState(first.aside)
  const other = aside.at(-1)
  const picked =
    form.picked !== undefined && isConnected(runners, form.picked.runner)
      ? form.picked
      : data.base
  const settings = data.settingsOf(form.hand.runner ?? picked.runner)
  // An edit starts from the automation. A new one takes the defaults of the
  // machine that the owner chose.
  const base = edit ? data.base : baseOfPicked(data.base, picked, settings)
  const names: FormView["names"] = {
    ...data.names,
    model: (provider, model) =>
      modelWords(data.providersOf(base.runner, base.place), provider, model),
  }
  const [tried, setTried] = React.useState(false)
  const [busy, setBusy] = React.useState<"save" | "delete" | null>(null)
  /** What the runner refused, until the owner changes a field. */
  const [refused, setRefused] = React.useState<{
    field: FormField | null
    text: string
  } | null>(null)
  // The field that the screen before the form named.
  const [sheet, setSheet] = React.useState(() => {
    const at = startField(start)
    return at !== null && opensSheet(phone, at) ? at : null
  })
  const [unfolded, setUnfolded] = React.useState<ReadonlySet<string>>(
    () => new Set(groupIdOf(startField(start))),
  )

  // The work stays when the owner leaves, until a save or a cancel.
  const done = React.useRef(false)
  const mounted = React.useRef(false)
  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  React.useEffect(() => {
    if (!done.current) keepForm(id, form)
  }, [id, form])
  // The work before a new sentence stays too, until the owner opens it.
  React.useEffect(() => keepAside(id, aside), [id, aside])

  const values = valuesOf(base, form, settings, now, edit)
  const found = problemsOf(values, settings, edit ? base : null, now)
  const places = data.placesOf(values.runner)
  const providers = data.providersOf(values.runner, values.place)
  // An automation that exists keeps its model until the owner moves it.
  const moves =
    !edit ||
    values.runner !== base.runner ||
    values.model.provider !== base.model.provider
  if (
    values.kind === "run" &&
    moves &&
    values.runner !== null &&
    data.knowsProviders(values.runner) &&
    !providers.some(({ id: one }) => one === values.model.provider)
  ) {
    found.model = {
      text: `${names.runner(values.runner)} does not have ${providerLabelOf(values.model.provider)}. Choose another model.`,
    }
  }
  const problems: Problems = Object.fromEntries(
    Object.entries(found).filter(([, problem]) => tried || !problem.gap),
  )
  if (refused?.field != null && problems[refused.field] === undefined) {
    problems[refused.field] = { text: refused.text }
  }
  const change: FormView["change"] = (hand) => {
    setForm((held) => withHand(held, hand, base, edit))
    setRefused(null)
    setBack(false)
  }

  const rows = React.useRef(new Map<FormField, HTMLElement>())
  /** Scrolls to a field and puts the focus in it, after the next paint. */
  const focusField = (field: FormField) => {
    requestAnimationFrame(() => {
      const row = rows.current.get(field)
      row?.scrollIntoView({ block: "center", behavior: scrollMotion() })
      // The input that has to change comes before the first control.
      const wrong = row?.querySelector<HTMLElement>("[aria-invalid=true]")
      const first = row?.querySelector<HTMLElement>(
        "input:not([type=hidden]):not([aria-hidden]), textarea, button:not(:disabled)",
      )
      // Space on a radio that is not checked would change the value.
      const checked = row?.querySelector<HTMLElement>(
        "[role=radio][aria-checked=true]",
      )
      const next = wrong ?? checked ?? first
      next?.focus({ preventScroll: true })
    })
  }
  const goTo = (field: FormField) => {
    // A folded group opens first.
    setUnfolded((held) => new Set([...held, ...groupIdOf(field)]))
    if (opensSheet(phone, field)) setSheet(field)
    else focusField(field)
  }

  const mark = (field: FormField): Mark => {
    const of = markOf(field, form, base, edit)
    // A field with no value has no default to check.
    const none =
      (field === "schedule" && values.trigger === null) ||
      ((field === "name" || field === "prompt") && values[field] === "")
    return none ? "own" : of
  }

  const facts: FormFacts = {
    edit,
    phone,
    base,
    values,
    capText: form.hand.cap,
    lostPlace:
      values.place === null
        ? lostPlaceOf(form.home?.place ?? null, places)
        : null,
    problems,
    settings,
    now,
    device,
    runners,
    places,
    providers,
    names,
  }
  const view: FormView = {
    ...facts,
    mark,
    change,
    pickRunner: (runner) => {
      const find = (place: ThreadPlace) => {
        const there = samePlaceOn(place, data.placesOf(runner))
        return there === null ? null : placeOf(there)
      }
      setForm((held) => withRunner(held, runner, values, find, base, edit))
      setRefused(null)
      setBack(false)
    },
    applyRule: (trigger) =>
      change({
        schedule: {
          ...formOfTrigger(trigger, dateIn(now + DAY, trigger.rule.timeZone)),
          event: values.schedule.event,
        },
        timeZone: trigger.rule.timeZone,
      }),
    goTo,
    openSettings: () => open("automations"),
  }

  // --- The sentence ---------------------------------------------------------

  // The runner and the provider that read. A change of the run place or of
  // the model reads nothing again: the owner changed only that field.
  // A reminder runs no agent, so its runner says nothing about who reads.
  const noAgent = edit && base.kind === "reminder"
  const readerOf = () => ({
    runner: (noAgent ? data.reader : values.runner) ?? "",
    provider: base.model.provider,
  })
  const [reader, setReader] = React.useState(readerOf)
  const kind = data
    .providersOf(noAgent ? data.reader : base.runner, base.place)
    .find((one) => one.id === reader.provider)?.kind
  // A runner that is not on this Mac lists only what its threads used.
  const { provider } = reader
  const known = provider === "claude" || provider === "codex" ? provider : "acp"
  const reads = readsSentences({ kind: kind ?? known })

  const defaults = {
    ...reader,
    runnerName: names.runner(reader.runner),
    model: "",
    madeBy: { kind: "page" as const },
  }

  /** Saves what the summary shows. It rejects with words for the owner. */
  const save = async (): Promise<Automation | null> => {
    // Enter in the sentence comes here too, with the Save button off.
    if (live?.deletedAt != null) throw new Error("Restore it to change it.")
    setTried(true)
    const [wrong] = Object.keys(found)
    if (wrong !== undefined) {
      goTo(wrong as FormField)
      throw new Error("A field needs you.")
    }
    const body = edit ? null : createOf(values)
    const patch = edit ? patchOf(values, base) : {}
    if (!edit && body === null) {
      const text = "A field is not valid. Check each one."
      setRefused({ field: null, text })
      throw new Error(text)
    }
    setBusy("save")
    setRefused(null)
    try {
      const saved =
        body !== null
          ? await acts.create(body, values.runner)
          : live !== null && Object.keys(patch).length === 0
            ? live
            : await acts.change(id ?? "", patch)
      done.current = true
      keepForm(id, null)
      // The owner can be on another page when the answer comes.
      if (mounted.current) leave(saved?.id ?? id)
      return saved
    } catch (error) {
      const cause = error instanceof Error ? error.cause : null
      const refusal = cause instanceof ApiRequestError ? cause : null
      const sent =
        refusal !== null && refusal.status >= 400 && refusal.status < 500
      const field = sent ? fieldOfRefusal(refusal.code) : null
      const text =
        sent || edit || cause instanceof CannotWait
          ? wordsOf(error)
          : "The machine did not answer. The automation can be there already, so look at the list before you try again."
      setRefused({ field, text })
      if (field !== null) goTo(field)
      throw error
    } finally {
      setBusy(null)
    }
  }

  /**
   * To the automation after a save, with no way back into the form. Null: a
   * new one that waits for the machine. The list shows it.
   */
  const leave = (saved: string | null) => {
    if (edit && canGoBack) router.history.back()
    else if (saved === null)
      void navigate({ to: "/automations", replace: true })
    else {
      void navigate({
        to: "/automations/$id",
        params: { id: saved },
        replace: true,
      })
    }
  }

  const cancel = () => {
    if (busy !== null) return
    done.current = true
    keepForm(id, null)
    // The page before can be this form too, and must not show this work.
    const stop = router.subscribe("onResolved", () => {
      stop()
      formRound.next()
    })
    if (canGoBack) router.history.back()
    else if (edit) {
      void navigate({ to: "/automations/$id", params: { id }, replace: true })
    } else void navigate({ to: "/automations", replace: true })
    if (!holdsWork(form)) return
    // A press on the wrong button must not lose the work.
    toast.add({
      id: "automation-form-cancel",
      title: edit ? "Your changes are gone" : "The automation is not saved",
      timeout: 8_000,
      data: { undo: true },
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close("automation-form-cancel")
          void bringBack(id, form, () =>
            edit
              ? navigate({ to: "/automations/$id/edit", params: { id } })
              : navigate({ to: "/automations/new" }),
          )
        },
      },
    })
  }

  const remove = async () => {
    if (id === null || busy !== null) return
    setBusy("delete")
    setRefused(null)
    let deleted: boolean
    try {
      deleted = await acts.act(id, "delete")
    } catch (error) {
      setRefused({ field: null, text: wordsOf(error) })
      setBusy(null)
      return
    }
    done.current = true
    keepForm(id, null)
    void navigate({ to: "/automations", replace: true })
    // The list shows a delete that waits.
    if (!deleted) return
    toast.add({
      id: `automation-deleted-${id}`,
      title: `Deleted “${base.name}”`,
      timeout: 8_000,
      data: { undo: true },
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close(`automation-deleted-${id}`)
          void restore(id)
        },
      },
    })
  }

  const restore = async (gone: string) => {
    try {
      await acts.act(gone, "restore")
    } catch (error) {
      toast.add({
        title: "It did not come back",
        description: wordsOf(error),
      })
    }
  }

  // The save and the form of a gap are one act here: both check each field.
  const trySave = () => void save().catch(() => {})
  const field = useSentenceDraft({
    placeName: names.place,
    defaults,
    limits: settings.limits,
    read: (text, signal) =>
      readSentence({ ...reader, timeZone: values.timeZone }, text, signal),
    create: save,
    created: () => {},
    failed: () => {},
    openForm: (_text, draft) => {
      if (draft !== null) trySave()
    },
  })
  // What the sentence says goes under the changes by hand, once a read.
  const [taken, setTaken] = React.useState<AutomationDraft | null>(null)
  if (field.draft !== null && field.draft !== taken) {
    setTaken(field.draft)
    setForm(withDraft(form, field.draft, base, edit))
    setRefused(null)
    setTried(false)
    setBack(false)
  }
  const { phase } = field.state
  const reading = phase === "reading"
  // No draft came, so the owner fills in the fields.
  if (phase === "none" && !form.manual) setForm({ ...form, manual: true })

  const onText = (text: string) => {
    setForm(withText(form, text))
    setBack(false)
    if (!reading) setReader(readerOf())
    field.setText(text)
  }
  const onEnter = () => {
    if (busy !== null) return
    const text = form.text.trim()
    if (text === "") return
    // A text that came with its draft was read before this page.
    if (text === form.read && phase !== "shown") {
      trySave()
      return
    }
    field.setText(form.text)
    field.submit()
  }

  const sentence = React.useRef<HTMLTextAreaElement>(null)
  const setText = field.setText
  /** Reads the text of a form that came back, unless its draft is of it. */
  const readAgain = ({ text, read }: FormState) => {
    // The empty text first, so that the same text starts a read too.
    setText("")
    if (text.trim() !== "" && text.trim() !== read) setText(text)
  }
  React.useEffect(() => {
    const at = startField(start)
    if (at !== null) {
      if (!opensSheet(phone, at)) focusField(at)
    } else if (!edit && !holdsWork(first.form)) {
      sentence.current?.focus({ preventScroll: true })
    }
    // A text that nothing read yet, as after a runner that was away.
    readAgain(first.form)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the start of the page, once
  }, [])

  // --- What shows -----------------------------------------------------------

  const { draft } = form
  const shows =
    edit ||
    !reads ||
    form.manual ||
    draft !== null ||
    Object.keys(form.hand).length > 0
  const notes =
    draft === null
      ? []
      : previewOf(withHome(draft, values.home), defaults, {
          now: new Date(now),
          limits: settings.limits,
          placeName: names.place,
        }).notes.flatMap((note) => {
          const at: FormField | null =
            note.field === "trigger" ? "schedule" : note.field
          if (edit && at === "kind") return []
          // An event with no repository says so. Each other gap shows in the
          // summary.
          const asks =
            note.kind === "missing" &&
            at === "schedule" &&
            draft.fields.event !== undefined
          if (note.kind !== "guess" && note.kind !== "unread" && !asks) {
            return []
          }
          // The owner changed it by hand, so the note is done.
          if (at !== null && form.hand[at] !== undefined) return []
          return [{ ...note, at }]
        })
  const missed = [
    ...new Set<FormField>(
      notes.flatMap(({ kind: of, at }) =>
        of === "unread" && at !== null ? [at] : [],
      ),
    ),
  ]
  const opened = form.opened ?? first.base
  const moved = edit ? changedElsewhere(opened, base) : []
  // A field that the owner did not touch follows the live automation.
  const over = moved.filter((one) => markOf(one, form, base, edit) !== "own")
  const under = moved.filter((one) => markOf(one, form, base, edit) === "own")
  const valueOf = (one: FormField, from: Partial<FormState>) =>
    fieldDef(one)?.value({
      ...facts,
      values: valuesOf(
        base,
        { draft: null, hand: {}, ...from },
        settings,
        now,
        edit,
      ),
    }) ?? ""

  const saveDisabled =
    !shows ||
    reading ||
    live?.deletedAt != null ||
    Object.values(found).some((problem) => problem.gap !== true)
  const word = values.kind === "run" ? "automation" : "reminder"

  const stateNotes = live !== null && (
    <StateNotes live={live} base={base} values={values} />
  )
  const body = (
    <>
      {reads && (
        <SentenceField
          ref={sentence}
          text={form.text}
          unread={
            form.text.trim() === form.read
              ? (draft?.unread ?? []).flatMap(({ said }) => said ?? [])
              : []
          }
          reading={reading}
          message={field.state.phase === "none" ? field.state.message : null}
          edit={edit}
          onText={onText}
          onEnter={onEnter}
        />
      )}
      {live?.deletedAt != null && id !== null && (
        <NoteRow
          action={{
            label: "Restore",
            command: "restore-automation",
            onClick: () => void restore(id),
          }}
        >
          This {word} is deleted. Restore it to change it.
        </NoteRow>
      )}
      {back && (
        <NoteRow
          action={{
            label: "Discard",
            command: "discard-form",
            onClick: () => {
              setForm({ ...emptyForm, picked: form.picked })
              setBack(false)
              field.setText("")
            },
          }}
        >
          Your unsaved {edit ? "changes are" : "work is"} back.
        </NoteRow>
      )}
      {other !== undefined && (
        <NoteRow
          action={{
            label: "Open it",
            command: "open-kept-form",
            onClick: () => {
              setAside([
                ...(holdsWork(form) ? [form] : []),
                ...aside.slice(0, -1),
              ])
              setForm(other)
              // Its own Mac reads its text.
              setReader({
                runner:
                  other.hand.runner ?? other.picked?.runner ?? reader.runner,
                provider: other.picked?.model.provider ?? reader.provider,
              })
              readAgain(other)
            },
          }}
        >
          You left another one with no save: “
          {(other.hand.name ?? other.draft?.fields.name ?? other.text).slice(
            0,
            80,
          )}
          ”.
        </NoteRow>
      )}
      {reading ? (
        <UnderstoodSkeleton />
      ) : shows ? (
        <div className="animate-in duration-150 fade-in-0">
          <UnderstoodCard>{stateNotes}</UnderstoodCard>
        </div>
      ) : (
        <Blank
          onPick={(text) => {
            onText(text)
            field.submit()
            sentence.current?.focus({ preventScroll: true })
          }}
          onManual={() => {
            setForm({ ...form, manual: true })
            goTo("name")
          }}
        />
      )}
      {refused !== null && refused.field === null && (
        <p role="alert" className="text-ui leading-5 text-destructive">
          {refused.text}
        </p>
      )}
      {!reading &&
        notes.map((note) => (
          <NoteRow
            key={note.key}
            kind={note.kind === "unread" ? "unread" : "info"}
            action={
              note.at === null
                ? undefined
                : {
                    label: "Change",
                    command: `change-${note.at}`,
                    onClick: () => goTo(note.at ?? "schedule"),
                  }
            }
          >
            {note.text}
            {note.kind === "unread" &&
              note.at === null &&
              " Set it in the fields below."}
          </NoteRow>
        ))}
      {!reading &&
        edit &&
        // The reader says "run" for a text with no task, as a new time.
        draft?.fields.prompt !== undefined &&
        draft.fields.kind !== undefined &&
        draft.fields.kind !== base.kind && (
          <NoteRow>
            The sentence reads as{" "}
            {base.kind === "run" ? "a reminder" : "a task for an agent"}. The
            kind of one that exists cannot change, so make a new one for it.
          </NoteRow>
        )}
      {!reading &&
        draft !== null &&
        (form.clash as FormField[]).map((one) => (
          <NoteRow
            key={`clash-${one}`}
            action={{
              label: "Use the sentence",
              command: `use-sentence-${one}`,
              onClick: () => setForm(withoutHand(form, one)),
            }}
          >
            Your change of the {LABELS[one]} stays. The sentence says:{" "}
            {short(valueOf(one, { draft }))}
          </NoteRow>
        ))}
      {over.map((one) => (
        <NoteRow
          key={`over-${one}`}
          action={{
            label: "Use that one",
            command: `use-live-${one}`,
            onClick: () => setForm(withBase(form, one)),
          }}
        >
          Another device changed the {LABELS[one]} too:{" "}
          {short(valueOf(one, {}))}. A save puts yours in its place.
        </NoteRow>
      ))}
      {under.length > 0 && (
        <NoteRow>
          Another device changed the{" "}
          {listWords(under.map((one) => LABELS[one]))}. The form shows the new{" "}
          {under.length === 1 ? "value" : "values"}.
        </NoteRow>
      )}
      {shows && (
        <Customize
          missed={tried ? [] : missed}
          gaps={Object.values(found).some((problem) => problem.gap === true)}
          unfolded={unfolded}
          onUnfold={(group) => setUnfolded(new Set(unfolded).add(group))}
          rows={rows}
          onOpen={setSheet}
        />
      )}
    </>
  )

  const saveWords = edit
    ? "Save"
    : phone
      ? "Create"
      : values.kind === "run"
        ? "Create automation"
        : "Create reminder"
  const title = `${edit ? "Edit" : "New"} ${edit || shows ? word : "automation"}`
  const sub = edit
    ? base.name
    : holdsWork(form)
      ? "Not saved yet"
      : "Nothing saved yet"

  return (
    <FormProvider value={view}>
      <form
        noValidate
        data-screen={edit ? "edit-automation" : "new-automation"}
        data-automation={id ?? undefined}
        className="flex h-full min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault()
          if (!saveDisabled && busy === null) trySave()
        }}
      >
        {phone ? (
          <header
            data-slot="phone-header"
            className="grid h-13 shrink-0 grid-cols-[5rem_minmax(0,1fr)_5rem] items-center px-2"
          >
            <Button
              variant="ghost"
              data-command="cancel-automation-form"
              disabled={busy !== null}
              focusableWhenDisabled
              // oxlint-disable-next-line shadcn/no-restyle -- a text button of the phone header, with a 44px area
              className="h-11 justify-self-start px-2 text-base font-normal"
              onClick={cancel}
            >
              Cancel
            </Button>
            <div className="min-w-0 text-center">
              <h1 className="truncate text-sm/4.75 font-semibold">{title}</h1>
              <p className="truncate text-xs/4 text-muted-foreground">{sub}</p>
            </div>
            <Button
              type="submit"
              data-command="save-automation"
              disabled={saveDisabled}
              focusableWhenDisabled
              aria-busy={busy === "save" || undefined}
              // oxlint-disable-next-line shadcn/no-restyle -- the pill of the phone header: 36px to see, and 44px to press
              className="relative h-9 justify-self-end rounded-full px-3.5 after:absolute after:-inset-1"
            >
              {saveWords}
            </Button>
          </header>
        ) : (
          <PageHeader title={title} sub={sub}>
            {edit && (
              <>
                <Button
                  size="sm"
                  variant="destructive"
                  data-command="delete-automation"
                  disabled={busy !== null || live?.deletedAt != null}
                  focusableWhenDisabled
                  onClick={() => void remove()}
                >
                  <Trash2Icon aria-hidden />
                  Delete
                </Button>
                <Separator
                  orientation="vertical"
                  className="mx-0.5 h-4.5! self-center!"
                />
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              data-command="cancel-automation-form"
              disabled={busy !== null}
              focusableWhenDisabled
              onClick={cancel}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              data-command="save-automation"
              disabled={saveDisabled}
              focusableWhenDisabled
              aria-busy={busy === "save" || undefined}
            >
              {saveWords}
            </Button>
          </PageHeader>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className={COLUMN}>
            {body}
            {phone && edit && (
              <Button
                variant="destructive"
                size="touch"
                data-command="delete-automation"
                disabled={busy !== null || live?.deletedAt != null}
                className="mt-2"
                onClick={() => void remove()}
              >
                Delete {word}
              </Button>
            )}
          </div>
        </div>
        {phone && (
          <FieldSheet
            field={sheet}
            onClose={() => setSheet(null)}
            rows={rows}
          />
        )}
      </form>
    </FormProvider>
  )
}

/**
 * The draft with its event in the repository of the form. The place can change
 * after the read, so the draft keeps the gap and each render fills it.
 */
function withHome(draft: AutomationDraft, home: string | null) {
  const answer = withEventRepository(
    { state: "read", draft },
    home ?? undefined,
  )
  return answer.state === "read" ? answer.draft : draft
}

/** The words of an act that did not work. */
const wordsOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

const short = (text: string) =>
  text.length > 120 ? `${text.slice(0, 120)}…` : text

export const COLUMN =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the safe area of the phone home bar, which no scale step holds
  "mx-auto flex w-full max-w-180 flex-col gap-4 px-8 pt-6 pb-12 max-md:gap-3.5 max-md:px-4 max-md:pt-1.5 max-md:pb-[max(3rem,env(safe-area-inset-bottom))]"

/** What the owner must know about an automation that exists. */
function StateNotes({
  live,
  base,
  values,
}: {
  live: Automation
  base: FormBase
  values: FormView["values"]
}) {
  const same = sameTrigger(values.trigger, base.trigger)
  const lines = [
    live.state === "paused" &&
      "It is paused, so no run starts until you resume it.",
    live.state === "ended" &&
      (same
        ? "It has ended. A new time starts it again."
        : "It had ended. A save starts it again."),
    live.thread !== null &&
      leavesThread(values, base) &&
      values.result !== "new_thread" &&
      "The next run starts a new thread. The thread of now stays as it is.",
  ].filter((line) => line !== false)
  return lines.map((line) => (
    <p key={line} className="text-xs leading-4.5 text-pretty">
      {line}
    </p>
  ))
}

/** The page before the first sentence. */
function Blank({
  onPick,
  onManual,
}: {
  onPick: (text: string) => void
  onManual: () => void
}) {
  return (
    <>
      <div className="flex flex-col gap-2">
        <SectionLabel>Try one</SectionLabel>
        <div className="flex flex-wrap gap-2">
          {TRY.map((text) => (
            <Button
              key={text}
              data-command="try-sentence"
              size="chip"
              variant="outline"
              // oxlint-disable-next-line shadcn/no-restyle -- a whole sentence wraps on a phone, so the chip grows with it
              className="h-auto min-h-7 px-3 py-1 text-left whitespace-normal max-md:min-h-11 max-md:rounded-2xl max-md:py-2 pointer-coarse:min-h-11"
              onClick={() => onPick(text)}
            >
              {text}
            </Button>
          ))}
        </div>
      </div>
      <p className="rounded-xl border border-dashed border-input px-4 py-6 text-center text-ui leading-5 text-muted-foreground">
        What tiller understood shows here, with the next three runs.
      </p>
      <FormButton
        variant="ghost"
        data-command="set-each-field"
        className="self-center"
        onClick={onManual}
      >
        <Settings2Icon aria-hidden />
        Set each field yourself
      </FormButton>
    </>
  )
}

type Rows = React.RefObject<Map<FormField, HTMLElement>>

function useRow(rows: Rows, field: FormField) {
  return React.useCallback(
    (node: HTMLElement | null) => {
      if (node === null) rows.current.delete(field)
      else rows.current.set(field, node)
    },
    [rows, field],
  )
}

function Customize({
  missed,
  gaps,
  unfolded,
  onUnfold,
  rows,
  onOpen,
}: {
  /** The fields of the parts that were not read. Their groups stay open. */
  missed: readonly FormField[]
  /** A field has no value yet. */
  gaps: boolean
  unfolded: ReadonlySet<string>
  onUnfold: (group: string) => void
  rows: Rows
  onOpen: (field: FormField) => void
}) {
  const view = useForm()
  const groups = groupsOf(view)
  const folds = missed.length > 0
  const { openSettings, phone, values } = view
  return (
    <section
      data-panel="automation-fields"
      className="mt-2 flex flex-col gap-7 max-md:gap-5.5"
    >
      <div className="-mb-3 flex flex-wrap items-baseline gap-x-2.5 max-md:flex-col max-md:px-1">
        <h2 className="text-sm leading-5.5 font-semibold">Customize</h2>
        <p className="text-xs leading-4.5 text-muted-foreground">
          {folds
            ? "The part that tiller could not read is open."
            : view.edit
              ? "Change any field."
              : gaps
                ? "Fill in what is not set, and check the ones marked Default."
                : "Each field is filled in. Check the ones marked Default."}
        </p>
      </div>
      {groups.map(({ id, label, fields }) =>
        folds &&
        !unfolded.has(id) &&
        !fields.some(({ field }) => missed.includes(field)) ? (
          <button
            key={id}
            type="button"
            data-group={id}
            aria-expanded={false}
            onClick={() => onUnfold(id)}
            className="-my-3.5 flex h-11 items-center justify-between border-b text-ui font-medium outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {label}
            <ChevronDownIcon
              aria-hidden
              className="size-4 text-muted-foreground"
            />
          </button>
        ) : (
          <section key={id} data-group={id} aria-label={label}>
            <SectionLabel className="mb-0.5 max-md:mb-2 max-md:px-1">
              {label}
            </SectionLabel>
            <div className="flex flex-col max-md:overflow-hidden max-md:rounded-lg max-md:border">
              {fields.map((def) =>
                phone ? (
                  <PhoneRow
                    key={def.field}
                    def={def}
                    rows={rows}
                    onOpen={onOpen}
                  />
                ) : (
                  <WideRow key={def.field} def={def} rows={rows} />
                ),
              )}
              {/* No limit holds the time between two events. */}
              {id === "limits" && values.schedule.start === "time" && (
                <LimitRow>
                  {({ title, hint, control }) => (
                    <div className="flex min-h-13 items-center gap-4 border-t py-2 max-md:min-h-14 max-md:px-3.5">
                      <div className="flex min-w-0 grow flex-col gap-0.5">
                        <p className="text-ui leading-5 font-medium max-md:text-base/5.5 max-md:font-normal">
                          {title}
                        </p>
                        <p className="text-xs leading-4.5 text-muted-foreground">
                          {hint}
                        </p>
                      </div>
                      {control}
                    </div>
                  )}
                </LimitRow>
              )}
            </div>
          </section>
        ),
      )}
      {values.kind === "run" ? (
        <p className="-mt-4 flex items-center gap-1 text-xs text-muted-foreground max-md:px-1">
          The defaults come from your settings.
          <FormButton
            size="xs"
            variant="link"
            data-command="open-automation-settings"
            onClick={openSettings}
          >
            Change them
          </FormButton>
        </p>
      ) : (
        <p className="-mt-4 text-xs text-muted-foreground max-md:px-1">
          A reminder has no cap.
        </p>
      )}
    </section>
  )
}

function WideRow({ def, rows }: { def: FieldDef; rows: Rows }) {
  const view = useForm()
  const { field, Control, wide = false } = def
  const ref = useRow(rows, field)
  const id = React.useId()
  const hint = def.hint?.(view) ?? null
  const words = hint !== null && (
    <p className="text-xs leading-4.5 text-pretty text-muted-foreground">
      {hint}
    </p>
  )
  const title = (
    <p
      id={id}
      className="flex flex-wrap items-center gap-x-2 text-ui leading-5 font-medium"
    >
      {def.title(view)}
      <FieldMark field={field} />
    </p>
  )
  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={id}
      data-field-row={field}
      className={cn(
        "not-first:border-t",
        wide
          ? "flex flex-col items-start gap-2 py-3"
          : "flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 py-2",
      )}
    >
      {wide ? (
        <>
          {title}
          <Control />
          {field !== "schedule" && <FieldProblem field={field} />}
          {words}
        </>
      ) : (
        <>
          <div className="flex min-w-0 grow basis-48 flex-col gap-0.5">
            {title}
            {words}
            <FieldProblem field={field} />
          </div>
          <Control />
        </>
      )}
    </div>
  )
}

function PhoneRow({
  def,
  rows,
  onOpen,
}: {
  def: FieldDef
  rows: Rows
  onOpen: (field: FormField) => void
}) {
  const view = useForm()
  const { field, Control, inline = false } = def
  const ref = useRow(rows, field)
  if (field === "kind") {
    return (
      <div ref={ref} data-field-row={field} className="p-2 not-first:border-t">
        <Control />
      </div>
    )
  }
  const text = (
    <span className="flex min-w-0 shrink-0 flex-col items-start text-left max-md:max-w-3/5 max-md:shrink">
      <span className="text-base/5.5">{def.title(view)}</span>
      <FieldMark field={field} />
    </span>
  )
  const row =
    "flex min-h-14 w-full items-center justify-between gap-3 px-3.5 py-2 not-first:border-t"
  if (inline) {
    return (
      <div ref={ref} data-field-row={field} className={row}>
        {text}
        <Control />
      </div>
    )
  }
  return (
    <button
      ref={ref}
      type="button"
      aria-haspopup="dialog"
      data-field-row={field}
      onClick={() => onOpen(field)}
      className={cn(
        row,
        "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted",
      )}
    >
      {text}
      {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- 15px, the value of a row in the phone mock, between two steps of the scale */}
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-[15px] text-muted-foreground">
        <span
          className={cn(
            "truncate",
            view.problems[field] !== undefined && "text-destructive",
          )}
        >
          {def.value(view)}
        </span>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0" />
      </span>
    </button>
  )
}

/** The control of one field, on a phone. The summary behind it follows. */
function FieldSheet({
  field,
  onClose,
  rows,
}: {
  field: FormField | null
  onClose: () => void
  rows: Rows
}) {
  const view = useForm()
  // The sheet keeps its field while it slides away.
  const [last, setLast] = React.useState(field)
  if (field !== null && field !== last) setLast(field)
  const def = last === null ? undefined : fieldDef(last)
  const opener = React.useRef<HTMLElement | null>(null)
  React.useEffect(() => {
    if (last !== null) opener.current = rows.current.get(last) ?? null
  }, [last, rows])
  if (def === undefined) return null
  const { Control } = def
  const hint = def.hint?.(view) ?? null
  return (
    <PhoneSheet
      open={field !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={def.title(view)}
      slot="automation-field-sheet"
      opener={opener}
    >
      {hint !== null && (
        <p className="-mt-2 text-sm text-pretty text-muted-foreground">
          {hint}
        </p>
      )}
      <Control />
      {def.field !== "schedule" && <FieldProblem field={def.field} />}
      <Button
        size="touch"
        data-command="close-field"
        className="mt-1"
        onClick={onClose}
      >
        Done
      </Button>
    </PhoneSheet>
  )
}
