/**
 * The `timeZone` of a draft: the IANA zone of this device, for a message that
 * the owner sends
 * (automations spec 5.12). "At 9" in it means 9 here, also when the runner
 * is a machine in another zone. Empty when the device names none.
 */
export function deviceZone(): { timeZone?: string } {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
  return timeZone ? { timeZone } : {}
}
