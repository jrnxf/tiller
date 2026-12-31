import { type OwnerAtMac, type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const ownerCalls: Pick<ShellApi, "readOwner"> = {
  readOwner: () => invoke("readOwner") as Promise<OwnerAtMac | null>,
}
