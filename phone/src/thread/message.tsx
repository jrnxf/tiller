// A message of the owner, the line under a message, and the files of a thread.
import {
  clockTime,
  deviceOf,
  fromLine,
  type ThreadShown,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import {
  ClockFading,
  File,
  Image as ImageIcon,
  MessageSquareText,
  Pencil,
} from "lucide-react-native"
import { useEffect, useState, type ReactNode } from "react"
import { Image, StyleSheet, View } from "react-native"

import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { Text } from "../ui/text"
import { color, radius } from "../ui/theme"
import { CopyButton } from "./code-block"
import { useThreadParts } from "./context"
import { Markdown } from "./markdown"

import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

/** An image over this many bytes shows as its name. */
const IMAGE_MAX = 10 * 1024 * 1024

/** The copy of a message and its time. `own`: at the right, time first. */
export function Foot({
  text,
  at,
  own = false,
  hidden = false,
  start,
}: {
  text: string
  at: number | null
  own?: boolean
  /** It keeps its place, so nothing moves when it comes. */
  hidden?: boolean
  start?: ReactNode
}) {
  return (
    <View
      style={[styles.foot, own && styles.ownFoot, hidden && styles.hidden]}
      pointerEvents={hidden ? "none" : "auto"}
      accessibilityElementsHidden={hidden}
    >
      {start}
      {text === "" ? null : (
        <CopyButton id="copy-message" label="Copy the message" text={text} />
      )}
      {at === null ? null : (
        <Text look="age" tone="mutedFg">
          {clockTime(new Date(at))}
        </Text>
      )}
    </View>
  )
}

export function OwnerMessage({
  message,
  at,
  isEditable = false,
  isWaiting = false,
  foot,
}: {
  message: ThreadTurn["messages"][number]
  at: number | null
  /** The owner stopped its turn: the words can go back to the composer. */
  isEditable?: boolean
  /** The agent has not read it yet. */
  isWaiting?: boolean
  /** In place of the copy and the time. */
  foot?: ReactNode
}) {
  const device = deviceOf(message)
  const files = message.attachments ?? []
  const notes = message.notes ?? []
  return (
    <View style={styles.own}>
      {device === null ? null : (
        <Text look="age" tone="mutedFg" style={styles.device}>
          {fromLine(device)}
        </Text>
      )}
      {files.length === 0 ? null : (
        <View style={styles.files}>
          {files.map((file) => (
            <ThreadFile key={file.id} file={file} />
          ))}
        </View>
      )}
      {message.text === "" && notes.length === 0 ? null : (
        <View style={styles.bubbleRow}>
          {isWaiting ? (
            <View accessible accessibilityLabel="Not read yet">
              <Icon as={ClockFading} size={14} />
            </View>
          ) : null}
          <View style={[styles.bubble, isWaiting && styles.waiting]}>
            {message.text === "" ? null : <Markdown text={message.text} />}
            {notes.length === 0 ? null : (
              <View style={styles.notes}>
                <Icon as={MessageSquareText} size={13} />
                <Text look="step" tone="mutedFg">
                  {notes.length === 1 ? "1 note" : `${notes.length} notes`}
                </Text>
              </View>
            )}
          </View>
        </View>
      )}
      {foot ?? (
        <Foot
          own
          text={message.text}
          at={at}
          start={
            isEditable && message.text !== "" ? (
              <EditButton text={message.text} />
            ) : null
          }
        />
      )}
    </View>
  )
}

function EditButton({ text }: { text: string }) {
  const { edit } = useThreadParts()
  return (
    <Press
      testID="edit-message"
      accessibilityLabel="Edit the message"
      hitSlop={14}
      onPress={() => edit(text)}
    >
      <Icon as={Pencil} size={14} />
    </Press>
  )
}

/** The files that the agent showed at one place. */
export function ShownFiles({ shown }: { shown: readonly ThreadShown[] }) {
  return shown.map(({ file, size, caption }) => (
    <View key={file.id} style={styles.shown}>
      <ThreadFile file={file} size={size} />
      {caption === null || caption === "" ? null : (
        <Text look="step" tone="mutedFg">
          {caption}
        </Text>
      )}
    </View>
  ))
}

function ThreadFile({
  file,
  size = null,
}: {
  file: AttachmentRef
  size?: ThreadShown["size"]
}) {
  const isImage = file.kind === "image" && file.bytes <= IMAGE_MAX
  const [ratio, setRatio] = useState(
    size === null ? null : size.width / size.height,
  )
  const uri = useImage(isImage ? file.id : null)
  if (!isImage || uri === "failed") return <FileChip file={file} />
  const box = { aspectRatio: ratio ?? 4 / 3 }
  if (uri === null) {
    return <View style={[styles.image, styles.empty, box]} />
  }
  return (
    <Image
      accessibilityLabel={file.name}
      source={{ uri }}
      resizeMode="contain"
      style={[styles.image, box]}
      onLoad={({ nativeEvent: { source } }) => {
        if (ratio === null && source.height > 0) {
          setRatio(source.width / source.height)
        }
      }}
    />
  )
}

function FileChip({ file }: { file: AttachmentRef }) {
  return (
    <View style={styles.chip}>
      <Icon as={file.kind === "image" ? ImageIcon : File} size={14} />
      <Text look="step" numberOfLines={1} style={styles.chipName}>
        {file.name}
      </Text>
    </View>
  )
}

/** The image as text for `Image`. It stays in memory and never on the disk. */
function useImage(id: string | null): string | "failed" | null {
  const { reads, opened } = useThreadParts()
  const key = `image:${id}`
  const [uri, setUri] = useState<string | null>(() => {
    const kept = opened.get(key)
    return typeof kept === "string" ? kept : null
  })
  useEffect(() => {
    if (id === null || uri !== null) return
    const stop = new AbortController()
    const end = (value: string) => {
      if (stop.signal.aborted) return
      if (value !== "failed") opened.set(key, value)
      setUri(value)
    }
    reads.attachmentFile(id, true, stop.signal).then(
      ({ blob }) => {
        if (blob === null) return end("failed")
        const reader = new FileReader()
        reader.addEventListener("load", () => end(String(reader.result)))
        reader.addEventListener("error", () => end("failed"))
        reader.readAsDataURL(blob)
      },
      () => end("failed"),
    )
    return () => stop.abort()
  }, [id, key, uri, reads, opened])
  return uri
}

const styles = StyleSheet.create({
  own: { alignItems: "flex-end" },
  device: { marginBottom: 4 },
  bubbleRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  bubble: {
    maxWidth: 300,
    flexShrink: 1,
    backgroundColor: color.fill,
    borderRadius: radius.bubble,
    borderCurve: "continuous",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  waiting: { opacity: 0.6 },
  notes: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22 },
  foot: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  ownFoot: { flexDirection: "row-reverse", alignSelf: "flex-end" },
  hidden: { opacity: 0 },
  files: { gap: 6, alignItems: "flex-end", marginBottom: 6, width: "100%" },
  shown: { gap: 4 },
  image: {
    width: "100%",
    maxWidth: 300,
    maxHeight: 420,
    borderRadius: radius.code,
  },
  empty: { backgroundColor: color.fill },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-end",
    gap: 7,
    minHeight: 34,
    maxWidth: "100%",
    paddingHorizontal: 11,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.button,
  },
  chipName: { flexShrink: 1 },
})
