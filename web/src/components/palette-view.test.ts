import { describe, expect, test } from "bun:test"

import {
  holdPlace,
  paletteGroups,
  type PaletteAction,
  type PaletteLogSearch,
} from "./palette-view"

import type { ListThread } from "@jrnxf/tiller/chat/client"

const DAY = 86_400_000

function thread(
  id: string,
  title: string,
  branch: string,
  more: Partial<ListThread["summary"]> = {},
): ListThread {
  return {
    source: "runner",
    place: "mac",
    summary: {
      id,
      runner: "runner-mac",
      title,
      state: "idle",
      needsYou: false,
      place: { repository: "acme/web", branch },
      provider: "claude",
      model: "claude-opus-5-5",
      firstAt: 0,
      lastAt: 0,
      seq: 1,
      archived: false,
      ...more,
    },
  }
}

function groups(
  query: string,
  threads: ListThread[] = [],
  actions: PaletteAction[] = [
    "full-list",
    "needs-you",
    "settings",
    "machines",
    "usage",
    "repositories",
  ],
  logSearch?: PaletteLogSearch,
) {
  return paletteGroups({
    query,
    threads,
    needsCount: 0,
    actions: new Set(actions),
    now: 2 * DAY,
    ...(logSearch === undefined ? {} : { logSearch }),
  })
}

