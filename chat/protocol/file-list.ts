// The file list of a thread for the @ list (thread protocol spec 5.25):
// `GET /v1/threads/:thread/files?q=`. The runner lists the files of the
// folder of the thread's place that git does not ignore, and gives the best
// matches of `q`. `GET /v1/folder-files?folder=&q=` gives the same answer for
// a folder before a thread runs in it (section 5.27). A pick puts the path in the message as text, so no
// message of the protocol changes.
import { z } from "zod"

/** The most rows of one answer. */
export const FILE_ROWS_MAX = 50
/** The most paths that the runner lists in one folder. Past it, `truncated`. */
export const FILE_LIST_MAX = 25_000
/** The most characters of `q`, counted as code points. */
export const FILE_QUERY_MAX = 200
/** The most characters of a path of a row. */
export const FILE_PATH_MAX = 4096

/**
 * The query of a file list: at most 200 characters, with no control
 * character. An empty `q` gives the first rows of the list.
 */
export const fileQuerySchema = z
  .string()
  .refine((q) => [...q].length <= FILE_QUERY_MAX, {
    message: `q must have at most ${FILE_QUERY_MAX} characters.`,
  })
  .refine((q) => !/\p{Cc}/u.test(q), {
    message: "q must have no control character.",
  })

/**
 * One row: a path from the folder of the place, with `/` between the parts,
 * and whether it is a file or a folder. A link that the runner keeps has
 * the kind of its target.
 */
export const fileRowSchema = z.looseObject({
  path: z.string().min(1).max(FILE_PATH_MAX),
  kind: z.enum(["file", "folder"]),
})
export type FileRow = z.infer<typeof fileRowSchema>

/**
 * The answer of the file list: at most 50 rows, best first. `truncated` is
 * true when the folder holds more than 25,000 paths, or when git did not
 * end in time: the rows then come from a part of the folder.
 */
export const fileAnswerSchema = z.looseObject({
  files: z.array(fileRowSchema).max(FILE_ROWS_MAX),
  truncated: z.boolean(),
})
export type FileAnswer = z.infer<typeof fileAnswerSchema>
