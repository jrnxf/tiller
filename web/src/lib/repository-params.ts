/**
 * The route params of a repository name. The name keeps each slash after
 * the first (`group/sub/app`), and the router encodes it as one segment.
 */
export function repositoryParams(repository: string): {
  owner: string
  name: string
} {
  const slash = repository.indexOf("/")
  return slash === -1
    ? { owner: repository, name: "" }
    : { owner: repository.slice(0, slash), name: repository.slice(slash + 1) }
}
