/** The version of `package.json`, set by `scripts/build-runner.ts`. */
declare const RUNNER_VERSION: string | undefined

/** The version of the app, or null for a runner from source. */
export const runnerVersion: string | null =
  typeof RUNNER_VERSION === "string" ? RUNNER_VERSION : null
