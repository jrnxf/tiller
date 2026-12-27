// The small parts that the fields of the automation form share.
import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import {
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotIcon,
  PencilIcon,
} from "lucide-react"
import * as React from "react"

import { useForm } from "./form-view"
import {
  isNamedBySuggestion,
  isOfSuggestion,
} from "@/api/automation-suggestions"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

import type { FormField, FormValues, Mark } from "@/api/automation-form"

/** 44px where a thumb presses it. */
const TOUCH = "max-md:h-11 pointer-coarse:h-11"

/** A button of the form. */
export function FormButton({
  className,
  size = "sm",
  ...props
}: React.ComponentProps<typeof Button>) {
  return <Button size={size} className={cn(TOUCH, className)} {...props} />
}

export function FormInput(props: React.ComponentProps<typeof Input>) {
  return <Input className={TOUCH} {...props} />
}

/** A small field that stands in a row of small controls. */
export function SmallInput({
  className,
  ...props
}: React.ComponentProps<typeof Input>) {
  return (
    <Input
      // oxlint-disable-next-line shadcn/no-restyle -- it stands beside small selects and day buttons, so it has their height
      className={cn("h-7 w-auto rounded-md text-foreground", TOUCH, className)}
      {...props}
    />
  )
}

/** The button of an option, which holds its own words. */
function OptionButton(props: React.ComponentProps<"button">) {
  return <button {...props} type="button" />
}

/** The dot of a radio. It stands in a group named `option`. */
function OptionDot() {
  return (
    <span
      aria-hidden
      className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-input group-data-checked/option:border-primary group-data-checked/option:bg-primary group-data-disabled/option:opacity-50"
    >
      <Radio.Indicator className="size-1.5 rounded-full bg-primary-foreground" />
    </span>
  )
}

/** One pick of a radio group: a dot, its words and a muted line. */
export function PlainOption({
  value,
  title,
  line,
}: {
  value: string
  title: string
  line?: string
}) {
  return (
    <Radio.Root
      value={value}
      data-option={value}
      nativeButton
      render={<OptionButton />}
      className="group/option flex w-full items-start gap-2 rounded-md py-1.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11 max-md:py-3 pointer-coarse:min-h-11 pointer-coarse:py-3"
    >
      <OptionDot />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ui leading-5">{title}</span>
        {line !== undefined && (
          <span className="text-xs leading-4.5 text-pretty text-muted-foreground">
            {line}
          </span>
        )}
      </span>
    </Radio.Root>
  )
}

const MARKS: Partial<Record<Mark, { icon: React.ReactNode; text: string }>> = {
  sentence: { icon: <CircleDotIcon />, text: "From your sentence" },
  guess: { icon: <CircleDotIcon />, text: "A guess from your sentence" },
  default: { icon: <CircleDashedIcon />, text: "Default" },
  changed: { icon: <PencilIcon />, text: "Changed" },
}

/** A suggestion gives the kind, the name and the quiet run with its prompt. */
const isFromSuggestion = (field: FormField, values: FormValues): boolean =>
  field === "prompt"
    ? isOfSuggestion(values)
    : (field === "kind" || field === "name" || field === "quiet") &&
      isNamedBySuggestion(values.name)

/** Where the value of a field comes from, as a quiet mark. */
export function FieldMark({ field }: { field: FormField }) {
  const { mark, values } = useForm()
  const kind = mark(field)
  const own = MARKS[kind]
  if (own === undefined) return null
  const { icon, text } =
    kind === "sentence" && isFromSuggestion(field, values)
      ? { ...own, text: "From the suggestion" }
      : own
  return (
    <span
      data-mark={kind}
      className={cn(
        "inline-flex items-center gap-1 text-xs font-normal text-muted-foreground [&_svg]:size-3 [&_svg]:shrink-0",
        kind === "guess" && "text-attn",
      )}
    >
      {icon}
      {text}
    </span>
  )
}

/** What is wrong with a field, under its control. */
export function FieldProblem({ field }: { field: FormField }) {
  const problem = useForm().problems[field]
  if (problem === undefined) return null
  return (
    <p
      role="alert"
      data-problem={field}
      className="flex items-start gap-1.5 text-xs leading-4.5 text-pretty text-destructive"
    >
      <CircleAlertIcon aria-hidden className="mt-0.75 size-3 shrink-0" />
      {problem.tooOften === true ? sentences(problem.text)[0] : problem.text}
    </p>
  )
}

/** The first sentence of a refusal, and the rest: the reason. */
export function sentences(text: string): [string, string] {
  const end = text.indexOf(". ")
  return end === -1 ? [text, ""] : [text.slice(0, end + 1), text.slice(end + 2)]
}

export type CardOption<Value extends string> = {
  value: Value
  title: string
  line: string
  icon?: React.ReactNode
  disabled?: boolean
}

/** One value out of a few, each with a line that says what it does. */
export function OptionCards<Value extends string>({
  label,
  value,
  options,
  onChange,
  row = false,
}: {
  label: string
  value: Value | null
  options: readonly CardOption<Value>[]
  onChange: (value: Value) => void
  /** Side by side on a wide form. */
  row?: boolean
}) {
  const pairs = row && options.length > 1
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        const picked = options.find((option) => option.value === next)
        if (picked !== undefined) onChange(picked.value)
      }}
      className={cn(
        "grid w-full overflow-hidden rounded-lg border bg-background",
        pairs && "md:grid-cols-2",
      )}
    >
      {options.map((option, index) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          data-option={option.value}
          nativeButton
          render={<OptionButton />}
          className={cn(
            "group/option flex min-h-11 min-w-0 items-start gap-2.5 px-3 py-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-checked:bg-muted/60",
            // By index: a hidden input stands beside each option.
            index > 0 && (pairs ? "max-md:border-t" : "border-t"),
            pairs && index > 1 && "md:border-t",
            pairs && index % 2 === 0 && "md:border-r",
          )}
        >
          <OptionDot />
          {option.icon !== undefined && (
            <span
              aria-hidden
              className="mt-0.5 shrink-0 text-muted-foreground group-data-disabled/option:opacity-50 [&_svg]:size-4"
            >
              {option.icon}
            </span>
          )}
          <span className="flex min-w-0 flex-col gap-px">
            <span className="truncate text-ui leading-5 font-medium group-data-disabled/option:opacity-50">
              {option.title}
            </span>
            <span className="text-xs leading-4.25 text-pretty text-muted-foreground">
              {option.line}
            </span>
          </span>
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
