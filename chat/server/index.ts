// The server door of the chat package: `@jrnxf/tiller/chat/server`. The
// mapper turns SDK messages into events. The sniff and the disposition say
// how to serve a stored file, and the message builds the content of a user
// message for the SDK. The app keeps its storage, its routes and its auth.

export {
  createEventMapper,
  initialMapperState,
  isAgentTool,
  MAX_LIVE_AGENTS,
  type CostWeight,
  type EventMapper,
  type MapperState,
  type WeightedTokens,
} from "./mapper"
export { disposition } from "./disposition"
export {
  MARK_STACK,
  nameBreaksLine,
  nameHasSeparator,
  plainName,
  quotedLine,
} from "./name"
export {
  formatBytes,
  imageBlock,
  messageContent,
  messageText,
  type ImageBlock,
  type MessageAttachments,
  type TextBlock,
  type UserContent,
} from "./message"
export {
  imageTypeOf,
  MAGIC_BYTES,
  sniff,
  type ImageType,
  type Sniffed,
} from "./sniff"
