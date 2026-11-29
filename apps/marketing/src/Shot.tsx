import React from 'react'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog'

/** A region of a screenshot, as fractions of its width and height. */
export type Crop = { x: number; y: number; w: number; h: number }

const full: Crop = { x: 0, y: 0, w: 1, h: 1 }

/**
 * A screenshot, optionally cropped to the part worth looking at. Pressing it
 * opens the whole capture in a dialog, so the crop never hides anything.
 */
export function Shot({
  src,
  alt,
  width,
  height,
  crop = full,
  frame = 'card',
  eager = false,
}: {
  src: string
  alt: string
  width: number
  height: number
  crop?: Crop
  frame?: 'browser' | 'card' | 'phone'
  eager?: boolean
}) {
  const ratio = width / height
  const view = {
    aspectRatio: String((crop.w * ratio) / crop.h),
  }
  const place = {
    width: 100 / crop.w + '%',
    left: (-crop.x / crop.w) * 100 + '%',
    top: (-crop.y / crop.h) * 100 + '%',
  }
  return (
    <Dialog>
      <DialogTrigger className={'shot ' + frame} aria-label={'Enlarge: ' + alt}>
        {frame === 'browser' ? (
          <span className="chrome" aria-hidden="true">
            <i />
            <i />
            <i />
            <b>mail.lumen.studio</b>
          </span>
        ) : null}
        <span className="view" style={view}>
          <img
            src={src}
            alt={alt}
            width={width}
            height={height}
            style={place}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
          />
        </span>
        <span className="zoom" aria-hidden="true">
          <svg viewBox="0 0 16 16">
            <path d="M6.5 2a4.5 4.5 0 1 0 2.8 8l3.6 3.6 1.1-1.1-3.6-3.6A4.5 4.5 0 0 0 6.5 2Zm0 1.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z" />
          </svg>
        </span>
      </DialogTrigger>
      <DialogBackdrop className="lightbox-backdrop" />
      <DialogContent className="lightbox">
        <DialogTitle className="lightbox-title">{alt}</DialogTitle>
        <img
          src={src}
          alt=""
          width={width}
          height={height}
          className={frame === 'phone' ? 'tall' : undefined}
        />
        <DialogClose className="lightbox-close" aria-label="Close">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 3 4 4 4-4 1 1-4 4 4 4-1 1-4-4-4 4-1-1 4-4-4-4Z" />
          </svg>
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}
