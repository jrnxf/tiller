// The choices of a new thread, from what its machine says and what the owner
// picked last. The rules are the ones of the web app
// (web/src/routes/protocol-new-thread.tsx). A phone sets no trust and approves
// no script, so it says what the machine needs first.
import {
  branchPickOf,
  CHECKOUT,
  chipPlace,
  DEFAULT_SETTINGS,
  draftOf,
  heldMessageOf,
  largeDraft,
  lastModel,
  needsTrust,
  newThreadModelPick,
  newThreadModePick,
  newThreadProviderPick,
  NEW_WORKTREE,
  NO_FOLDER,
  noFolderOff,
  placeOf,
  primeThreadLog,
  repositoryItems,
  sendStep,
  setupOf,
  SourceError,
  trustedFolders,
  type BranchPick,
  type RepositoryItem,
  type SendPlace,
  type ThreadCreate,
} from "@jrnxf/tiller/chat/client"
import { atHome, providersAt } from "@shared/thread/new-thread-places"
import { useRouter } from "expo-router"
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { useSlowNow } from "../home/clock"
import { homeMachine, type HomeMachine } from "../home/rows"
import { machines, threads } from "../machines"
import { readsOf } from "../machines/client"
import { useMachines } from "../machines/use-machines"
import { draftKey, drafts } from "../thread/drafts"
import { outgoing } from "../thread/send"
import { primedLogs } from "../thread/view"
import { haptic } from "../ui/haptics"
import { giveBranch, readBranch, useBranch, useFacts } from "./facts"
import { newThread } from "./index"
import { notStarted, pickedItem, WORDS } from "./store"

import type { ThreadListSnapshot } from "@jrnxf/tiller/chat/client"

import type { OpenMachine } from "../machines/store"

/** The thread opens with its first lines, unless they take longer than this. */
const PRIME_MS = 1500

/** The machine of the newest thread, else the first one. */
function firstMachine(
  list: readonly HomeMachine[],
  of: (key: string) => ThreadListSnapshot | undefined,
): HomeMachine | null {
  const newest = (key: string) =>
    Math.max(
      0,
      ...(of(key)?.all ?? []).map(({ summary }) => summary.lastAt ?? 0),
    )
  return list.reduce<HomeMachine | null>(
    (best, one) =>
      best === null || newest(one.key) > newest(best.key) ? one : best,
    null,
  )
}

function useChosenMachine() {
  const facts = useMachines()
  const lists = useSyncExternalStore(threads.subscribe, threads.snapshot)
  const now = useSlowNow(5000)
  const { machine: picked } = useSyncExternalStore(
    newThread.subscribe,
    newThread.state,
  )
  const all = useMemo(
    () =>
      facts.map((fact) =>
        homeMachine(
          fact,
          lists.find(({ key }) => key === fact.key)?.source,
          threads.of(fact.key)?.heardAt(fact.key) ?? null,
          now,
        ),
      ),
    [facts, lists, now],
  )
  // An empty list that did not load yet says nothing.
  const threadsOf = (key: string) => {
    const list = lists.find((one) => one.key === key)
    return list?.source?.loaded === true ? list.threads : undefined
  }
  const machine =
    all.find(({ key }) => key === picked) ?? firstMachine(all, threadsOf)
  const open = useSyncExternalStore(
    machines.subscribe,
    () => machines.open().find(({ key }) => key === machine?.key) ?? null,
  )
  return {
    all,
    machine,
    open,
    listed: machine === null ? undefined : threadsOf(machine.key)?.all,
  }
}

type Line = { text: string; isError?: boolean }

