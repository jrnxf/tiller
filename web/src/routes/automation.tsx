// The detail view of one automation (automations spec 5.15), with the stable
// id `automation`. A plain placeholder until issue 14 fills it.
import { PageHeader } from "@/components/page"

export function AutomationScreen({ id }: { id: string }) {
  return (
    <div
      data-screen="automation"
      data-automation={id}
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Automation" />
    </div>
  )
}
