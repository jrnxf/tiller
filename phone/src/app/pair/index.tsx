import { useLocalSearchParams } from "expo-router"

import { PairLink } from "../../screens/pair-link"

/** `tiller://pair?at=<host>&code=<code>`: a link that opened the app. */
export default function OpenedLink() {
  const { at = "", code = "" } = useLocalSearchParams<{
    at?: string
    code?: string
  }>()
  return <PairLink opened={{ at, code }} />
}
