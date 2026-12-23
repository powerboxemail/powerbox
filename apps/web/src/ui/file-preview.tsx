import { useLocation } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileQuestion,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import {
  lazy,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { extensionOf, previewKind } from '../preview-kind'
import { parseCsv } from './csv'

const PdfPreview = lazy(() => import('./pdf-preview'))

export type PreviewFile = {
  name: string
  type?: string
  /** Where to load it for showing: checked and locked down by the server. */
  view: string
  download: string
}

export const canPreview = (file: { name: string; type?: string }) =>
  !!previewKind(file.name, file.type)

/* What's open: one viewer for the whole app, over whatever you were doing. */
type Showing = { files: PreviewFile[]; index: number } | null
let showing: Showing = null
const listeners = new Set<() => void>()
const show = (next: Showing) => {
  showing = next
  for (const l of listeners) l()
}

/** Opens a file, with the others beside it to step through. */
export function openPreview(all: PreviewFile[], file: PreviewFile) {
  const files = all.filter(canPreview)
  const index = files.findIndex((f) => f.view === file.view)
  if (index >= 0) show({ files, index })
}

/** An attachment in a message: opens here if it can, and always downloads. */
export function FileChip({
  file,
  all,
  children,
}: {
  file: PreviewFile
  all: PreviewFile[]
  children: ReactNode
}) {
  if (!canPreview(file))
    return (
      <span role="listitem" className="fileItem">
        <a
          className="file"
          href={file.download}
          title={'Download ' + file.name}
        >
          {children}
        </a>
      </span>
    )
  return (
    <span role="listitem" className="fileItem split">
      <button
        type="button"
        className="file"
        title={'Preview ' + file.name}
        onClick={() => openPreview(all, file)}
      >
        {children}
      </button>
      <a
        className="file"
        href={file.download}
        aria-label={'Download ' + file.name}
        title="Download"
      >
        <Download size={15} />
      </a>
    </span>
  )
}

export function FilePreviews() {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => showing,
    () => null,
  )
  // Going back, or to another page, closes it.
  const path = useLocation({ select: (l) => l.pathname })
  useEffect(() => () => show(null), [path])
  return (
    <Dialog open={!!current} onOpenChange={(open) => !open && show(null)}>
      <DialogBackdrop className="backdrop" />
      <DialogContent className="previewDialog" initialFocus="content">
        {current && <Viewer {...current} />}
      </DialogContent>
    </Dialog>
  )
}

const ZOOMS = [0.5, 0.75, 1, 1.5, 2, 3]

function Viewer({ files, index }: { files: PreviewFile[]; index: number }) {
  const file = files[index]!
  const kind = previewKind(file.name, file.type)!
  const [zoom, setZoom] = useState(1)
  useEffect(() => setZoom(1), [file.view])
  const go = (by: number) => {
    const next = index + by
    if (files[next]) show({ files, index: next })
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return
      // Arrows seek inside a player.
      if (e.target instanceof HTMLMediaElement) return
      const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (by) {
        e.preventDefault()
        go(by)
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })
  const zoomable = kind === 'image' || kind === 'pdf'
  const step = (by: number) => setZoom((z) => ZOOMS[ZOOMS.indexOf(z) + by] ?? z)
  return (
    <>
      <header className="previewBar">
        <DialogTitle>{file.name}</DialogTitle>
        {files.length > 1 && (
          <span className="previewCount">
            {index + 1} of {files.length}
          </span>
        )}
        <span className="grow" />
        {zoomable && (
          <span className="previewZoom">
            <Button
              className="ghost icon small"
              aria-label="Zoom out"
              title="Zoom out"
              disabled={zoom === ZOOMS[0]}
              onClick={() => step(-1)}
            >
              <ZoomOut size={18} />
            </Button>
            <span aria-live="polite">{Math.round(zoom * 100)}%</span>
            <Button
              className="ghost icon small"
              aria-label="Zoom in"
              title="Zoom in"
              disabled={zoom === ZOOMS.at(-1)}
              onClick={() => step(1)}
            >
              <ZoomIn size={18} />
            </Button>
          </span>
        )}
        <a
          className="button ghost icon small"
          href={file.download}
          aria-label="Download"
          title="Download"
        >
          <Download size={18} />
        </a>
        <DialogClose
          className="button ghost icon small"
          aria-label="Close preview"
          title="Close"
        >
          <X size={18} />
        </DialogClose>
      </header>
      <div className="previewStage" data-kind={kind}>
        {kind === 'image' ? (
          <ImageView key={file.view} file={file} zoom={zoom} />
        ) : kind === 'pdf' ? (
          <Suspense fallback={<Loading />}>
            <PdfPreview key={file.view} url={file.view} zoom={zoom}>
              {(message) => <Refused file={file} message={message} />}
            </PdfPreview>
          </Suspense>
        ) : kind === 'text' ? (
          <TextView key={file.view} file={file} />
        ) : (
          <MediaView key={file.view} file={file} video={kind === 'video'} />
        )}
      </div>
      {files.length > 1 && (
        <>
          <Button
            className="icon previewStep"
            data-side="start"
            aria-label="Previous file"
            disabled={!index}
            onClick={() => go(-1)}
          >
            <ChevronLeft size={22} />
          </Button>
          <Button
            className="icon previewStep"
            data-side="end"
            aria-label="Next file"
            disabled={index === files.length - 1}
            onClick={() => go(1)}
          >
            <ChevronRight size={22} />
          </Button>
        </>
      )}
    </>
  )
}

