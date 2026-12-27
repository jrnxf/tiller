// The automation form while its data is on the way, in the shape of the form.
import { COLUMN } from "./automation-form"
import { UnderstoodSkeleton } from "./understood-card"
import { PageHeader } from "@/components/page"
import { Skeleton } from "@/components/ui/skeleton"
import { useIsPhone } from "@/hooks/use-media-query"

export function FormSkeleton({ edit }: { edit: boolean }) {
  const phone = useIsPhone()
  const title = edit ? "Edit automation" : "New automation"
  return (
    <div
      aria-busy
      data-screen={edit ? "edit-automation" : "new-automation"}
      className="flex h-full min-h-0 flex-col"
    >
      {phone ? (
        <header className="flex h-13 shrink-0 items-center justify-between px-4">
          <Skeleton className="h-4 w-12" />
          <h1 className="text-sm/4.75 font-semibold">{title}</h1>
          <div className="overflow-hidden rounded-full">
            <Skeleton className="h-9 w-16" />
          </div>
        </header>
      ) : (
        <PageHeader title={title}>
          <Skeleton className="h-7 w-16" />
          <Skeleton className="h-7 w-16" />
        </PageHeader>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className={COLUMN}>
          <div className="flex flex-col gap-2">
            <div className="flex h-5 items-center">
              <Skeleton className="h-3.5 w-40" />
            </div>
            <div className="flex h-24.5 flex-col justify-between rounded-xl border bg-card px-4 py-3.5 shadow-sm">
              <Skeleton className="mt-1 h-4 w-2/3" />
              <Skeleton className="h-3 w-52" />
            </div>
          </div>
          {edit && (
            <>
              <UnderstoodSkeleton />
              <div className="mt-2 flex flex-col gap-7">
                <Skeleton className="h-4 w-48" />
                {[2, 2, 3].map((rows, group) => (
                  <div key={group} className="flex flex-col">
                    <Skeleton className="mb-1.5 h-3 w-24" />
                    {Array.from({ length: rows }, (_, row) => (
                      <div
                        key={row}
                        className="flex h-13 items-center justify-between not-first:border-t"
                      >
                        <Skeleton className="h-3.5 w-28" />
                        <Skeleton className="h-7 w-40" />
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
