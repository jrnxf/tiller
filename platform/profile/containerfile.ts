// The checks of the image file of a profile, `.tiller/Containerfile`
// (docs/specs/run-profile/spec.md 3.1). The service checks the text before a
// build:
//
// - Its first two instructions are `ARG TILLER_BASE` and `FROM ${TILLER_BASE}`,
//   so the build always starts from the base image that the service passes.
// - It has one stage, and no COPY and no ADD: the build gets an empty folder
//   as its context, so the two profile files are all that the approval covers.
// - It does not set `LABEL tiller.*`, USER, ENTRYPOINT or CMD, so the labels
//   and the setup of the base reach the run untouched.
// - A RUN step has no flag, so the build never mounts another image, a cache,
//   a host path or a secret, and never changes its network.
//
// The checks run on the instructions as the builder joins them: a line that
// ends with a backslash goes on in the next line with no space between, so
// `CO\` and `PY` make COPY. The parse is stricter than the one of the
// builder in two ways. It refuses a parser directive (`# escape=` can change
// the line continuation, `# syntax=` names another frontend). And it reads
// each line of a heredoc as an instruction too, so a refused word there is
// refused. A false refusal costs one edit of the file. A missed instruction
// would change the image of every run.

const BASE_ARG = "TILLER_BASE"

// The instructions that the file may not hold anywhere.
const refused: Record<string, string> = {
  COPY: "COPY is not allowed: the build has an empty context. Download a file in a RUN step with a checksum",
  ADD: "ADD is not allowed: the build has an empty context. Download a file in a RUN step with a checksum",
  USER: "USER is not allowed: the run sets the user of the base image",
  ENTRYPOINT: "ENTRYPOINT is not allowed: the run sets the command",
  CMD: "CMD is not allowed: the run sets the command",
  ONBUILD: "ONBUILD is not allowed",
}

type Instruction = { line: number; keyword: string; args: string }

/** The reasons why the service refuses to build the image file, or none. */
export function containerfileProblems(text: string): string[] {
  const reasons: string[] = []
  const lines = text.split(/\r?\n/)

  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (
      /^#\s*[a-z]+\s*=/i.test(line) &&
      isBeforeFirstInstruction(lines, index)
    ) {
      reasons.push(
        `line ${index + 1}: a parser directive is not allowed (${line})`,
      )
    }
  }

  const instructions = parse(lines)
  for (const { line, keyword, args } of instructions) {
    const reason = refused[keyword]
    if (reason !== undefined) reasons.push(`line ${line}: ${reason}`)
    if (keyword === "RUN" && args.startsWith("--")) {
      reasons.push(
        `line ${line}: a RUN flag is not allowed (${args.split(" ")[0]}): the build gets no mount, secret or network setting`,
      )
    }
    if (keyword === "LABEL") {
      reasons.push(
        ...labelProblems(args).map((problem) => `line ${line}: ${problem}`),
      )
    }
  }

  const [first, second] = instructions
  if (first?.keyword !== "ARG" || first.args !== BASE_ARG) {
    reasons.push(
      `The first instruction must be "ARG ${BASE_ARG}", with no default value`,
    )
  }
  if (
    second?.keyword !== "FROM" ||
    (second.args !== `\${${BASE_ARG}}` && second.args !== `$${BASE_ARG}`)
  ) {
    reasons.push(`The second instruction must be "FROM \${${BASE_ARG}}"`)
  }
  for (const from of instructions
    .slice(2)
    .filter((i) => i.keyword === "FROM")) {
    reasons.push(
      `line ${from.line}: a second FROM is not allowed: the image file has one stage`,
    )
  }
  return reasons
}

function isBeforeFirstInstruction(lines: string[], index: number): boolean {
  return lines
    .slice(0, index)
    .every((line) => line.trim() === "" || line.trim().startsWith("#"))
}

// The keys of a LABEL instruction: `LABEL key=value ...`, or the old form
// `LABEL key value`. A key may be in quotes. The labels tiller.* belong to
// the base image. A key with a $ comes from an ARG or an ENV, and a key with
// a backslash can hide its text, so the check cannot read either one.
function labelProblems(args: string): string[] {
  const words = splitWords(args)
  if (words === null) return ["a LABEL with an open quote is not allowed"]
  const first = words[0] ?? ""
  const keys = (
    unquotedIndex(first, "=") < first.length
      ? words.map((word) => word.slice(0, unquotedIndex(word, "=")))
      : [first]
  ).map((key) => key.replace(/["']/g, ""))
  const problems: string[] = []
  for (const key of keys) {
    if (/[$\\]/.test(key)) {
      problems.push(
        `a LABEL key with $ or \\ is not allowed (${key}): write the key as plain text`,
      )
    } else if (/^tiller\./i.test(key)) {
      problems.push(
        `a label tiller.* is not allowed (${key}): the labels of the base image must reach the run`,
      )
    }
  }
  return problems
}

// The words of a text, split on spaces outside quotes, with the quotes kept.
// Null when a quote stays open.
function splitWords(text: string): string[] | null {
  const words: string[] = []
  let word = ""
  let quote: string | null = null
  for (const char of text) {
    if (quote !== null) {
      if (char === quote) quote = null
      word += char
    } else if (char === '"' || char === "'") {
      quote = char
      word += char
    } else if (/\s/.test(char)) {
      if (word !== "") words.push(word)
      word = ""
    } else {
      word += char
    }
  }
  if (quote !== null) return null
  if (word !== "") words.push(word)
  return words
}

// The index of the first `char` outside quotes in a word, or its length.
function unquotedIndex(word: string, char: string): number {
  let quote: string | null = null
  for (let index = 0; index < word.length; index++) {
    const c = word[index]
    if (quote !== null) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === char) {
      return index
    }
  }
  return word.length
}

// The instructions of the file, joined as the builder joins them. The first
// line of an instruction loses its leading spaces. A line that ends with a
// backslash, maybe with spaces after it, goes on in the next line: the
// backslash goes, and the next line follows with its leading spaces kept and
// no space added. A comment or an empty line inside it is left out.
function parse(lines: string[]): Instruction[] {
  const instructions: Instruction[] = []
  let current: { line: number; text: string } | null = null
  for (const [index, raw] of lines.entries()) {
    const trimmed = raw.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const line: string = current === null ? raw.trimStart() : raw
    const continued = /\\[ \t]*$/.exec(line)
    const part: string =
      continued === null ? line : line.slice(0, continued.index)
    current =
      current === null
        ? { line: index + 1, text: part }
        : { line: current.line, text: `${current.text}${part}` }
    if (continued !== null) continue
    instructions.push(instruction(current.line, current.text))
    current = null
  }
  if (current !== null)
    instructions.push(instruction(current.line, current.text))
  return instructions
}

function instruction(line: number, raw: string): Instruction {
  const text = raw.trim()
  const space = text.search(/\s/)
  return {
    line,
    keyword: (space === -1 ? text : text.slice(0, space)).toUpperCase(),
    args: space === -1 ? "" : text.slice(space).trim().replace(/\s+/g, " "),
  }
}
