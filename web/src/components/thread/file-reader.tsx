// The inside of the document viewer: Markdown, a table, a PDF, or text with
// line numbers. A file that is none of them says so and offers its download.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useQuery } from "@tanstack/react-query"
import { CodeIcon, DownloadIcon, EyeIcon, XIcon } from "lucide-react"
import * as React from "react"

import { useFileBytes, useSaveFile, type ViewFile } from "./file-bytes"
import { FileTypeIcon } from "./file-chip"
import { FileFault, FileSkeleton } from "./file-viewer"
import {
  extensionOf,
  fileLine,
  fileShape,
  sizeLabel,
  type FileShape,
} from "@/api/attachments"
import { MarkdownText } from "@/components/ai/markdown"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block"

const PdfPages = React.lazy(() => import("./pdf-pages"))

/** What the viewer draws at most, so a large file does not stop the page. */
const TEXT_BYTES = 2 * 1024 * 1024
const TEXT_LINES = 5000
const TABLE_ROWS = 500

type FileText = { text: string; rows: string[][] | null; cut: string | null }

/** The text of a file, or null for bytes that are no text. */
async function textOf(file: ViewFile, blob: Blob): Promise<FileText | null> {
  const whole = await blob.slice(0, TEXT_BYTES).text()
  if (whole.includes("\0")) return null
  const lines = whole.split("\n")
  const large = blob.size > TEXT_BYTES || lines.length > TEXT_LINES
  const text = large ? lines.slice(0, TEXT_LINES).join("\n") : whole
  const first = large ? "the start of the file" : null
  if (fileShape(file) !== "table") return { text, rows: null, cut: first }
  const { default: Papa } = await import("papaparse")
  const { data } = Papa.parse<string[]>(text, {
    preview: TABLE_ROWS + 2,
    skipEmptyLines: true,
    delimiter: extensionOf(file.name) === "tsv" ? "\t" : "",
  })
  return {
    text,
    rows: data.slice(0, TABLE_ROWS + 1),
    cut: data.length > TABLE_ROWS + 1 ? `the first ${TABLE_ROWS} rows` : first,
  }
}

const TEXT_SHAPES: readonly FileShape[] = ["markdown", "table", "text"]

export default function FileReader({
  file,
  closeButton,
}: {
  file: ViewFile
  closeButton: React.Ref<HTMLButtonElement>
}) {
  const shape = fileShape(file)
  const read = useFileBytes()(file)
  const bytes = useQuery({ ...read, enabled: shape !== "none" })
  const blob = bytes.data
  const words = useQuery({
    queryKey: [...read.queryKey, "text"],
    queryFn: () => (blob === undefined ? null : textOf(file, blob)),
    enabled: blob !== undefined && TEXT_SHAPES.includes(shape),
    staleTime: "static",
    gcTime: 0,
    retry: false,
  })
  const save = useSaveFile()
  const [source, setSource] = React.useState(false)
  const text = words.data ?? null
  const rich = shape === "markdown" || shape === "table"

  function body() {
    if (shape === "none" || words.data === null) {
      return (
        <FileFault
          file={file}
          text={`${fileLine(file)}. Tiller cannot show this type.`}
          icon={<FileTypeIcon file={file} className="mb-1 size-8" />}
        />
      )
    }
    if (bytes.isError || words.isError) {
      return (
        <FileFault
          file={file}
          text="The file did not load."
          retry={() => {
            if (bytes.isError) void bytes.refetch()
            else void words.refetch()
          }}
        />
      )
    }
    if (blob !== undefined && shape === "pdf") {
      return (
        <React.Suspense fallback={<FileSkeleton />}>
          <PdfPages
            blob={blob}
            fault={<FileFault file={file} text="This PDF does not open." />}
          />
        </React.Suspense>
      )
    }
    if (text === null) return <FileSkeleton />
    if (shape === "markdown" && !source) {
      return (
        <MarkdownText
          static
          breaks={false}
          text={text.text}
          className="mx-auto max-w-170 px-7 pt-5 pb-10"
        />
      )
    }
    if (text.rows !== null && !source) return <FileTable rows={text.rows} />
    return (
      <CodeBlock variant="flush" size="sm" className="overflow-visible">
        <CodeBlockContent lineNumbers wrap className="overflow-visible">
          {text.text}
        </CodeBlockContent>
      </CodeBlock>
    )
  }

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b pr-2.5 pl-4">
        <FileTypeIcon file={file} className="mr-1 size-4" />
        <DialogPrimitive.Title className="truncate font-medium">
          {file.name}
        </DialogPrimitive.Title>
        <span className="mr-auto ml-1 shrink-0 text-xs text-muted-foreground num">
          {sizeLabel(file.bytes)}
        </span>
        {rich && text !== null && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Show the source"
            title={source ? "Show the page" : "Show the source"}
            aria-pressed={source}
            onClick={() => setSource(!source)}
          >
            {source ? <EyeIcon /> : <CodeIcon />}
          </Button>
        )}
        {/* A copy of a part would look like a copy of the file. */}
        {text !== null && text.text !== "" && text.cut === null && (
          <CodeBlockCopyButton size="icon" title="Copy" value={text.text} />
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Download ${file.name}`}
          title="Download"
          onClick={() => void save(file)}
        >
          <DownloadIcon />
        </Button>
        <DialogPrimitive.Close
          ref={closeButton}
          render={<Button variant="ghost" size="icon" aria-label="Close" />}
        >
          <XIcon />
        </DialogPrimitive.Close>
      </div>
      <div className="min-h-0 scrollbar-thin overflow-auto overscroll-contain">
        {body()}
      </div>
      {text !== null && text.cut !== null && (
        <p className="shrink-0 border-t px-4 py-2 text-xs text-muted-foreground">
          This is {text.cut}. Download it to see the rest.
        </p>
      )}
    </>
  )
}

function FileTable({ rows }: { rows: string[][] }) {
  const [head = [], ...lines] = rows
  return (
    <table className="w-full border-separate border-spacing-0 text-left text-ui num">
      <thead>
        <tr>
          {head.map((cell, index) => (
            <th
              key={index}
              className="sticky top-0 border-b bg-background px-4 py-2 font-medium whitespace-nowrap"
            >
              {cell}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {lines.map((line, row) => (
          <tr key={row} className="hover:bg-muted/50">
            {line.map((cell, index) => (
              <td key={index} className="border-b border-border/60 px-4 py-1.5">
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
