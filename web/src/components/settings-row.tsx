import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import * as React from "react"

import { SectionLabel } from "@/components/page"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

/**
 * One row of the settings screens: the name and a line under it on the
 * left, the control on the right. Rows sit flat in a group, with a line
 * between them, as in the owner's mocks (round 12).
 */
export function SettingRow({
  title,
  description,
  narrow = false,
  children,
  ...props
}: {
  title: React.ReactNode
  description?: React.ReactNode
  /** The text is short: a wide control stays beside it on a phone. */
  narrow?: boolean
  children: React.ReactNode
} & Omit<React.ComponentProps<"div">, "title">) {
  const id = React.useId()
  return (
    <div
      role="group"
      aria-labelledby={id}
      // A 24px choice takes taps in 44px on a touch screen.
      className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 py-2 not-first:border-t [&_[data-choice]]:pointer-coarse:after:absolute [&_[data-choice]]:pointer-coarse:after:inset-x-0 [&_[data-choice]]:pointer-coarse:after:-inset-y-2.75"
      {...props}
    >
      {/* The text keeps 12rem, so on a narrow screen the control wraps under it. */}
      <div
        className={cn(
          "flex min-w-0 grow flex-col gap-0.5",
          narrow ? "basis-32" : "basis-48",
        )}
      >
        <p id={id} className="text-ui leading-5 font-medium">
          {title}
        </p>
        {description && (
          <p className="text-xs leading-4.5 text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {children}
    </div>
  )
}

/** A group of rows under its label. */
export function SettingsGroup({
  label,
  children,
  ...props
}: {
  label: string
  children: React.ReactNode
} & React.ComponentProps<"section">) {
  return (
    <section {...props}>
      <SectionLabel className="mb-0.5">{label}</SectionLabel>
      <div className="flex flex-col">{children}</div>
    </section>
  )
}

/** A value with no choice yet, in place of a control. */
export function PlainValue({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex h-7 items-center text-ui text-muted-foreground">
      {children}
    </span>
  )
}

/**
 * One value of a pick. `title` is the tooltip of its item. An item with an
 * `icon` shows the icon in place of the label, and the label names it.
 */
export type Choice<T extends string> = {
  value: T
  label: string
  title?: string
  icon?: React.ReactNode
}

/** A pick of one value, as a segmented control. */
export function ChoiceControl<T extends string>({
  label,
  value,
  choices,
  onChange,
  disabled,
  wide = false,
  touch = false,
}: {
  label: string
  value: T
  choices: readonly Choice<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  /** The control fills its row, each item in an equal part. */
  wide?: boolean
  /** 44px high, for a thumb. */
  touch?: boolean
}) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        const picked = choices.find((choice) => choice.value === next)
        if (picked) onChange(picked.value)
      }}
      render={<SegmentedControl size="sm" className={cn(wide && "w-full")} />}
    >
      {choices.map((choice) => (
        <Radio.Root
          key={choice.value}
          value={choice.value}
          data-choice={choice.value}
          {...(choice.title === undefined ? {} : { title: choice.title })}
          {...(choice.icon === undefined ? {} : { "aria-label": choice.label })}
          // The item is a native <button>. With nativeButton, Base UI drops
          // its key handling for a non-native button, adds type="button",
          // and puts the id on the button.
          nativeButton
          // 24px items in a 2px frame: 28px, as the buttons and selects of
          // the rows.
          render={
            <SegmentedControlItem
              className={cn(
                "h-6 sm:h-6",
                wide && "h-8 flex-1 sm:h-8",
                // The frame takes a press too: 44px.
                touch &&
                  "h-10 after:absolute after:inset-x-0 after:-inset-y-0.75 sm:h-10",
              )}
            />
          }
        >
          {choice.icon ?? choice.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}

/**
 * The place of a segmented control while its value loads. `className` gives
 * the width of the control.
 */
export function ChoiceSkeleton({ className }: { className: string }) {
  return <Skeleton aria-hidden className={cn("h-7", className)} />
}

/** The place of a switch while its value loads. */
export function SwitchSkeleton() {
  return <Skeleton aria-hidden className="h-[18.4px] w-8" />
}

/**
 * The place of a whole row while its value loads: the title, the line under
 * it and a button, in the size of a row with a description.
 */
export function SettingRowSkeleton() {
  return (
    <div className="flex min-h-13 items-center gap-4 py-2 not-first:border-t">
      <div className="flex grow flex-col gap-0.5">
        <div className="flex h-5 items-center">
          <Skeleton className="h-3.5 w-32" />
        </div>
        <div className="flex h-4.5 items-center">
          <Skeleton className="h-3 w-56" />
        </div>
      </div>
      <Skeleton className="h-7 w-24" />
    </div>
  )
}
