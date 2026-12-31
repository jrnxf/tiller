// The texts of `POST /v1/repositories` at the door (runner spec 5.11). While
// "Paired devices may add folders" is off, each request gets one answer, so it
// says nothing of the folders of the machine. While it is on, a text names the
// path that the device sent, and no other path.
import { quotedName } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import type { DeviceRefusal } from "../repositories/list"

/** The longest path that the door reads, as the limit of Linux. */
const PATH_MAX = 4096

/** Strict, and with a mark only: no other act of the list passes the door. */
const deviceFolderSchema = z.strictObject({
  folder: z.string().min(1),
  trust: z.literal(true),
})

const problem = (status: number, code: string, message: string) =>
  Response.json({ code, message }, { status })

export const foldersOff = () =>
  problem(
    403,
    "folders_off",
    "Paired devices may not add folders. Turn on “Paired devices may add folders” in Settings of tiller on the Mac.",
  )

/** The text does not repeat the path: it would fill the form. */
export const pathTooLong = () =>
  problem(
    400,
    "path_too_long",
    `The path is too long. A path has ${PATH_MAX} characters at most.`,
  )

/** The folder that the body names, or the refusal of the body. */
export function readFolder(body: unknown): string | Response {
  const parsed = deviceFolderSchema.safeParse(body)
  if (!parsed.success) {
    return problem(
      400,
      "body_invalid",
      "The body must be { folder, trust: true }.",
    )
  }
  const { folder } = parsed.data
  return folder.length > PATH_MAX ? pathTooLong() : folder
}

const TEXTS: Record<
  Exclude<DeviceRefusal["refused"], "stopped">,
  { code: string; text: (path: string) => string }
> = {
  // One text for three causes: a file and a closed folder look as no folder.
  missing: {
    code: "folder_missing",
    text: (path) =>
      `tiller cannot open a folder at ${path}. It does not exist, it is a file, or tiller has no right to read it.`,
  },
  link: {
    code: "folder_link",
    text: (path) =>
      `${path} is a link, or the disk spells it another way. Type the path of the folder itself.`,
  },
  home: {
    code: "folder_too_wide",
    text: (path) =>
      `${path} is the home folder or a folder above it. Type the folder of one project.`,
  },
  temp: {
    code: "folder_too_wide",
    text: (path) =>
      `${path} is in the temp folder or holds it. Type a folder outside it.`,
  },
  private: {
    code: "folder_private",
    text: (path) =>
      `${path} can hold keys or the data of an app, so a paired device cannot add it.`,
  },
  check: {
    code: "folder_too_wide",
    text: (path) =>
      `${path} did not pass the trust check. Add it in tiller on the Mac to see why.`,
  },
}

export function folderRefusal(
  refused: keyof typeof TEXTS,
  path: string,
): Response {
  const { code, text } = TEXTS[refused]
  return problem(400, code, text(quotedName(path)))
}
