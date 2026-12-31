// The answers that go out from Home. They live longer than the screen, so an
// answer that is on its way keeps its place when the owner opens a thread.
import { haptic } from "../ui/haptics"
import { createAnswers } from "./answers"

export const answers = createAnswers({ onEnd: haptic })
