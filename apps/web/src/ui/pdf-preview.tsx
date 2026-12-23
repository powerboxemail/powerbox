import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { load, Loading } from './file-preview'
import { pdfAssets } from './pdf-assets'

/**
 * Shows a PDF as pictures of its pages. pdf.js reads it in a worker and draws
 * to canvas: scripts, forms, links and embedded files in it do nothing, and
 * the browser's own PDF plugin never sees it. Loaded only when a PDF is opened.
 */
pdfjs.GlobalWorkerOptions.workerSrc = worker

/** Hands pdf.js the files it asks for by name, from this app only. */
class Assets {
  async fetch({ filename }: { filename: string }) {
    const url = pdfAssets[filename]
    if (!url) throw new Error('Not bundled: ' + filename)
    const res = await fetch(url)
    if (!res.ok) throw new Error('Couldn’t load ' + filename)
    return new Uint8Array(await res.arrayBuffer())
  }
}

/** A canvas this big is as much as phones allow. */
const MAX_PIXELS = 16_000_000

export default function PdfPreview({
  url,
  zoom,
  children,
}: {
  url: string
  zoom: number
  /** What to show instead when it can't be opened. */
  children: (message: string) => ReactNode
}) {
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null)
  const [shape, setShape] = useState({ width: 612, height: 792 })
  const [error, setError] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    let task: pdfjs.PDFDocumentLoadingTask | undefined
    void (async () => {
      try {
        const data = await (await load(url, abort.signal)).arrayBuffer()
        if (abort.signal.aborted) return
        task = pdfjs.getDocument({
          data,
          BinaryDataFactory: Assets,
          cMapUrl: '/',
          cMapPacked: true,
          standardFontDataUrl: '/',
          wasmUrl: '/',
          useWorkerFetch: false,
          enableXfa: false,
        })
        const opened = await task.promise
        const { width, height } = (await opened.getPage(1)).getViewport({
          scale: 1,
        })
        if (abort.signal.aborted) return
        setShape({ width, height })
        setDoc(opened)
      } catch (e) {
        if (abort.signal.aborted) return
        const { name, message } = e as Error
        setError(
          name === 'PasswordException'
            ? 'This PDF has a password. Download it to open it.'
            : name === 'InvalidPDFException' || name === 'FormatError'
              ? 'This PDF is damaged and can’t be shown.'
              : /^Couldn’t|powerbox/.test(message)
                ? message
                : 'This PDF can’t be shown here. Download it to open it.',
        )
      }
    })()
    return () => {
      abort.abort()
      void task?.destroy()
    }
  }, [url])
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  if (error) return children(error)
  // Fits the window, up to a comfortable reading size.
  const fit = Math.min(width, 900) * zoom
  return (
    <div className="pdfPages" ref={stage}>
      {!doc || !width ? (
        <Loading />
      ) : (
        Array.from({ length: doc.numPages }, (_, i) => (
          <Page
            key={i}
            doc={doc}
            number={i + 1}
            width={fit}
            guess={shape.height / shape.width}
          />
        ))
      )}
    </div>
  )
}

/** One page, drawn while it's near the screen and let go when it isn't. */
function Page({
  doc,
  number,
  width,
  guess,
}: {
  doc: pdfjs.PDFDocumentProxy
  number: number
  width: number
  /** Height over width of the first page, until this one is read. */
  guess: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [ratio, setRatio] = useState(guess)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry!.isIntersecting),
      { rootMargin: '1200px 0px' },
    )
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!near) return
    let stopped = false
    let drawing: pdfjs.RenderTask | undefined
    const canvas = document.createElement('canvas')
    void (async () => {
      try {
        const page = await doc.getPage(number)
        const natural = page.getViewport({ scale: 1 })
        if (stopped) return
        setRatio(natural.height / natural.width)
        const height = (width * natural.height) / natural.width
        const dense = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(MAX_PIXELS / (width * height)),
        )
        const viewport = page.getViewport({
          scale: (width / natural.width) * dense,
        })
        canvas.width = Math.floor(viewport.width)
        canvas.height = Math.floor(viewport.height)
        drawing = page.render({ canvas, viewport })
        await drawing.promise
        if (stopped) return
        box.current?.replaceChildren(canvas)
        setFailed(false)
      } catch {
        if (!stopped) setFailed(true)
      }
    })()
    return () => {
      stopped = true
      drawing?.cancel()
    }
  }, [doc, number, width, near])
  useEffect(() => {
    // Phones run out of canvas memory in long documents.
    if (!near) box.current?.replaceChildren()
  }, [near])
  return (
    <div className="pdfPage" style={{ width, height: width * ratio }}>
      <div
        ref={box}
        role="img"
        aria-label={`Page ${number} of ${doc.numPages}`}
      />
      {failed && <p>Page {number} can’t be shown.</p>}
    </div>
  )
}
