import { z } from "zod"

import { claudeModeNames, codexModeNames } from "../protocol/modes"
import { providerInfoSchema, type ProviderInfo } from "../protocol/providers"

import type { Repository, ThreadPlace } from "../protocol"

const listSchema = z.looseObject({ providers: z.array(providerInfoSchema) })

/** A runner predating this path serves Claude with the previous app defaults. */
export async function readProviders(
  get: (path: string) => Promise<Response>,
  path = "/v1/providers",
): Promise<ProviderInfo[]> {
  const response = await get(path)
  if (response.status === 404) return [CLAUDE_PROVIDER]
  if (!response.ok) throw new Error(`The source answered ${response.status}.`)
  return listSchema.parse(await response.json()).providers
}

// Two providers that share the id of a mode give it the same name.
const MODE_NAMES: Readonly<Record<string, string>> = {
  ...codexModeNames,
  ...claudeModeNames,
}

/**
 * The name of a mode (spec 5.6). A mode that no table knows, as one of an ACP
 * agent, shows the name that its agent gave, else its id.
 */
export function modeName(mode: string, given = mode): string {
  return MODE_NAMES[mode] ?? given
}

/** The four explicit models of the older runner, with Opus selected first. */
export const CLAUDE_PROVIDER: ProviderInfo = {
  id: "claude",
  label: "Claude",
  kind: "claude",
  ready: true,
  models: [
    { value: "claude-opus-5-5", label: "Opus 5.5", efforts: [] },
    { value: "claude-fable-5-2", label: "Fable 5.2", efforts: [] },
    { value: "claude-sonnet-5-5", label: "Sonnet 5.5", efforts: [] },
    { value: "claude-haiku-5-5", label: "Haiku 5.5", efforts: [] },
  ],
  defaultModel: "claude-opus-5-5",
  modes: Object.entries(claudeModeNames).map(([value, label]) => ({
    value,
    label,
  })),
  defaultMode: "auto",
}

// claude-opus-5-5 and claude-haiku-4-5-20251001. A dated id shows as its
// family, as the price table reads it.
const MODEL_ID = /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)(?:-\d{8})?$/

/** The name of a model id for a menu: "Opus 5.5". Any other name stays. */
export function modelLabel(id: string): string {
  const match = MODEL_ID.exec(id)
  if (match === null) return id
  const [, family = "", version = ""] = match
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.replace("-", ".")}`
}

/**
 * The name of a model: the label of a provider list, and else the name that
 * `modelLabel` makes of its id. The empty id is the default model of the
 * driver: the runner sends `""` for a thread that names no model.
 */
export function modelLabelOf(id: string): string {
  if (id === "") return "Default"
  return (
    CLAUDE_PROVIDER.models.find((m) => m.value === id)?.label ?? modelLabel(id)
  )
}

/**
 * The provider as it is in a folder. The settings of the folder can name
 * another default model than `GET /v1/providers`, which knows no folder. So
 * the default row takes the model that the runner names for the folder, and
 * is only "Default" when the runner names none.
 */
export function providerIn(
  provider: ProviderInfo,
  place: ThreadPlace | null,
  rows: readonly Pick<Repository, "folder" | "defaults">[] | null | undefined,
): ProviderInfo {
  const folder = place?.worktree?.main ?? place?.folder
  // Only the settings of Claude Code differ by folder.
  if (provider.kind !== "claude" || !folder) return provider
  return withDefaultRow(
    provider,
    rows?.find((row) => row.folder === folder)?.defaults?.[provider.id],
  )
}

/** The provider with a known default model, or a plain "Default" row. */
function withDefaultRow(
  provider: ProviderInfo,
  known: { model: string; effort?: string | undefined } | undefined,
): ProviderInfo {
  const named = provider.models.find(({ value }) => value === known?.model)
  return {
    ...provider,
    models: provider.models.map(({ defaultEffort, ...row }) =>
      row.value === ""
        ? {
            ...row,
            label: named?.label ?? modelLabelOf(""),
            ...(known?.effort === undefined
              ? {}
              : { defaultEffort: known.effort }),
          }
        : { ...row, ...(defaultEffort === undefined ? {} : { defaultEffort }) },
    ),
  }
}

/** What a new thread runs when the owner picked no model. */
const defaultRunOf = (provider: ProviderInfo) => {
  const row = provider.models.find(({ value }) => value === "")
  return JSON.stringify([row?.label, row?.defaultEffort])
}

/**
 * The provider for a page that shows no folder, as Settings does. When one of
 * the folders runs another default model or effort, no name is right for all
 * of them, so the default row is only "Default". Null: the folders are not
 * known, and the same holds.
 */
export function providerAnywhere(
  provider: ProviderInfo,
  rows: readonly Pick<Repository, "folder" | "defaults">[] | null,
): ProviderInfo {
  if (provider.kind !== "claude") return provider
  const run = defaultRunOf(provider)
  const same = rows?.every(
    ({ folder }) =>
      defaultRunOf(providerIn(provider, { folder }, rows)) === run,
  )
  return same === true ? provider : withDefaultRow(provider, undefined)
}

type ModelRow = { value: string; label: string }

/**
 * The row that names the same model as the default row (""), or undefined. A
 * runner that knows the default gives its row the name of that model.
 */
function twinOf<T extends ModelRow>(rows: readonly T[]): T | undefined {
  const first = rows.find((row) => row.value === "")
  return first && rows.find((r) => r.value !== "" && r.label === first.label)
}

/**
 * The rows of a model menu, with one row for the default model. The row that
 * follows the default stays. Only when the owner fixed that model by its id
 * does the row of the id stay, so the menu never says that such a thread
 * follows the default.
 */
export function modelRows<T extends ModelRow>(
  rows: readonly T[],
  shown: string,
): readonly T[] {
  const twin = twinOf(rows)
  const out = shown === twin?.value ? "" : twin?.value
  return rows
    .filter((row) => row.value !== out)
    .map((row) => ({ ...row, label: modelNameIn(rows, row.value) }))
}

/**
 * The name of a model in the list of its agent. A runner gives a model that
 * is not in its list the id as its label, as after `/model claude-opus-5-6`:
 * that is no name, so the name comes from the id.
 */
export function modelNameIn(rows: readonly ModelRow[], id: string): string {
  const label = rows.find(({ value }) => value === id)?.label
  return label && label !== id ? label : modelLabelOf(id)
}

/** The id of the model that `value` runs: "" is the default of the agent. */
export function modelIdOf(rows: readonly ModelRow[], value: string): string {
  return value === "" ? (twinOf(rows)?.value ?? "") : value
}

/**
 * The name of a provider by its id, for a summary that holds only the id:
 * "Claude". A provider that the app does not know shows its id with a
 * capital first letter.
 */
export function providerLabelOf(id: string): string {
  if (id === CLAUDE_PROVIDER.id) return CLAUDE_PROVIDER.label
  return `${id.charAt(0).toUpperCase()}${id.slice(1)}`
}
