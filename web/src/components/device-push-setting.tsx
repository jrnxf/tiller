// Settings → Notifications → Push (no server spec 5.6). A page from the door of
// a runner sets the push of its own device. The Mac app gets no push: it says
// where the phones turn theirs on.
import { shortAge } from "@jrnxf/tiller/chat/client"
import * as React from "react"

import {
  useDevicePush,
  useMachinePushes,
  usePatchPush,
  useSwitchPush,
} from "@/api/device-push"
import { useOtherMachines } from "@/api/other-machines"
import {
  PlainValue,
  SettingRow,
  SwitchSkeleton,
} from "@/components/settings-row"
import { useSettings } from "@/components/settings/use-settings"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { useNow } from "@/hooks/use-now"

const PUSH = "Push notifications"
const THREAD_END = "Push when a thread ends"

function failed(title: string) {
  return () => toast.add({ title, description: "Try again.", timeout: 8_000 })
}

const isDenied = () =>
  "Notification" in window && Notification.permission === "denied"

/** Each machine whose pushes cannot reach this device. */
function OtherKeyRows() {
  const pushes = useMachinePushes()
  return useOtherMachines()
    .filter(({ key }) => pushes.get(key) === "other_key")
    .map(({ key, name }) => (
      <SettingRow
        key={key}
        data-slot="push-other-key"
        data-machine={key}
        title={`No notifications from ${name}`}
        description="It has a push key of its own. In the tiller app on the Mac, open Machines and reconnect it. That shares the key."
      >
        {null}
      </SettingRow>
    ))
}

/** The push of this device, from the runner that serves the page. */
export function DevicePushSetting() {
  // A push that comes while the page is open moves the last row.
  const { data, isError } = useDevicePush({ refetchInterval: 15_000 })
  const change = useSwitchPush()
  const patch = usePatchPush()
  const now = useNow()
  // Read again after each answer to the question of the browser.
  const [denied, setDenied] = React.useState(isDenied)

  const lost = isError && data === undefined
  // Why the switch cannot act, if it cannot.
  const blocked =
    data?.browser === "unsupported"
      ? "This browser cannot take them. On an iPhone, add the app to the Home Screen first."
      : denied
        ? "Blocked. Allow them in the settings of the browser."
        : data?.browser === "unavailable"
          ? "They could not start. Reload the page to try again."
          : null
  const held = data?.subscription ?? null
  const on = change.isPending ? change.variables !== null : held !== null
  const threadEnds = patch.isPending
    ? patch.variables.threadEnds
    : held?.threadEnds === true
  const last = data?.lastPushAt ?? null

  return (
    <>
      <SettingRow
        data-slot="device-push"
        data-setting="push"
        title={PUSH}
        description={
          lost ? (
            <span role="alert" className="text-destructive">
              The setting did not load. Reload the page to try again.
            </span>
          ) : (
            (blocked ?? "An alert on this device when a thread needs you.")
          )
        }
      >
        {data === undefined && !lost ? (
          <SwitchSkeleton />
        ) : (
          <Switch
            aria-label={PUSH}
            checked={blocked === null && on}
            disabled={lost || blocked !== null || change.isPending}
            onCheckedChange={(next) => {
              if (data === undefined) return
              change.mutate(next ? data.publicKey : null, {
                onSettled: () => setDenied(isDenied()),
                onError: failed(
                  next
                    ? "Notifications did not turn on"
                    : "Notifications did not turn off",
                ),
              })
            }}
          />
        )}
      </SettingRow>
      <SettingRow
        data-setting="push-thread-end"
        title={THREAD_END}
        description="Says “Done” when an agent finishes. Not for child threads, quiet runs or a thread that you are reading."
      >
        {data === undefined && !lost ? (
          <SwitchSkeleton />
        ) : (
          <Switch
            aria-label={THREAD_END}
            checked={blocked === null && on && threadEnds}
            disabled={blocked !== null || held === null || change.isPending}
            onCheckedChange={(next) =>
              patch.mutate(
                { threadEnds: next },
                { onError: failed("The setting did not change") },
              )
            }
          />
        )}
      </SettingRow>
      <SettingRow
        data-slot="last-push"
        title="Last push received"
        description="When this device last showed one."
      >
        {data === undefined && !lost ? (
          <Skeleton className="h-4 w-14" />
        ) : (
          <PlainValue>
            {last === null
              ? "None yet"
              : `${shortAge(Math.max(0, now - last))} ago`}
          </PlainValue>
        )}
      </SettingRow>
      <OtherKeyRows />
    </>
  )
}

/** The way from the Mac app to the paired devices, which hold their own switch. */
export function PhonePushSetting() {
  const settings = useSettings()
  return (
    <SettingRow
      data-slot="phone-push"
      title="Push on your phone"
      description="Turn it on in the settings of tiller on the phone. The list of paired devices shows the last push of each one."
    >
      <Button
        variant="outline"
        size="sm"
        onClick={() => settings.open("phone")}
      >
        Show devices
      </Button>
    </SettingRow>
  )
}
