// The built-in tools of the platform (spec 6). An agent file imports them
// from here: `import { fetchPage, kv, prOpen } from "@/platform/tools"`.

import { createCheckTools, githubChecks } from "./github/checks"
import {
  createDiffTool,
  createJobLogTool,
  githubContent,
  type GitHubContentToolOptions,
} from "./github/content"
import { createPullRequestTool, pullRequest } from "./github/pulls"

export {
  createGuardedFetch,
  isBlockedAddress,
  type GuardedFetchOptions,
  type Resolver,
} from "./address-guard"
export { chatShow } from "./chat"
export { checkLimits, checkRun, createCheckRunTool } from "./check"
export { cloudflare } from "./cloudflare"
export {
  createFetchTool,
  fetchLimits,
  fetchPage,
  readBody,
  type FetchFunction,
  type FetchToolOptions,
} from "./fetch"
export { findings } from "./findings"
export { kv, kvLimits, memoryStore } from "./kv"
export { ownerAsk, ownerAskLimits } from "./owner"
export { remind } from "./remind"
export { createPrOpenTool, findClosingKeyword, prLimits, prOpen } from "./pr"
export {
  createRepoChecksTool,
  createRepoFetchRefTool,
  createRepoIssueTool,
  createRepoJobLogTool,
  createRepoPullRequestCommentsTool,
  createRepoPullRequestDiffTool,
  createRepoPullRequestsTool,
  createRepoPullRequestTool,
  createRepositoriesTool,
  githubRepositories,
  repo,
  repoReads,
  type RepoToolOptions,
} from "./github/repo"

/** The GitHub tools. They share one client, so also its tokens. */
export const github = { ...githubChecks, ...githubContent, pullRequest }

export type GitHubTools = typeof github

/** The GitHub tools with another client, as a test needs them. */
export function createGitHubTools(
  options: GitHubContentToolOptions = {},
): GitHubTools {
  return {
    ...createCheckTools(options),
    jobLog: createJobLogTool(options),
    diff: createDiffTool(options),
    pullRequest: createPullRequestTool(options),
  }
}
