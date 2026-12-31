// oxlint-disable-next-line tiller/phone-wall -- a test looks for deleted words in the files of its own phone
export { readdirSync, readFileSync } from "node:fs"
// oxlint-disable-next-line tiller/phone-wall -- as above
export { join } from "node:path"
// oxlint-disable-next-line tiller/chat-wall, tiller/phone-wall -- the test device of the saved copy is no code of an app, so no door has it
export { testPhone } from "../../../chat/client/saved/devices.fixtures"
// oxlint-disable-next-line tiller/chat-wall, tiller/phone-wall -- the test rows of the thread list are no code of an app, so no door has them
export { summary } from "../../../chat/client/threads/summaries.fixtures"
