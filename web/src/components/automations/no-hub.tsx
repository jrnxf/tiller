/** An Automations screen in an app with no hub (automations spec 5.18). */
export function AutomationsNoHub() {
  return (
    <p
      data-panel="automations-no-hub"
      className="px-6 py-5 text-ui leading-5 text-pretty text-muted-foreground max-md:px-4"
    >
      Automations need a hub. The hub keeps the clock while this Mac sleeps.
    </p>
  )
}
