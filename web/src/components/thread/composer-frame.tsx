// The frame of the thread composer: its column, its box and the height of
// its empty field. The composer and its skeleton both take them from here,
// so the skeleton keeps the shape of the composer.

import {
  PromptInput,
  PromptInputFooter,
  PromptInputTools,
} from "@/components/ai/prompt-input"
import { Skeleton } from "@/components/ui/skeleton"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

/** The column of the composer on a desktop. */
export const COMPOSER_COLUMN = "w-full px-5 pb-4.5"

/**
 * The composer column of the phone: 10px from the edges, and above the
 * home bar of the phone (round 12).
 */
export const PHONE_COMPOSER =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the safe area of the phone home bar, which no scale step holds
  "max-w-none px-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]"

/** The box of the desktop composer: a 14px corner. */
export const DESKTOP_BOX = "*:data-[slot=input-group]:rounded-xl"

/** The box of the phone composer: a 16px corner, as round 12 draws it. */
export const PHONE_BOX = "*:data-[slot=input-group]:rounded-2xl"

/** The empty field: two lines on a desktop, one on a phone (round 12). */
export function fieldHeight(phone: boolean): string {
  return phone ? "min-h-10.5" : "min-h-15.25"
}

/**
 * The composer while the thread loads: the box, the empty field and the
 * foot of the composer, with a skeleton for the placeholder and for Send.
 * The loaded composer takes its place with no move.
 */
export function ThreadComposerSkeleton() {
  const phone = useIsPhone()
  return (
    <div
      data-slot="thread-composer-skeleton"
      aria-hidden
      inert
      className={cn(COMPOSER_COLUMN, phone && PHONE_COMPOSER)}
    >
      <div className="mx-auto flex max-w-(--chat-width) flex-col gap-2">
        <PromptInput
          onSubmit={() => undefined}
          className={phone ? PHONE_BOX : DESKTOP_BOX}
        >
          {/* The padding of the field, with one 24px line. */}
          <div className={cn("w-full px-4 pt-3.5 pb-1", fieldHeight(phone))}>
            <div className="flex h-6 items-center">
              <Skeleton className="h-4 w-1/3" />
            </div>
          </div>
          <PromptInputFooter>
            <PromptInputTools className="ml-auto min-h-8">
              {/* The wrapper owns the corners, as the round Send button. */}
              <div className="size-7 overflow-hidden rounded-full">
                <Skeleton className="size-full" />
              </div>
            </PromptInputTools>
          </PromptInputFooter>
        </PromptInput>
      </div>
    </div>
  )
}
