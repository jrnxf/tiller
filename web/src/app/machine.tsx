// The machine that a part of the page is about: the one of the thread that
// shows, or the one that a new thread starts on. It is the key of its source in
// the thread list. A part with no machine of its own is about the home, the
// machine that serves the page.
import * as React from "react"

import { HOME } from "@/api/other-machines"

const MachineContext = React.createContext(HOME)

export const MachineProvider = MachineContext.Provider

/** The key of the machine of this part of the page. */
export const useMachineKey = (): string => React.useContext(MachineContext)