export function Loading() {
  return (
    <div className="previewNote" role="status">
      Loading…
    </div>
  )
}

/** Why a file can't be shown, with the download beside it. */
function Refused({ file, message }: { file: PreviewFile; message: string }) {
  return (
    <div className="previewNote" role="alert">
      <FileQuestion size={30} aria-hidden="true" />
      <p>{message}</p>
      <a className="button" href={file.download}>
        <Download size={16} /> Download
      </a>
    </div>
  )
}

/** Loads a file for viewing, or throws with the server's reason. */
export async function load(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal }).catch((e: Error) => {
    if (e.name === 'AbortError') throw e
    throw new Error('Couldn’t load this file. Check your connection.')
  })
  if (res.ok) return res
  const { error } = (await res.json().catch(() => ({}))) as { error?: string }
  throw new Error(error || 'Couldn’t load this file.')
}

/** For players and pictures, which say only that something failed. */
const reasonFor = (url: string, otherwise: string) =>
  load(url).then(
    (res) => {
      void res.body?.cancel()
      return otherwise
    },
    (e: Error) => e.message,
  )

function ImageView({ file, zoom }: { file: PreviewFile; zoom: number }) {
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  if (error) return <Refused file={file} message={error} />
  return (
    <>
      {!ready && <Loading />}
      <img
        src={file.view}
        alt={file.name}
        className="previewImage"
        hidden={!ready}
        style={
          zoom === 1
            ? undefined
            : { maxWidth: 'none', maxHeight: 'none', width: zoom * 100 + '%' }
        }
        onLoad={() => setReady(true)}
        onError={() =>
          void reasonFor(
            file.view,
            'This picture is damaged or in a format your browser can’t show.',
          ).then(setError)
        }
      />
    </>
  )
}

function MediaView({ file, video }: { file: PreviewFile; video: boolean }) {
  const [error, setError] = useState('')
  if (error) return <Refused file={file} message={error} />
  const Player = video ? 'video' : 'audio'
  return (
    <Player
      src={file.view}
      controls
      preload="metadata"
      playsInline
      aria-label={file.name}
      onError={() =>
        void reasonFor(
          file.view,
          'Your browser can’t play this file. Download it to open it.',
        ).then(setError)
      }
    />
  )
}

function TextView({ file }: { file: PreviewFile }) {
  const [text, setText] = useState<string | null>(null)
  const [cut, setCut] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    load(file.view, abort.signal)
      .then(async (res) => {
        setCut(res.headers.has('X-Preview-Truncated'))
        setText(await res.text())
      })
      .catch((e: Error) => abort.signal.aborted || setError(e.message))
    return () => abort.abort()
  }, [file.view])
  if (error) return <Refused file={file} message={error} />
  if (text === null) return <Loading />
  const table = /^(?:csv|tsv)$/.test(extensionOf(file.name))
    ? parseCsv(text)
    : null
  const partial = cut || table?.more
  return (
    <div className="previewText">
      {partial && (
        <p className="notice">
          This is the start of a large file. Download it to see the rest.
        </p>
      )}
      {!text.trim() ? (
        <p className="previewNote">This file is empty.</p>
      ) : table ? (
        <table>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) =>
                  i ? (
                    <td key={j}>{cell}</td>
                  ) : (
                    <th key={j} scope="col">
                      {cell}
                    </th>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <pre>{text}</pre>
      )}
    </div>
  )
}
