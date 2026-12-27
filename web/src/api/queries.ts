// The reads of the host API that more than one screen shares: the machine and
// the marks of the repositories.
import {
  QueryClient,
  queryOptions,
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query"

import { ApiRequestError, api, toError } from "./client"
import { keys } from "./keys"

import type {
  MachineResponse,
  RepositoryMarksResponse,
} from "@platform/http/api-types"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      // A 4xx answer will not change on a second try.
      retry: (count, error) =>
        !(
          error instanceof ApiRequestError &&
          error.status >= 400 &&
          error.status < 500
        ) && count < 2,
    },
  },
})

// The query options are shared by the route loaders, which fetch before a
// screen renders, and by the hooks of the screens.
export const machineQuery = queryOptions({
  queryKey: keys.machine,
  queryFn: ({ signal }) => api.get<MachineResponse>("/api/machine", signal),
})

/** The host and its samples. The cards show now, so they load each 15 s. */
export function useSuspenseMachine() {
  return useSuspenseQuery({ ...machineQuery, refetchInterval: 15_000 })
}

/**
 * The mark of each repository that a thread names (needs-you sidebar, issue
 * 06): an upload, a file of the repository, or none. Every page reads it for
 * the sidebar, and a `marks` frame reads it again.
 */
export const repositoryMarksQuery = queryOptions({
  queryKey: keys.repositoryMarks,
  queryFn: ({ signal }) =>
    api.get<RepositoryMarksResponse>("/api/repository-marks", signal),
  select: (data) => data.marks,
  staleTime: 60_000,
})

/**
 * The repositories that the marks read names: each one with a mark, then
 * each one with an approved run profile. The same read as
 * repositoryMarksQuery, so it needs no Podman (desktop shell issue 22).
 */
export const repositoryNamesQuery = queryOptions({
  queryKey: keys.repositoryMarks,
  queryFn: ({ signal }) =>
    api.get<RepositoryMarksResponse>("/api/repository-marks", signal),
  select: (data) => ({
    marks: data.marks.map((mark) => mark.repository),
    profiled: data.profiled,
  }),
  staleTime: 60_000,
})

/** The path of the mark of a repository, `owner/name`. */
export function markPath(repository: string): string {
  const [owner = "", name = ""] = repository.split("/")
  return `/api/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/mark`
}

/**
 * The upload of a mark from Settings: the bytes of the file as the body.
 * The service checks the format and the size again.
 */
export function useUploadRepositoryMark() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({
      repository,
      file,
    }: {
      repository: string
      file: Blob
    }) => {
      let response: Response
      try {
        response = await fetch(markPath(repository), {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: file,
        })
      } catch {
        throw new ApiRequestError(
          "network",
          "The service did not answer. Check the connection.",
          0,
        )
      }
      if (!response.ok) throw await toError(response)
      return (await response.json()) as RepositoryMarksResponse
    },
    onSuccess: (data) => client.setQueryData(keys.repositoryMarks, data),
  })
}

/** Removes the upload of a mark. The file of the repository shows again. */
export function useDeleteRepositoryMark() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (repository: string) =>
      api.delete<RepositoryMarksResponse>(markPath(repository)),
    onSuccess: (data) => client.setQueryData(keys.repositoryMarks, data),
  })
}
