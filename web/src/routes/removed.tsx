// The page of each removed screen (lib/removed-path.ts): an old link says
// what happened, and where the work is now.
import { Link } from "@tanstack/react-router"

import { newThreadPage, newThreadTo, screens } from "@/components/nav"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useIsPhone } from "@/hooks/use-media-query"

export function RemovedScreen() {
  const phone = useIsPhone()
  return (
    <div data-screen="removed" className="flex h-full min-h-0 flex-col">
      <PageHeader title="This page was removed" />
      <div className="flex flex-col items-start gap-4 px-6 py-5">
        <p className="text-ui leading-5 text-pretty text-muted-foreground">
          The agents in code and their screens left tiller in 0.1.0-pre.39.
          <br />
          Threads and automations do this work now.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            nativeButton={false}
            render={<Link to={newThreadTo(phone)} />}
          >
            <newThreadPage.icon aria-hidden />
            {newThreadPage.label}
          </Button>
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link to={screens.automations.to} />}
          >
            <screens.automations.icon aria-hidden />
            {screens.automations.label}
          </Button>
        </div>
      </div>
    </div>
  )
}
