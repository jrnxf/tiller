// The name of a repository on GitHub and of a branch in it, with their
// checks. The runner puts both in a call of `gh`, and the service checks
// both at the save of an automation, so the two sides share one rule.

/** A repository on GitHub, as `owner/name`, checked by `parseRepository`. */
export type RepositoryName = { owner: string; name: string }

// Owner: a GitHub login, at most 39 letters, digits and inner hyphens.
// Name: letters, digits, `.`, `_` and `-`, with no `-` first, and not `.`
// or `..`. Neither part can start with `-`, so neither can read as a flag.
const REPOSITORY =
  /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._][A-Za-z0-9._-]{0,99})$/

/** The repository of a text `owner/name`, or null when the text is not one. */
export function parseRepository(text: string): RepositoryName | null {
  const match = REPOSITORY.exec(text)
  if (match === null) return null
  const [, owner = "", name = ""] = match
  if (name === "." || name === "..") return null
  return { owner, name }
}

export function formatRepository(repository: RepositoryName): string {
  return `${repository.owner}/${repository.name}`
}

/**
 * The key of a repository: the trimmed `owner/name` in lowercase, or null
 * when the text is not one. GitHub names do not depend on case, so each
 * place that compares or stores a name for a compare uses this form.
 */
export function repositoryKey(text: string): string | null {
  const repository = parseRepository(text.trim())
  return repository === null ? null : formatRepository(repository).toLowerCase()
}

// A branch name that git allows, less the rare forms: no `-` first, no
// space, no control character, no `..`, no `@{`, at most 255 bytes.
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/+-]{1,255}$/

/** Whether a text is a branch name that the runner looks up. */
export function isBranchName(text: string): boolean {
  return BRANCH.test(text)
}
