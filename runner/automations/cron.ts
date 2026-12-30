// A cron rule in a sentence (automations spec 5.13): the owner typed the
// rule, so the cron check reads it and no model does. The rest of the text is
// split by plain rules: no model reads it either.
import { isTimeZone } from "@jrnxf/tiller/chat/protocol"

const FIELDS = 5

/** One field of a cron rule, with digits only. A rule with names ("MON") goes to the model. */
const CRON_FIELD = /^[\d*][\d*,/-]*$/

/** Marks around the rule, such as backticks. A mark after it can end a sentence. */
const OPENING = /^["'`(]+/
const CLOSING = /["'`),.:;]+$/

type Word = { word: string; from: number; to: number }

/** "2 * 3 * 4" is a sum, not a rule. */
const isSum = (fields: readonly Word[]) =>
  fields.every(({ word }, index) =>
    index % 2 === 0 ? /^\d+$/.test(word) : word === "*",
  )

/**
 * The fields of the rule in a run of words that look like fields, or null.
 * In a longer text, the rule must hold a `*`. A number after a full rule is
 * text ("0 9 * * * 2 reviewers"). Another field after it makes a rule that is
 * too long, and the cron check says so.
 */
function ruleOf(
  fields: readonly Word[],
  alone: boolean,
): readonly Word[] | null {
  if (fields.length < FIELDS) return null
  if (alone) return fields
  const extra = fields.slice(FIELDS)
  const rule = extra.every(({ word }) => /^\d+$/.test(word))
    ? fields.slice(0, FIELDS)
    : fields
  const starred = rule.some(({ word }) => word.includes("*"))
  return starred && !isSum(rule) ? rule : null
}

/** A time zone in a text. `zone` is null when plain rules cannot read it, such as "PST". */
export type NamedZone = { said: string; zone: string | null }

/** The names of places that are zones: "new york" for America/New_York. */
let cities: Map<string, string> | null = null
function zoneOfCity(name: string): string | null {
  cities ??= new Map(
    Intl.supportedValuesOf("timeZone").map((zone) => [
      (zone.split("/").at(-1) ?? zone).replaceAll("_", " ").toLowerCase(),
      zone,
    ]),
  )
  return cities.get(name.toLowerCase()) ?? null
}

/** Zones that are not one city. "ET" in small letters is a word, so it needs capitals. */
const SHORT_ZONE =
  /^(?:(?:UTC|GMT)\s*[+-]\s*\d+(?::\d+)?|[ECMP][SD]T|CES?T|EES?T|WES?T|BST|IST|JST|KST|HKT|SGT|MSK|NZ[SD]T|A[CEW][SD]T)\b(?![-'])/i
const CAPITAL_ZONE = /^[ECMP]T\b/
/** "San Francisco time" has the shape of a zone, and no zone has that name. */
const NAMED_TIME =
  /^(?!(?:Every|Each|This|One|Any|Some|First|Last|Next)\b)\p{Lu}[\p{L}'-]*(?: \p{Lu}[\p{L}'-]*){0,2} time(?=[),.:;]|\s*$)/u
const REGION_TIME =
  /^(?:eastern|central|mountain|pacific)(?: standard| daylight)? time\b/i

/** The zone that a text starts with. After "in", a city needs no "time". */
function zoneAt(text: string, afterIn: boolean): NamedZone | null {
  const name = /^[A-Z][A-Za-z]+(?:\/[A-Za-z_+-]+)+/.exec(text)?.[0]
  if (name !== undefined && isTimeZone(name)) return { said: name, zone: name }
  const utc = /^(?:UTC|GMT)\b(?!\s*[+-]\s*\d)/i.exec(text)?.[0]
  if (utc !== undefined) return { said: utc, zone: "UTC" }
  const other = [SHORT_ZONE, CAPITAL_ZONE, REGION_TIME]
    .map((shape) => shape.exec(text)?.[0])
    .find((said) => said !== undefined)
  if (other !== undefined) return { said: other, zone: null }
  for (const count of [3, 2, 1]) {
    const words = new RegExp(
      `^([\\p{L}']+(?: [\\p{L}']+){${count - 1}})( time\\b)?`,
      "iu",
    ).exec(text)
    const [said, city = "", time] = words ?? []
    if (said === undefined) continue
    if (time === undefined && !(afterIn && /^\p{Lu}/u.test(city))) continue
    const zone = zoneOfCity(city)
    if (zone !== null) return { said, zone }
  }
  return null
}

/** The first zone anywhere in a text. It can be a part of the task. */
export function zoneIn(text: string): NamedZone | null {
  for (const { index } of text.matchAll(/(?<![\p{L}\d/_-])\p{L}/gu)) {
    const zone = zoneAt(text.slice(index), false)
    if (zone !== null) return zone
  }
  return null
}

export type CronText = {
  cron: string
  /**
   * The zone right after the rule. `sure` is false when it can also start the
   * task: "0 9 * * * UTC dates are wrong".
   */
  zone: (NamedZone & { sure: boolean }) | null
  /** The text around the rule and its zone, or "" with no word in it. */
  rest: string
}

/** The zone right after a rule, and how much text it takes. */
function zoneAfter(
  text: string,
): { zone: NonNullable<CronText["zone"]>; length: number } | null {
  const lead = /^[\s,(–-]*(?:(?:in|at)\s+)?/i.exec(text)?.[0] ?? ""
  const linked = /\(|\b(?:in|at)\s+$/i.test(lead)
  const start = text.slice(lead.length)
  const named = NAMED_TIME.exec(start)?.[0]
  const zone =
    zoneAt(start, /\bin\s+$/i.test(lead)) ??
    (named === undefined ? null : { said: named, zone: null })
  if (zone === null) return null
  const length = lead.length + zone.said.length
  const [marks = ""] = /^[),.:;]*/.exec(text.slice(length)) ?? []
  const ends = marks !== "" || text.slice(length).trim() === ""
  // A bare city can belong to the task: "in Paris find a hotel".
  const bare = !/(?:^(?:UTC|GMT)$|\/| time$)/i.test(zone.said)
  return {
    zone: { ...zone, sure: ends || (linked && !bare) },
    length: length + marks.length,
  }
}

/** The cron rule of a text and the rest of the text, or null with no rule. */
export function cronIn(text: string): CronText | null {
  const words = [...text.matchAll(/\S+/g)].map((match): Word => ({
    word: match[0].replace(OPENING, "").replace(CLOSING, ""),
    from: match.index,
    to: match.index + match[0].length,
  }))
  for (let start = 0; start < words.length; start++) {
    let end = start
    while (end < words.length && CRON_FIELD.test(words[end]?.word ?? "")) end++
    const fields = words.slice(start, end)
    const rule = ruleOf(fields, fields.length === words.length)
    const [first] = rule ?? []
    const last = rule?.at(-1)
    if (first === undefined || last === undefined || rule === null) {
      start = end
      continue
    }
    // After "0 9 * * *." or "0 9 * * *:" the task starts, not a zone.
    const closed = /[.:;]["'`)]*$/.test(text.slice(0, last.to))
    const zone = closed ? null : zoneAfter(text.slice(last.to))
    const to = last.to + (zone?.length ?? 0)
    const before = text
      .slice(0, first.from)
      // The word that led to the rule: "Run the tests at 0 9 * * *".
      .replace(/(?:^|\s)(?:at|on|with|every|cron)\s*:?\s*$/i, "")
      .replace(/[\s,:;–-]+$/, "")
    const after = text.slice(to).replace(/^[\s,:;–-]+/, "")
    // The rule ended a sentence, so the next one starts on its own.
    const ends = before !== "" && /\.["'`)]*$/.test(text.slice(0, to))
    const rest = [ends ? `${before}.` : before, after]
      .filter((part) => part !== "")
      .join(" ")
    return {
      cron: rule.map(({ word }) => word).join(" "),
      zone: zone?.zone ?? null,
      rest: /[\p{L}\d]/u.test(rest) ? rest : "",
    }
  }
  return null
}
