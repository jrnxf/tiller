import { CLAUDE_PROVIDER } from "@jrnxf/tiller/chat/client"
import {
  fileLimits,
  type AttachmentCapability,
} from "@jrnxf/tiller/chat/protocol"

import { fakeAcpProviders } from "./acp-agents"

import type { FakeModule } from "./http"

/** The files that a thread of the Claude driver takes. */
export const fakeFiles: AttachmentCapability = {
  kinds: ["image", "file"],
  maxBytes: fileLimits.fileBytes,
  maxImageBytes: fileLimits.imageBytes,
}

// The default row names the model that Claude Code runs, as a runner that
// read it from the Claude settings sends it.
export const fakeModels = [
  { value: "", label: "Opus 5.5" },
  ...CLAUDE_PROVIDER.models,
].map((model) => ({
  ...model,
  efforts: ["low", "medium", "high", "xhigh", "max"],
}))

export const providersModule: FakeModule = {
  name: "providers",
  handle(request, url, store) {
    if (url.pathname !== "/v1/providers" || request.method !== "GET")
      return null
    return Response.json({
      providers: [
        {
          ...CLAUDE_PROVIDER,
          attachments: fakeFiles,
          defaultModel: "",
          models: fakeModels,
        },
        ...fakeAcpProviders(store),
      ],
    })
  },
}
