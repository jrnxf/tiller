// The model of a thread in a list, by its name. The summary holds only the
// id, and `""` for a thread that follows the default of its agent. The lists
// of the runner of the page then say which model that is in its folder.
import {
  modelLabelOf,
  modelNameIn,
  providerIn,
  type ListThread,
} from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"

import {
  hasProtocolSource,
  protocolProvidersQuery,
  protocolRepositoriesQuery,
} from "@/api/protocol-source"

/** Each row asks, so a list that was read a short time ago is new enough. */
const FRESH_MS = 60_000

/** "Opus 5.5". "Default" for a default that this page does not know. */
export function useThreadModel({ place, summary }: ListThread): string {
  // The lists tell of the runner of the page, not of another machine.
  const enabled = place === "mac" && hasProtocolSource()
  const providers = useQuery({
    ...protocolProvidersQuery,
    enabled,
    staleTime: FRESH_MS,
  })
  const rows = useQuery({
    ...protocolRepositoriesQuery,
    enabled,
    staleTime: FRESH_MS,
  })
  const provider = enabled
    ? providers.data?.find(({ id }) => id === summary.provider)
    : undefined
  if (provider === undefined) return modelLabelOf(summary.model)
  const { models } = providerIn(provider, summary.place, rows.data)
  return modelNameIn(models, summary.model)
}
