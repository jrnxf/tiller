// The facts of a new thread for a phone (protocol spec 5.28): what `GET
// /v1/providers` and `GET /v1/repositories` tell the Mac app, less what a
// phone does not need.
import type {
  NewThreadAnswer,
  ProviderInfo,
  Repository,
} from "@jrnxf/tiller/chat/protocol"

/** The most of an answer, in UTF-8 bytes. */
const ANSWER_MAX_BYTES = 1024 * 1024

/** The row for a paired device: only the socket gives the steps. */
export const withoutSteps = (one: Repository): Repository =>
  one.setup === undefined || one.setup === null
    ? one
    : { ...one, setup: { ...one.setup, steps: [] } }

export function newThreadAnswer(
  providers: readonly ProviderInfo[],
  repositories: readonly Repository[],
  addFolders: boolean,
): NewThreadAnswer {
  const answer: NewThreadAnswer = {
    facts: {
      // The arguments of an agent can hold a key.
      providers: providers.map(({ agent: _, ...rest }) => rest),
      // Only the Mac approves the steps (runner rule 9), so only it gets them.
      repositories: repositories.map(withoutSteps),
      addFolders,
    },
  }
  return Buffer.byteLength(JSON.stringify(answer)) > ANSWER_MAX_BYTES
    ? { facts: null }
    : answer
}
