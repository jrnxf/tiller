// The model picks of one new thread page. They follow the settings of the app,
// so a pick in Settings shows on the page under it. They stop at a pick of the
// page and at a send, because the composer must show what goes.
import { withLastModel, type AppSettings, type SettingsPort } from "./settings"

/** The model that a draft keeps. Null: it was left with no model. */
type DraftPick = {
  provider: string | null
  model: string | null
  effort: string | null
}

type OwnPick = { model: string; effort: string | undefined }

export type PagePicks = {
  /** The settings, with the picks of this page as the last picks. */
  read(): AppSettings
  subscribe(listener: () => void): () => void
  /** A pick on the page. It is the last pick of the owner too. */
  pick(provider: string, model: string, effort: string | undefined): void
  /** A send starts: a pick in another place changes nothing. */
  hold(): void
  /** The send ended, and no command of it can go again. */
  release(): void
}

export function pagePicks(
  settings: SettingsPort,
  draft: DraftPick | null,
): PagePicks {
  const { provider = null, model = null, effort = null } = draft ?? {}
  // A draft that opens does not change the last picks of the owner.
  let own: Readonly<Record<string, OwnPick>> =
    provider === null || model === null
      ? {}
      : { [provider]: { model, effort: effort ?? undefined } }
  let held: AppSettings | null = null
  // A React store must give the same object for the same picks.
  let last: { from: AppSettings; own: typeof own; picks: AppSettings } | null =
    null
  const listeners = new Set<() => void>()

  return {
    read() {
      const from = held ?? settings.read()
      if (last?.from !== from || last.own !== own) {
        let picks = from
        for (const [id, one] of Object.entries(own))
          picks = withLastModel(picks, id, one.model, one.effort)
        last = { from, own, picks }
      }
      return last.picks
    },
    subscribe(listener) {
      const stop = settings.subscribe(listener)
      listeners.add(listener)
      return () => {
        stop()
        listeners.delete(listener)
      }
    },
    pick(id, next, level) {
      own = { ...own, [id]: { model: next, effort: level } }
      // The write tells the listeners.
      settings.write(withLastModel(settings.read(), id, next, level))
    },
    hold() {
      held ??= settings.read()
    },
    release() {
      if (held === null) return
      held = null
      for (const listener of listeners) listener()
    },
  }
}
