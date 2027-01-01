import { Linking } from "react-native"

import { outsideUrl } from "./outside-url"

export function openLink(link: string) {
  const url = outsideUrl(link)
  if (url !== null) void Linking.openURL(url)
}
