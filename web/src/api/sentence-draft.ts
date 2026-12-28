// The state of a sentence field (automations spec 5.13), apart from React:
// the read after a pause in the typing, and what Enter does.
//
// Enter never makes an automation that the owner did not see. It creates only
// from a preview that shows, for the text that the field holds. An Enter
// during the read waits for the preview, and the next one creates.
import {
  noDraft,
  type Automation,
  type AutomationCreate,
  type AutomationDraft,
  type AutomationDraftAnswer,
} from "@jrnxf/tiller/chat/protocol"

/** The pause in the typing that starts a read. Each read is a model call. */
const PAUSE_MS = 800

/** The fewest words that a pause reads. Enter reads a shorter text too. */
const WORDS_MIN = 3

/**
 * The time that a preview shows before Enter creates. A second Enter that the
 * owner pressed before the preview came must not land on it.
 */
const SEEN_MS = 400

export type SentenceState =
  /** No text, or too few words to read. */
  | { phase: "idle" }
  /** The read runs, or the pause before it. The skeleton shows. */
  | { phase: "reading" }
  | {
      phase: "shown"
      draft: AutomationDraft
      creating: boolean
      /** Why the service refused the save, or null. */
      error: string | null
    }
  /** No draft came. The message says why, and the form has each field. */
  | { phase: "none"; message: string }

export type SentenceOptions = {
  read: (text: string, signal: AbortSignal) => Promise<AutomationDraftAnswer>
  /** The body of the save for a draft, or null when a field is missing. */
  bodyOf: (draft: AutomationDraft) => AutomationCreate | null
  /** Null: it waits on this device for the machine. */
  create: (body: AutomationCreate) => Promise<Automation | null>
  /** Opens the form, with what was read. */
  openForm: (text: string, draft: AutomationDraft | null) => void
  /**
   * The save worked. `clear`: the field still holds the saved text, so the
   * screen empties it. False when the owner typed the next sentence already.
   */
  created: (automation: Automation | null, clear: boolean) => void
  /**
   * The save did not work, and the owner typed on, so no preview shows the
   * error. The screen must say it.
   */
  failed: (message: string) => void
}

export type SentenceDraft = {
  /** The calls of the screen. The newest ones count at each use. */
  use(options: SentenceOptions): void
  get(): SentenceState
  subscribe(listener: () => void): () => void
  /** The text of the field changed. `now`: read it with no pause. */
  setText(text: string, now?: boolean): void
  /** Enter, or the primary button. */
  submit(): void
  /**
   * Says who reads: the runner and the provider. After a change, the text is
   * read again: a draft of the one before can name a folder that the new Mac
   * does not have.
   */
  readBy(reader: string): void
  /** Ends the read. For the end of the screen. */
  stop(): void
}

/** The text has enough words for a read with no Enter. */
export const isReadable = (text: string): boolean =>
  text.split(/\s+/).filter(Boolean).length >= WORDS_MIN

export function makeSentenceDraft(
  clock: { now: () => number } = { now: () => performance.now() },
): SentenceDraft {
  const listeners = new Set<() => void>()
  let given: SentenceOptions | null = null
  let state: SentenceState = { phase: "idle" }
  let text = ""
  let timer: ReturnType<typeof setTimeout> | null = null
  let reading: AbortController | null = null
  /** Enter came during the read. */
  let entered = false
  let shownAt = 0
  let reader: string | null = null
  /** The texts of the saves that run. No second save takes one of them. */
  const saving = new Set<string>()

  function options(): SentenceOptions {
    if (given === null) throw new Error("The sentence field has no calls yet.")
    return given
  }

  function set(next: SentenceState) {
    state = next
    for (const listener of listeners) listener()
  }

  function stop() {
    if (timer !== null) clearTimeout(timer)
    timer = null
    reading?.abort()
    reading = null
    entered = false
  }

  async function start() {
    if (timer !== null) clearTimeout(timer)
    timer = null
    const mine = new AbortController()
    reading = mine
    const asked = text
    if (state.phase !== "reading") set({ phase: "reading" })
    const answer = await options()
      .read(asked, mine.signal)
      .catch(() => noDraft("failed"))
    // A newer text took its place.
    if (reading !== mine) return
    reading = null
    if (answer.state === "read") {
      shownAt = clock.now()
      set({
        phase: "shown",
        draft: answer.draft,
        creating: false,
        error: null,
      })
    } else {
      set({ phase: "none", message: answer.message })
      // The form opens for an owner who asked. During the typing it would
      // take the focus away.
      if (entered) options().openForm(asked, null)
    }
    entered = false
  }

  async function create(shown: SentenceState & { phase: "shown" }) {
    const body = options().bodyOf(shown.draft)
    if (body === null) {
      options().openForm(text, shown.draft)
      return
    }
    const sent: SentenceState = { ...shown, creating: true, error: null }
    set(sent)
    const saved = text
    saving.add(saved)
    try {
      const automation = await options().create(body)
      // Also when the owner changed the text and changed it back.
      const clear = text === saved
      if (clear) {
        stop()
        text = ""
        set({ phase: "idle" })
      }
      options().created(automation, clear)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The save did not work."
      if (state === sent) set({ ...shown, creating: false, error: message })
      else options().failed(message)
    } finally {
      saving.delete(saved)
    }
  }

  return {
    use(next) {
      given = next
    },
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setText(next, now = false) {
      if (next.trim() === text) return
      text = next.trim()
      stop()
      if (!isReadable(text)) {
        if (state.phase !== "idle") set({ phase: "idle" })
        return
      }
      if (state.phase !== "reading") set({ phase: "reading" })
      if (now) void start()
      else timer = setTimeout(() => void start(), PAUSE_MS)
    },
    submit() {
      if (text === "" || saving.has(text)) return
      switch (state.phase) {
        case "idle":
          entered = true
          void start()
          return
        case "reading":
          entered = true
          if (reading === null) void start()
          return
        case "shown":
          if (state.creating || clock.now() - shownAt < SEEN_MS) return
          void create(state)
          return
        case "none":
          options().openForm(text, null)
      }
    },
    readBy(next) {
      const same = reader === next
      reader = next
      if (same || state.phase === "idle") return
      const asked = entered
      stop()
      entered = asked
      void start()
    },
    stop,
  }
}
