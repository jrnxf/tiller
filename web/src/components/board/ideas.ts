// The Ideas column of the board (a throwaway demo): tasks parked for later,
// kept in this browser only. A real build needs a record that the runner or
// the hub stores, so the phone sees the same list.
import * as React from "react"

export type Idea = { id: string; text: string; at: number }

const KEY = "tiller.board.ideas"

function read(): Idea[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (item): item is Idea =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Idea).id === "string" &&
        typeof (item as Idea).text === "string" &&
        typeof (item as Idea).at === "number",
    )
  } catch {
    return []
  }
}

export function useIdeas() {
  const [ideas, setIdeas] = React.useState<Idea[]>(read)
  const save = React.useCallback((next: Idea[]) => {
    setIdeas(next)
    localStorage.setItem(KEY, JSON.stringify(next))
  }, [])
  return {
    ideas,
    add: (text: string) =>
      save([{ id: crypto.randomUUID(), text, at: Date.now() }, ...ideas]),
    remove: (id: string) => save(ideas.filter((idea) => idea.id !== id)),
  }
}
