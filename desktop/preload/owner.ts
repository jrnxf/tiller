import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const ownerCalls: Pick<ShellApi, "isOwnerHere"> = {
  isOwnerHere: () => invoke("isOwnerHere") as Promise<boolean>,
}