describe("palette", () => {
  // The bug: a screen or a section of the settings loses its item, so the
  // palette has no way in, or an item of a removed screen comes back.
  test("the palette lists each screen and no removed one", () => {
    const go = groups("")[0]
    expect(go?.value).toBe("Go to")
    const routes = go?.items.map((item) =>
      item.kind === "go"
        ? "to" in item.goTo
          ? item.goTo.to
          : item.goTo.action
        : item.kind,
    )
    expect(routes).toEqual([
      "full-list",
      "needs-you",
      "/automations",
      "/board",
      "/",
      "machines",
      "usage",
      "repositories",
      "settings",
    ])
  })

  // Bug: "terminal" found nothing. And a word that finds the Archived view must
  // not put a command that archives the open thread under Enter.
  test("the palette does not find the terminal, or Enter on archive takes the open thread away", () => {
    const go = (query: string) =>
      groups(query, [], ["terminal", "archived", "archive-thread"])[0]
        ?.items.filter((item) => item.kind === "go")
        .map((item) => item.goTo.id)
    expect(go("terminal")).toEqual(["terminal"])
    expect(go("archive")).toEqual(["archived", "archive-thread"])
  })

  // The bug: the owner looks for a thread and presses Enter, and tiller pauses
  // each automation, or reads the title as a sentence with a model turn.
  test("the words of a thread act on an automation", () => {
    const first = (query: string, title: string) =>
      paletteGroups({
        query,
        threads: [thread("a", title, "main")],
        needsCount: 0,
        actions: new Set(),
        now: 2 * DAY,
        hasAutomations: true,
        automations: [],
      })[0]?.items[0]?.kind
    expect(first("pause", "Fix the pause button")).toBe("thread")
    expect(first("every day at 9", "Send mail every day at 9")).toBe("thread")
    expect(first("every day at 9", "Fix the login")).toBe("sentence")
  })

  // The bug: a word of a title finds its thread under the threads whose
  // branch or model holds the word, so the owner must scroll to it.
  test("a word of a title shows that thread first", () => {
    const byBranch = thread("a", "Fix the login form", "fix/timer")
    const byTitle = thread("b", "Split the race timer", "main")
    const found = groups("timer", [byBranch, byTitle]).find(
      (group) => group.value === "Threads",
    )
    expect(
      found?.items.map((item) =>
        item.kind === "thread" ? item.thread.summary.id : item.kind,
      ),
    ).toEqual(["b", "a"])
  })

  // The bug: the palette read the list, which drops ended threads, so an
  // ended thread had no way in (spec 5.9 state table). And an archived thread
  // was not found by its own title.
  test("an ended thread shows with its age, and an archived one only for a query", () => {
    const ended = thread("e", "Old fix", "main", {
      state: "ended",
      stateSince: 0,
    })
    const archived = thread("a", "Gone fix", "main", { archived: true })
    const rows = (query: string) =>
      groups(query, [ended], [], {
        state: "done",
        words: query,
        search: { hits: [], more: false, archived: [archived], silent: [] },
      })
        .find((group) => group.value === "Threads")
        ?.items.map((item) => [item.label, item.hint])
    expect(rows("fix")).toEqual([
      ["Old fix", "Ended 2d"],
      ["Gone fix", "acme/web"],
    ])
    expect(rows("")).toEqual([["Old fix", "Ended 2d"]])
  })

  test("the text hits come last, once for each thread, from a little before the match", () => {
    const byTitle = thread("t", "Rebase the agent branch", "main")
    const byText = thread("x", "Fix the login form", "fix/login")
    const hit = (id: string, seq: number, snippet: string) => ({
      source: "runner",
      thread: id,
      seq,
      snippet,
    })
    const found = groups("agent", [byTitle, byText], [], {
      state: "done",
      words: "agent",
      search: {
        hits: [
          hit("t", 4, "Rebase the agent branch"),
          hit(
            "x",
            9,
            "We spoke of many things first, and then of the agent that sends mail.",
          ),
          hit("old", 3, "Ask an Agent."),
          // A thread that the list does not hold: no title to show.
          hit("gone", 2, "an agent of a thread that the list lacks"),
        ],
        more: true,
        archived: [thread("old", "Gone fix", "main", { archived: true })],
        silent: [],
      },
    })
    expect(found.map((group) => group.value)).toEqual(["Threads", "Messages"])
    const messages = found.find((group) => group.value === "Messages")
    expect(
      messages?.items.map((item) =>
        item.kind === "hit"
          ? [
              item.thread.summary.id,
              item.seq,
              item.line.map(({ text, marked }) =>
                marked ? `[${text}]` : text,
              ),
            ]
          : [],
      ),
    ).toEqual([
      ["x", 9, ["…first, and then of the ", "[agent]", " that sends mail."]],
      ["old", 3, ["Ask an ", "[Agent]", "."]],
    ])
    expect(messages?.refine).toBe(true)
  })

  test("while the search of new words runs, Enter cannot open a hit of the last words that the new ones do not find", () => {
    const flaky = thread("f", "Fix the flaky upload", "fix/upload")
    const login = thread("l", "Fix the login form", "fix/login")
    const other = thread("t", "Ship the export", "export")
    const last: PaletteLogSearch = {
      state: "done",
      words: "test",
      search: {
        hits: [
          { source: "runner", thread: "f", seq: 3, snippet: "The test fails." },
          { source: "runner", thread: "l", seq: 5, snippet: "A TESZ test." },
          { source: "runner", thread: "t", seq: 7, snippet: "Run the test." },
        ],
        more: true,
        archived: [],
        silent: [],
      },
    }
    function messages(query: string) {
      const found = groups(query, [flaky, login, other], [], last)
      const group = found.find((one) => one.value === "Messages")
      return {
        // The first item of the list is the one that Enter opens.
        first: found[0]?.items[0]?.value,
        hits: group?.items.map((item) => item.value),
        pending: group?.pending,
        refine: group?.refine,
      }
    }
    // The snippet holds "tesz", in another case.
    expect(messages("tesz")).toEqual({
      first: "hit:runner:l",
      hits: ["hit:runner:l"],
      pending: false,
      refine: false,
    })
    // No hit holds "tez": skeleton rows, not a hit and not "No match.".
    expect(messages("tez")).toEqual({
      first: undefined,
      hits: [],
      pending: true,
      refine: false,
    })
  })

  // The bug: a slow machine answers while the owner reaches for Enter, and
  // another thread stands under the mark.
  test("a late answer does not move the marked row", () => {
    const hit = (id: string) => ({
      source: "runner",
      thread: id,
      seq: 1,
      snippet: "The timer stops.",
    })
    const threads = [thread("a", "One", "main"), thread("b", "Two", "main")]
    const late = thread("c", "The old timer", "main", { archived: true })
    const answer = (ids: string[], archived: ListThread[]) =>
      groups("timer", threads, [], {
        state: "done",
        words: "timer",
        search: { hits: ids.map(hit), more: false, archived, silent: [] },
      })
    const first = answer(["a", "b"], [])
    const rows = (marked: string | undefined) =>
      holdPlace(first, answer(["b", "a"], [late]), marked).map((group) => [
        group.value,
        group.items.map((item) => item.value),
      ])
    expect(rows("hit:runner:a")).toEqual([
      ["Messages", ["hit:runner:a", "hit:runner:b"]],
      ["Threads", ["thread:runner:c"]],
    ])
    expect(rows(undefined)).toEqual([
      ["Threads", ["thread:runner:c"]],
      ["Messages", ["hit:runner:b", "hit:runner:a"]],
    ])
  })
})
