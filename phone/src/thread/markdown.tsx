// The Markdown of an agent and of the owner. The words are not trusted:
// - A link opens only as the web app opens it and only in the browser.
// - An image does not load. It shows its words, as in the web app.
// - A part of HTML stays text.
import { Image as ImageIcon } from "lucide-react-native"
import { memo, useMemo } from "react"
import { StyleSheet, View } from "react-native"
import {
  EnrichedMarkdownText,
  type EnrichedMarkdownTextProps,
} from "react-native-enriched-markdown"

import { Icon } from "../ui/icon"
import { font, Text } from "../ui/text"
import { color, radius, usePlainColors } from "../ui/theme"
import { CodeBlock } from "./code-block"
import { Diagram } from "./diagram"
import { openLink } from "./links"

type MarkdownStyle = NonNullable<EnrichedMarkdownTextProps["markdownStyle"]>
type Renderers = NonNullable<EnrichedMarkdownTextProps["renderers"]>

/** Over this many bytes, a text shows as it is (as in the web app). */
const MARKDOWN_MAX = 128 * 1024

const renderers: Renderers = {
  code: ({ code, language, isComplete }) =>
    language === "mermaid" && isComplete ? (
      <Diagram code={code} />
    ) : (
      <CodeBlock code={code} language={language ?? ""} />
    ),
  image: ({ altText }) => (
    <View style={styles.image}>
      <Icon as={ImageIcon} size={13} />
      <Text look="step" tone="mutedFg">
        {altText ? `Image: ${altText}` : "Image"}
      </Text>
    </View>
  ),
}

/** An image in a line of text has no renderer. No address, so no request. */
const noImage = async () => ({ uri: "" })

const flags = { hardSoftBreaks: true } as const

function useMarkdownStyle(size: "body" | "note"): MarkdownStyle {
  const colors = usePlainColors()
  return useMemo(() => {
    const text = {
      fontFamily: font.regular,
      fontSize: size === "body" ? 15 : 14,
      lineHeight: size === "body" ? 22 : 20,
      color: colors.fg,
      marginTop: 0,
      marginBottom: 10,
    }
    const heading = { ...text, fontFamily: font.strong, marginTop: 4 }
    return {
      paragraph: text,
      h1: { ...heading, fontSize: 18, lineHeight: 24 },
      h2: { ...heading, fontSize: 16, lineHeight: 22 },
      h3: heading,
      h4: heading,
      h5: heading,
      h6: heading,
      list: {
        ...text,
        bulletColor: colors.fg,
        bulletSize: 5,
        markerColor: colors.fg,
        markerMinWidth: 7,
        gapWidth: 9,
        marginLeft: 2,
        itemSpacing: 4,
      },
      strong: { fontFamily: font.strong, color: colors.fg },
      link: { color: colors.fg, underline: true },
      code: {
        fontFamily: font.mono,
        fontSize: text.fontSize * 0.87,
        color: colors.fg,
        backgroundColor: colors.fill,
        borderColor: colors.fill,
      },
      codeBlock: {
        fontFamily: font.mono,
        fontSize: 13,
        lineHeight: 19,
        color: colors.fg,
        backgroundColor: colors.subtle,
        borderColor: colors.border,
        borderRadius: radius.code,
        borderWidth: 1,
        padding: 12,
        marginTop: 0,
        marginBottom: 10,
      },
      blockquote: {
        ...text,
        color: colors.softFg,
        borderColor: colors.borderStrong,
        borderWidth: 2,
        gapWidth: 10,
        backgroundColor: "transparent",
      },
      table: {
        ...text,
        fontSize: 13,
        lineHeight: 18,
        headerFontFamily: font.strong,
        headerBackgroundColor: colors.subtle,
        headerTextColor: colors.fg,
        rowEvenBackgroundColor: colors.bg,
        rowOddBackgroundColor: colors.bg,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: radius.code,
        cellPaddingHorizontal: 10,
        cellPaddingVertical: 7,
      },
      taskList: {
        checkedColor: colors.primary,
        borderColor: colors.borderStrong,
        checkmarkColor: colors.onPrimary,
        checkboxSize: 14,
        checkboxBorderRadius: 4,
      },
      thematicBreak: {
        color: colors.border,
        height: 1,
        marginTop: 6,
        marginBottom: 16,
      },
    }
  }, [colors, size])
}

export const Markdown = memo(function Markdown({
  text,
  size = "body",
}: {
  text: string
  size?: "body" | "note"
}) {
  const style = useMarkdownStyle(size)
  if (text.length > MARKDOWN_MAX) return <Text selectable>{text}</Text>
  return (
    <EnrichedMarkdownText
      flavor="github"
      markdown={text}
      markdownStyle={style}
      md4cFlags={flags}
      renderers={renderers}
      resolveImageSource={noImage}
      enableLinkPreview={false}
      enableTaskListItemToggle={false}
      allowTrailingMargin={false}
      selectable
      onLinkPress={({ url }) => openLink(url)}
    />
  )
})

const styles = StyleSheet.create({
  image: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.chip,
    backgroundColor: color.fill,
  },
})
