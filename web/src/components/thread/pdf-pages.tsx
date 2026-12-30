// The pages of a PDF, drawn by pdf.js. A frame with the viewer of the browser
// is no option: the policy of the desktop app blocks each frame, and an
// iPhone shows only the first page in one. This part loads on the first PDF.
// The legacy build runs in a Safari with no `Map.getOrInsertComputed`.
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs"
import * as React from "react"

import { FileSkeleton } from "./file-viewer"
import { Skeleton } from "@/components/ui/skeleton"

// Set by web/pdf-files.ts.
declare const PDF_FILES: string

GlobalWorkerOptions.workerSrc = `${PDF_FILES}pdf.worker.min.mjs`

type Opened = { pdf: PDFDocumentProxy; ratio: number }

export default function PdfPages({
  blob,
  fault,
}: {
  blob: Blob
  /** What shows for a PDF that does not open. */
  fault: React.ReactNode
}) {
  const [opened, setOpened] = React.useState<Opened | "fault" | null>(null)
  React.useEffect(() => {
    let gone = false
    let task: PDFDocumentLoadingTask | null = null
    async function open() {
      const data = await blob.arrayBuffer()
      if (gone) return
      task = getDocument({
        data,
        cMapUrl: PDF_FILES,
        wasmUrl: PDF_FILES,
        // The policy of the page runs no WebAssembly.
        useWasm: false,
      })
      const pdf = await task.promise
      const { width, height } = (await pdf.getPage(1)).getViewport({ scale: 1 })
      if (!gone) setOpened({ pdf, ratio: width / height })
    }
    open().catch(() => {
      if (!gone) setOpened("fault")
    })
    return () => {
      gone = true
      void task?.destroy()
    }
  }, [blob])
  if (opened === null) return <FileSkeleton />
  if (opened === "fault") return fault
  return (
    <div className="flex flex-col gap-3 bg-muted p-3">
      {Array.from({ length: opened.pdf.numPages }, (_, index) => (
        <PdfPage key={index} opened={opened} number={index + 1} />
      ))}
    </div>
  )
}

/** One page. It draws once it is close to the screen. */
function PdfPage({ opened, number }: { opened: Opened; number: number }) {
  const { pdf } = opened
  const canvas = React.useRef<HTMLCanvasElement>(null)
  const [near, setNear] = React.useState(false)
  const [drawn, setDrawn] = React.useState(false)
  // Each page has the shape of the first one until its own is known.
  const [ratio, setRatio] = React.useState(opened.ratio)
  React.useEffect(() => {
    const node = canvas.current
    if (node === null) return
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setNear(true)
        watch.disconnect()
      },
      { rootMargin: "800px" },
    )
    watch.observe(node)
    return () => watch.disconnect()
  }, [])
  React.useEffect(() => {
    const node = canvas.current
    if (!near || node === null) return
    let gone = false
    let task: RenderTask | null = null
    async function draw(canvas: HTMLCanvasElement) {
      const page = await pdf.getPage(number)
      if (gone) return
      const { width, height } = page.getViewport({ scale: 1 })
      setRatio(width / height)
      const viewport = page.getViewport({
        scale: (canvas.clientWidth * devicePixelRatio) / width,
      })
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      task = page.render({ canvas, viewport })
      await task.promise
      if (!gone) setDrawn(true)
    }
    // A page that does not draw keeps its empty place. The others show.
    draw(node).catch(() => undefined)
    return () => {
      gone = true
      task?.cancel()
    }
  }, [near, pdf, number])
  return (
    <div
      className="relative aspect-(--page-ratio) w-full overflow-hidden rounded-sm bg-white shadow-sm"
      style={{ "--page-ratio": ratio } as React.CSSProperties}
    >
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Page ${number} of ${pdf.numPages}`}
        className="block size-full"
      />
      {!drawn && <Skeleton className="absolute inset-0" />}
    </div>
  )
}