export function useNewThread() {
  const router = useRouter()
  const { all, machine, open, listed } = useChosenMachine()
  const isOff = machine === null || open === null || machine.isOff
  const key = machine?.key ?? ""
  const name = machine?.name ?? ""
  const state = useSyncExternalStore(newThread.subscribe, newThread.state)
  const picks = newThread.picksOf(key)
  const kept = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.read(WORDS).text,
  )
  // The thread started, and its screen gets ready.
  const [opening, setOpening] = useState<string | null>(null)
  // Send waits for the branch.
  const [isReading, setReading] = useState(false)
  const isBusy = state.isSending || isReading || opening !== null
  const text = opening ?? kept

  // --- The project ------------------------------------------------------------

  const said = useFacts(open, !isOff)
  const rows = said.value?.repositories
  const items = useMemo(() => {
    const seen = atHome((listed ?? []).map(({ summary }) => summary))
    const every = repositoryItems(seen, rows)
    const trusted = trustedFolders(
      rows,
      repositoryItems(seen).map(({ folder }) => folder),
    )
    return {
      trusted,
      offered: every.filter(({ folder }) => !needsTrust(folder, trusted)),
    }
  }, [listed, rows])
  const isKnown = said.value !== undefined && listed !== undefined
  const own = pickedItem(picks)
  const item: RepositoryItem | null =
    own ??
    items.offered.find(
      ({ repository }) =>
        repository !== undefined && repository === picks.repository,
    ) ??
    items.offered[0] ??
    (isKnown ? NO_FOLDER : null)
  // A thread that comes in the list must not move the choice under the finger.
  // "No project" here means that there is none yet, so the first one can come.
  const hold = useEffectEvent((at: string) => {
    if (item === null || item.none === true || own !== null) return
    newThread.pick(at, {
      folder: item.folder,
      repository: item.repository,
    })
  })
  useEffect(() => {
    if (isKnown) hold(key)
  }, [isKnown, key])
  useEffect(() => {
    if (state.machine === null && machine !== null && isKnown) {
      newThread.pickMachine(machine.key)
    }
  }, [state.machine, machine, isKnown])

  // --- The branch -------------------------------------------------------------

  const folder = item === null || item.none === true ? null : item.folder
  const saidBranch = useBranch(open, folder, !isOff)
  const branch = folder === null ? null : saidBranch.value
  const wants: BranchPick | null =
    state.branch?.pick ?? (picks.worktree === true ? NEW_WORKTREE : null)
  const pick = folder === null ? CHECKOUT : branchPickOf(branch, wants)

  // --- The agent ----------------------------------------------------------------

  const listedProviders = said.value?.providers
  const providers = providersAt(
    listedProviders ?? [],
    item,
    rows,
    pick.worktree ? branch?.defaults : undefined,
  )
  const provider =
    providers.find(({ id }) => id === picks.provider) ??
    providers.find(({ ready }) => ready) ??
    providers[0]
  const savedMode = provider && picks.modes[provider.id]
  const mode =
    savedMode !== undefined &&
    provider?.modes.some(({ value }) => value === savedMode) === true
      ? savedMode
      : null
  const model = provider
    ? lastModel({ ...DEFAULT_SETTINGS, lastModels: picks.models }, provider)
    : null
  const modelPick = provider
    ? newThreadModelPick(
        provider,
        model,
        model === null ? undefined : picks.efforts[provider.id],
      )
    : null

  // --- What stands in the way ---------------------------------------------------

  const isLong =
    text.length > 0 &&
    largeDraft(draftOf({ text, attachments: [], notes: [] }), false) !== null
  const setup = folder === null ? null : setupOf(rows, folder)
  const step = item && sendStep(item, items.trusted, setup, pick)
  /** With one of these lines, Send is off. */
  const stops = (): string | null => {
    if (machine === null) return "No machine is paired with this phone."
    if (isOff) {
      return machine.offWords.endsWith("does not answer.")
        ? `${machine.offWords} Your text stays here until it does.`
        : `${machine.offWords} Your text is kept.`
    }
    if (said.value === null) return `Update tiller on ${name} first.`
    if (said.value === undefined) {
      return said.isFailed
        ? `${name} did not give its projects. The app asks again.`
        : null
    }
    if (provider === undefined) return `${name} has no agent.`
    if (!provider.ready) return provider.reason ?? "This agent is not ready."
    if (step === "trust") return `Trust this folder on ${name} first.`
    if (item?.none === true) {
      const off = noFolderOff(provider)
      if (off !== null) return `${off}. Pick a project.`
    }
    return isLong
      ? "The message is too long. A message has room for 64 KiB."
      : null
  }
  const stop = stops()
  const line: Line | null =
    state.error !== null
      ? { text: state.error, isError: true }
      : stop !== null
        ? { text: stop }
        : step === "setup"
          ? {
              text: `The setup script does not run. Approve it on ${name} first.`,
            }
          : isKnown && items.offered.length === 0
            ? { text: `${name} has no trusted folder yet.` }
            : null
  const canSend =
    stop === null &&
    said.value !== undefined &&
    item !== null &&
    text.trim() !== "" &&
    !isBusy

  // --- Send ---------------------------------------------------------------------

  const isHere = useRef(true)
  // Two presses can come before the next draw.
  const isGoing = useRef(false)
  const sentHere = useRef(false)
  useEffect(() => {
    isHere.current = true
    return () => {
      isHere.current = false
      // The owner read it. A Send that still runs gives its own.
      newThread.fail(null)
    }
  }, [])

  async function finish(to: OpenMachine, command: ThreadCreate) {
    const { thread } = command
    haptic("done")
    const message = heldMessageOf(command)
    if (message !== null) {
      outgoing.change(draftKey(to.key, thread), () => [
        { command: message, state: "accepted", reason: null, place: "turn" },
      ])
    }
    if (!isHere.current) return
    const log = await primeThreadLog(readsOf(to).thread(thread), PRIME_MS)
    if (!isHere.current) return
    if (log !== null) primedLogs.give(to.key, thread, log)
    router.replace({
      pathname: "/thread/[machine]/[id]",
      params: { machine: to.runner, id: thread },
    })
  }

  /** The place that the row shows. It reads the branch when no one said it. */
  async function placeNow(
    to: OpenMachine,
    words: string,
  ): Promise<SendPlace | null> {
    if (folder === null) return { branch: null, pick }
    const isPicked = state.branch?.isPicked === true || picks.worktree === true
    if (branch !== undefined) return chipPlace(branch, pick, isPicked)
    // The way to start when git gives no branch. The machine asks for none.
    if (state.branch?.isPicked === true && !pick.worktree) {
      return chipPlace(null, pick, true)
    }
    const before = newThread.state()
    setReading(true)
    try {
      const now = await readBranch(to, folder)
      // The sheet closed: nothing goes, and the draft stays.
      if (!isHere.current) return null
      if (newThread.state() === before && drafts.read(WORDS).text === words) {
        return chipPlace(now, branchPickOf(now, wants), isPicked)
      }
      newThread.fail("The message changed before it went. Send it again.")
    } catch (error) {
      if (!isHere.current) return null
      const wayOut =
        error instanceof SourceError
          ? " Pick “This checkout” to start there, or send it again."
          : ""
      newThread.fail(notStarted(`${name} did not give the branch.${wayOut}`))
    } finally {
      setReading(false)
    }
    haptic("failed")
    return null
  }

  async function send() {
    if (isGoing.current) return
    isGoing.current = true
    try {
      await start()
    } finally {
      isGoing.current = false
    }
  }

  async function start() {
    if (!canSend || open === null || provider === undefined) return
    haptic("snap")
    const words = drafts.read(WORDS).text
    const place = await placeNow(open, words)
    if (place === null) return
    // The settings of a worktree can name another default model.
    const there =
      providersAt(
        listedProviders ?? [],
        item,
        rows,
        place.pick.worktree ? place.branch?.defaults : undefined,
      ).find(({ id }) => id === provider.id) ?? provider
    const effort = newThreadModelPick(
      there,
      model,
      model === null ? undefined : picks.efforts[provider.id],
    ).effort?.value
    sentHere.current = true
    setOpening(words)
    const answer = await newThread.send(open, name, {
      runner: open.runner,
      place: placeOf(item),
      pick: place.pick,
      expects: place.expects,
      provider: there,
      model: model ?? there.defaultModel,
      ...(effort ? { effort } : {}),
      mode,
      text: words,
    })
    if (answer?.is === "started") return finish(open, answer.command)
    setOpening(null)
    if (answer === null) return
    haptic("failed")
    if (folder !== null && answer.failure.branch !== undefined) {
      giveBranch(open, folder, answer.failure.branch)
    }
  }

  // The thread of a lost answer comes in the list of its machine.
  const lands = useEffectEvent((seen: typeof listed) => {
    if (open === null || state.kept === null) return
    const command = newThread.landed(
      open.key,
      (id) => seen?.some(({ summary }) => summary.id === id) === true,
    )
    if (command === null || !sentHere.current) return
    setOpening(command.message.text)
    void finish(open, command)
  })
  // It can also come while the next Send of it runs. Then this waits.
  useEffect(() => {
    if (!isBusy) lands(listed)
  }, [listed, isBusy])

  return {
    machines: all,
    machine,
    item,
    items: items.offered,
    /** The rows and the picks are on their way. */
    isCold: said.value === undefined && !said.isFailed && !isOff,
    branch,
    /** The machine answers, but it gives no branch. */
    isBranchFailed: branch === undefined && saidBranch.isFailed,
    pick,
    provider: provider ?? null,
    reads: open === null ? null : readsOf(open),
    agentPick: provider ? newThreadProviderPick(providers, provider) : null,
    providers,
    modePick:
      provider && provider.modes.length > 0
        ? newThreadModePick(provider, mode)
        : null,
    modelPick,
    text,
    setText(next: string) {
      if (isBusy) return
      drafts.write(WORDS, { text: next })
      newThread.fail(null)
    },
    line,
    canSend,
    isBusy,
    send: () => void send(),
    pickMachine(next: string) {
      const there = newThread.picksOf(next)
      if (there.folder === undefined && item?.repository !== undefined) {
        newThread.pick(next, { repository: item.repository })
      }
      newThread.pickMachine(next)
    },
    pickItem: (next: RepositoryItem) =>
      newThread.pick(key, { folder: next.folder, repository: next.repository }),
    pickBranch(next: BranchPick) {
      newThread.pickBranch(next)
      if (!next.worktree) newThread.pick(key, { worktree: false })
    },
    pickAgent: (id: string) => newThread.pick(key, { provider: id }),
    pickMode(value: string) {
      if (provider === undefined) return
      newThread.pick(key, { modes: { ...picks.modes, [provider.id]: value } })
    },
    pickModel(option: string, value: string) {
      if (provider === undefined || modelPick === null) return
      const next = option === "effort" ? modelPick.value : value
      const effort =
        option === "effort"
          ? value
          : (newThreadModelPick(provider, next, modelPick.effort?.value).effort
              ?.value ?? "")
      newThread.pick(key, {
        models: { ...picks.models, [provider.id]: next },
        efforts: { ...picks.efforts, [provider.id]: effort },
      })
    },
  }
}

export type NewThreadView = ReturnType<typeof useNewThread>

/** The sheet and its Project page show one new thread. */
export const NewThreadContext = createContext<NewThreadView | null>(null)

export function useNewThreadView(): NewThreadView {
  const view = use(NewThreadContext)
  if (view === null) throw new Error("No new thread is open.")
  return view
}
