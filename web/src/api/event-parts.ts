// A GitHub event as the controls of the automation form, and back (event
// triggers spec 5.1 and 5.14). The controls hold a value for each event, also
// for the ones that do not show. The trigger takes only the fields of its
// own event: the schema refuses each other one.
import {
  eventTriggerIn,
  repositoryKey,
  type EventTrigger,
  type GitHubEventName,
} from "@jrnxf/tiller/chat/protocol"
import { ruleWords } from "@platform/automations/trigger"
import { z } from "zod"

export const EVENTS = [
  { value: "pull_request.opened", label: "A pull request opens" },
  { value: "issue.opened", label: "An issue opens" },
  { value: "label.added", label: "A label is added" },
  { value: "check.failed", label: "A check fails" },
] as const satisfies readonly { value: GitHubEventName; label: string }[]

export const eventFormSchema = z.object({
  event: z.enum(EVENTS.map(({ value }) => value)),
  /** The text of the field. Null: the repository of the place. */
  repository: z.string().nullable(),
  from: z.enum(["writers", "anyone"]),
  /** Also what the owner opens. */
  mine: z.boolean(),
  label: z.string(),
  /** What a failed check is on. */
  on: z.enum(["branch", "pullRequests"]),
  /** "" is the default branch. */
  branch: z.string(),
})
export type EventForm = z.infer<typeof eventFormSchema>

export const newEvent: EventForm = {
  event: "pull_request.opened",
  repository: null,
  from: "writers",
  mine: false,
  label: "",
  on: "branch",
  branch: "",
}

const text = (value: unknown) => (typeof value === "string" ? value : "")

/** The controls of an event. With no repository in it, the place gives one. */
export function formOfEvent({
  event,
  filter,
}: {
  event: GitHubEventName
  filter: Readonly<Record<string, unknown>>
}): EventForm {
  const { repository, from, mine, label, branch, pullRequests } = filter
  return {
    event,
    repository: typeof repository === "string" ? repository : null,
    from: from === "anyone" ? "anyone" : "writers",
    mine: mine === true,
    label: text(label),
    on: pullRequests === true ? "pullRequests" : "branch",
    branch: text(branch),
  }
}

/** Whether the event has the choice of who starts a run. */
export const asksFrom = ({ event, on }: EventForm) =>
  event === "pull_request.opened" ||
  event === "issue.opened" ||
  (event === "check.failed" && on === "pullRequests")

/** Whether the owner can open what starts a run. */
export const asksMine = ({ event }: EventForm) =>
  event === "pull_request.opened" || event === "issue.opened"

/** The filter of the event, with no repository and with no default. */
function filterOf(form: EventForm): Record<string, unknown> {
  const { event, from, mine, label, on, branch } = form
  const name = branch.trim()
  return {
    ...(asksFrom(form) && from === "anyone" && { from }),
    ...(asksMine(form) && mine && { mine }),
    ...(event === "label.added" && { label }),
    ...(event === "check.failed" &&
      (on === "pullRequests"
        ? { pullRequests: true }
        : name !== "" && { branch: name })),
  }
}

const read = (form: EventForm, home: string | null) =>
  eventTriggerIn(
    { event: form.event, filter: filterOf(form) },
    form.repository ?? home ?? "",
  )

/**
 * The trigger of the controls, or null while they do not make one. `home` is
 * the repository of an event that names none.
 */
export function triggerOfEvent(
  form: EventForm,
  home: string | null,
): EventTrigger | null {
  const parsed = read(form, home)
  return parsed.success ? parsed.data : null
}

const INPUTS = ["repository", "label", "branch"] as const
/** The input that a gap is about. */
export type EventInput = (typeof INPUTS)[number]

/** What the owner must do before the controls make a trigger, or null. */
export function eventGap(
  form: EventForm,
  home: string | null,
): { text: string; at: EventInput } | null {
  const parsed = read(form, home)
  if (parsed.success) return null
  const [issue] = parsed.error.issues
  return {
    text: issue?.message ?? "Check the event.",
    at: INPUTS.find((one) => issue?.path.includes(one)) ?? "repository",
  }
}

/** The event in words, also while a part of it is not there yet. */
export function eventWords(form: EventForm, home: string | null): string {
  const label = form.label.trim()
  return ruleWords({
    kind: "event",
    source: "github",
    event: form.event,
    filter: {
      ...filterOf(form),
      ...(form.event === "label.added" && {
        label: label === "" ? "you name" : label.toLowerCase(),
      }),
      repository:
        repositoryKey(form.repository ?? home ?? "") ?? "a repository",
    },
    // The words read a plain text of each field, so no schema checks it.
  } as EventTrigger)
}
