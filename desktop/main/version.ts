// version() of the preload.

import { type Feature } from "./feature"

// The build (desktop/build.ts) sets it from the package.json of the repository.
declare const TILLER_VERSION: string

export const versionFeature: Feature = {
  name: "version",
  handlers: { version: () => TILLER_VERSION },
}
