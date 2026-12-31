import { CLAUDE_PROVIDER } from "@jrnxf/tiller/chat/client"
import {
  fileLimits,
  type AttachmentCapability,
  type ProviderInfo,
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

/** A Codex that the owner must sign in, for its row in Settings. */
const signedOutCodex = {
  id: "codex",
  label: "Codex",
  kind: "codex",
  ready: false,
  notReady: "signed_out",
  reason: "Run `codex login` in a terminal.",
  models: [],
  defaultModel: "",
  modes: [],
  defaultMode: "",
  status: {
    checked: true,
    checking: false,
    version: "0.167.1",
    signedIn: false,
    problem: "Not signed in.",
    command: "codex login",
  },
} satisfies ProviderInfo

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
          status: {
            checked: true,
            checking: false,
            version: "2.1.346",
            signedIn: true,
          },
        },
        // Only Settings asks for the status. The other pages of the fake
        // runner have no Codex.
        ...(url.searchParams.get("status") === "1" ? [signedOutCodex] : []),
        ...fakeAcpProviders(store),
      ],
    })
  },
}
