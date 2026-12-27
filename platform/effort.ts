/** The effort levels of `Options.effort` in the Agent SDK. */
export const efforts = ["low", "medium", "high", "xhigh", "max"] as const

export type Effort = (typeof efforts)[number]
