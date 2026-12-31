// A Mermaid diagram of an agent. The words are not trusted, so the page that
// draws them can do nothing else: it has no network (its policy), no store, no
// credential, no way to another page, and no `onMessage`, so there is no bridge
// to the app. The page gives no height back, so the box has one.
import { Asset } from "expo-asset"
import { File } from "expo-file-system"
import { memo, Suspense, use, useMemo, useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import { WebView } from "react-native-webview"

import { color, usePlainColors } from "../ui/theme"
import { CodeBox, CodeLines, CopyButton } from "./code-block"
import mermaid from "./generated/mermaid.txt"

const HEIGHT = 300
/** A page that ends more often than this is too much for the phone. */
const MOST_ENDS = 3

let script: Promise<string | null> | null = null

/** The script of Mermaid, from the app file. Read once, at the first diagram. */
const readScript = () =>
  (script ??= Asset.fromModule(mermaid)
    .downloadAsync()
    .then(({ localUri }) => (localUri ? new File(localUri).text() : null))
    .catch(() => null))

/** Text for a script of the page: no part of it can end the script. */
const quoted = (value: unknown) =>
  JSON.stringify(value).replaceAll("<", "\\u003c")

function pageOf(
  library: string,
  code: string,
  colors: Record<"fg" | "mutedFg" | "subtle" | "card" | "fill", string>,
): string {
  const config = {
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    theme: "base",
    themeVariables: {
      background: colors.subtle,
      primaryColor: colors.card,
      primaryTextColor: colors.fg,
      primaryBorderColor: colors.mutedFg,
      secondaryColor: colors.fill,
      tertiaryColor: colors.fill,
      lineColor: colors.mutedFg,
      textColor: colors.fg,
      fontFamily: "-apple-system",
    },
  }
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=6">
<style>
html,body{margin:0;height:100%;background:${colors.subtle};color:${colors.fg}}
body{box-sizing:border-box;padding:12px;display:flex;align-items:center;justify-content:center;font:13px/19px ui-monospace,monospace}
svg{max-width:100%!important;max-height:100%;width:100%;height:100%}
pre{margin:0;white-space:pre-wrap;align-self:flex-start;width:100%}
</style></head><body>
<script>${library.replaceAll("</script", "<\\/script")}</script>
<script>
const code=${quoted(code)};
mermaid.initialize(${quoted(config)});
mermaid.render("d",code).then(({svg})=>{document.body.innerHTML=svg},()=>{
  document.body.textContent="";
  const pre=document.createElement("pre");pre.textContent=code;document.body.append(pre);
});
</script></body></html>`
}

function Page({ code }: { code: string }) {
  const library = use(readScript())
  const colors = usePlainColors()
  const [ends, setEnds] = useState(0)
  const source = useMemo(
    () => (library === null ? null : { html: pageOf(library, code, colors) }),
    [library, code, colors],
  )
  if (source === null || ends > MOST_ENDS)
    return (
      <ScrollView nestedScrollEnabled>
        <CodeLines code={code} />
      </ScrollView>
    )
  return (
    <WebView
      // iOS ends the process of a page to free memory, and the box goes blank.
      key={ends}
      onContentProcessDidTerminate={() => setEnds((count) => count + 1)}
      source={source}
      // The app says no to each other address below. An address that is not on
      // this list would open in the browser, with no question.
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
      incognito
      cacheEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      allowsLinkPreview={false}
      dataDetectorTypes="none"
      webviewDebuggingEnabled={false}
      nestedScrollEnabled
      accessibilityLabel="Diagram"
      style={styles.page}
    />
  )
}

export const Diagram = memo(function Diagram({ code }: { code: string }) {
  return (
    <CodeBox
      title="Diagram"
      end={<CopyButton id="copy-code" label="Copy the source" text={code} />}
    >
      <View style={styles.frame}>
        <Suspense fallback={null}>
          <Page code={code} />
        </Suspense>
      </View>
    </CodeBox>
  )
})

const styles = StyleSheet.create({
  frame: { height: HEIGHT },
  page: { backgroundColor: color.subtle, flex: 1 },
})
