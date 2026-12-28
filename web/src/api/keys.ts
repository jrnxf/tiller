/** The keys of the query caches. A shorter key is the prefix of a family. */
export const keys = {
  // The icon of a repository, from the machine of its thread. A name has no
  // case.
  repositoryIcon: (machine: string, repository: string) =>
    ["repository-icon", machine, repository.toLowerCase()] as const,
  // One page of agent HTML through the bridge to the runner (desktop shell
  // spec 5.3). An attachment does not change, so it is read once.
  agentHtml: (path: string) => ["runner", "agent-html", path] as const,
  // The prefix of each read of `/v1/automations`. An `automations` frame of
  // the list stream of a machine reads them again.
  automations: ["automations"] as const,
  // The prefix of each read of a list. `machine` is the key of its source, and
  // `after` names the newest receipt of the open thread: a new receipt reads a
  // list that holds its automation.
  automationLists: ["automations", "list"] as const,
  automationListsOf: (machine: string) =>
    ["automations", "list", machine] as const,
  automationList: (machine: string, after: string | null) =>
    ["automations", "list", machine, after] as const,
  automationSettings: (machine: string) =>
    ["automations", "settings", machine] as const,
  // One automation, also a deleted one that can come back, and its history.
  automation: (id: string) => ["automations", "detail", id] as const,
  automationRuns: (id: string) => ["automations", "runs", id] as const,
}
