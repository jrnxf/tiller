// The few colors that only the composer has.
import { DynamicColorIOS } from "react-native"

const pair = (light: string, dark: string) => DynamicColorIOS({ light, dark })

export const composerLine = pair("#0a0a0a1a", "#ffffff1a")
export const queueGround = pair("#f9f9f9", "#1f1f1f")
export const sendOff = pair("#a3a3a3", "#5c5c5c")
