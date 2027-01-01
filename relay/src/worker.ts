import { APPLE_HOSTS } from "../../shared/notify/apple-request"
import { makeRelay } from "./relay"

export { Machine } from "./machine"

export default makeRelay(APPLE_HOSTS)
