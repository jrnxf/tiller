import type { FeedQuery } from "./feed-view"

/** The keys of the query caches. A shorter key is the prefix of a family. */
export const keys = {
  agents: ["agents", "list"] as const,
  agent: (id: string) => ["agents", "detail", id] as const,
  workspaceTools: (id: string) => ["agents", "workspace-tools", id] as const,
  source: (id: string) => ["agents", "source", id] as const,
  sourceFile: (id: string, path: string) =>
    ["agents", "source", id, "file", path] as const,
  store: (id: string) => ["agents", "store", id] as const,
  // All run lists of one agent share this prefix, so one call refreshes them.
  agentRuns: (id: string) => ["agents", "runs", id] as const,
  recent: (id: string) => ["agents", "runs", id, "recent"] as const,
  run: (id: string) => ["runs", id] as const,
  // The replay of a run that ended. Apart from the run keys: the events of
  // an ended run do not change, so a refresh of the run skips it.
  endedRun: (id: string) => ["ended-run", id] as const,
  // The prefixes of all stored run data, for a refresh after a gap.
  allAgentRuns: ["agents", "runs"] as const,
  allStores: ["agents", "store"] as const,
  allRuns: ["runs"] as const,
  // The prefix of every thread feed. A changed run refreshes it.
  allFeeds: ["runs", "feed"] as const,
  // One thread feed for each scope (one agent, or "" for all), query and
  // time zone of the day groups.
  threads: (scope: string, query: FeedQuery, timeZone: string) =>
    ["runs", "feed", "threads", scope, query, timeZone] as const,
  // The sections of the sidebar, and the pages of one section past its
  // first rows. Under the feed prefix, so a changed run refreshes them.
  sidebar: ["runs", "feed", "sidebar"] as const,
  section: (section: string) => ["runs", "feed", "section", section] as const,
  // The skills of a repository (interactive session spec 5.4). Apart from
  // the run keys, so a refresh of a run does not read its list again: the
  // list of a run is fixed at the base commit of its chat.
  agentSkills: (id: string) => ["skills", "agent", id] as const,
  runSkills: (id: string) => ["skills", "run", id] as const,
  // The repositories that the GitHub App reaches, with their network levels.
  repositories: ["repositories"] as const,
  // The marks of the repositories that threads name (needs-you sidebar,
  // issue 06). A `marks` frame of the live stream reads it again.
  repositoryMarks: ["repository-marks"] as const,
  // The run profile of a repository (run profile spec 3.2). A `profiles`
  // frame of the live stream reads each one again.
  allProfiles: ["repository-profile"] as const,
  profile: (repository: string) =>
    ["repository-profile", repository.toLowerCase()] as const,
  // The workflow warning of one repository (M4 6.15, S12).
  repositoryWorkflows: (name: string) =>
    ["repository-workflows", name] as const,
  // The changed files of one approval. Apart from the run keys: they are
  // fixed when the approval opens, so a refresh of the run skips them.
  approvalChanges: (id: string) => ["approval-changes", id] as const,
  // One page of agent HTML through the bridge to the runner (desktop shell
  // spec 5.3). An attachment does not change, so it is read once.
  agentHtml: (path: string) => ["runner", "agent-html", path] as const,
  machine: ["machine"] as const,
  usage: ["usage"] as const,
  schedule: ["schedule"] as const,
  reminders: ["reminders"] as const,
  // The prefix of each read of `/v1/automations`. An `automations` frame of
  // the live stream reads them again.
  automations: ["automations"] as const,
  // The prefix of each read of the list. `after` names the newest receipt of
  // the open thread: a new receipt reads a list that holds its automation.
  automationLists: ["automations", "list"] as const,
  automationList: (after: string | null) =>
    ["automations", "list", after] as const,
  // Whether the app has a hub, which keeps the automations.
  automationHub: ["automations", "hub"] as const,
  automationSettings: ["automations", "settings"] as const,
  // The Macs of the hub, for their names.
  automationRunners: ["automations", "runners"] as const,
  // One automation, also a deleted one that can come back, and its history.
  automation: (id: string) => ["automations", "detail", id] as const,
  automationRuns: (id: string) => ["automations", "runs", id] as const,
  // The open handoff offers for "Waiting for you" on Home (findings 5.9).
  handoffs: ["handoffs"] as const,
  // The findings of the Known issues screen (findings spec 5.8). All lists
  // and details share the prefix, so a change refreshes them all.
  findings: ["findings"] as const,
  findingList: ["findings", "list"] as const,
  finding: (id: string) => ["findings", "detail", id] as const,
  // The lists, claims and blocker cards of the ticket loop, in one query.
  tickets: ["tickets"] as const,
  // The router's pick for one task of the start form (model pick spec 10).
  modelPick: (agentId: string, repository: string, input: string) =>
    ["model-pick", agentId, repository, input] as const,
}
