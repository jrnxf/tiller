import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const themeCalls: Pick<ShellApi, "setTheme"> = {
  setTheme: (theme, dark) => invoke("setTheme", theme, dark) as Promise<void>,
}
