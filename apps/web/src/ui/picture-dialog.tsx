import { useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog'
import {
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
} from '@ui-sdk/react/file-input'
import { cropImage } from '@ui-sdk/react/image'
import {
  ImageCropper,
  ImageCropperImage,
  ImageCropperRotate,
  ImageCropperSelection,
  ImageCropperViewport,
  ImageCropperZoom,
  type ImageCrop,
} from '@ui-sdk/react/image-cropper'
import { Camera, ImageUp, RotateCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import { hue, initials, loadSession } from './data'
import { usePictures } from './pictures'
import { OwnPicture } from './sender-avatar'
import { toast } from './toast'

const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const MAX_FILE_BYTES = 25 * 1024 * 1024
/** Sharp at every size powerbox shows, on dense screens too. */
const SIZE = 256

const dataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('That picture couldn’t be read.'))
    reader.readAsDataURL(file)
  })

/** An avatar that opens the dialog for changing its picture. */
export function PictureButton({
  email,
  name,
}: {
  email: string
  name: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className="pictureButton"
        aria-label={'Change picture for ' + email}
        title="Change picture"
      >
        <span
          className="avatar"
          style={{ '--h': hue(email) } as React.CSSProperties}
        >
          {initials(name)}
          <OwnPicture emails={[email]} />
        </span>
        <span className="pictureBadge" aria-hidden="true">
          <Camera size={11} />
        </span>
      </DialogTrigger>
      <DialogBackdrop className="backdrop" />
      <DialogContent className="dialog">
        {open && (
          <PictureForm email={email} name={name} done={() => setOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function PictureForm({
  email,
  name,
  done,
}: {
  email: string
  name: string
  done: () => void
}) {
  const router = useRouter()
  const has = !!usePictures()[email.toLowerCase()]
  const [src, setSrc] = useState<string>()
  const [crop, setCrop] = useState<ImageCrop>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(
    () => () => {
      if (src) URL.revokeObjectURL(src)
    },
    [src],
  )

  const save = async (image: () => Promise<string | null>, message: string) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api('picture', { email, image: await image() })
      await loadSession(true)
      await router.invalidate()
      toast(message, { type: 'success' })
      done()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <form
      className="dialogForm pictureForm"
      onSubmit={(e) => {
        e.preventDefault()
        if (src && crop)
          void save(
            async () =>
              dataUrl(
                await cropImage(src, crop, {
                  type: 'image/webp',
                  quality: 0.9,
                  width: SIZE,
                }),
              ),
            'Picture saved',
          )
      }}
    >
      <DialogTitle>Profile picture</DialogTitle>
      <DialogDescription>
        For {email}. People in this workspace see it; other mail apps don’t.
      </DialogDescription>
      <FileInput
        accept={TYPES}
        maxSize={MAX_FILE_BYTES}
        disabled={busy}
        onValueChange={([file]) => {
          setError('')
          setCrop(undefined)
          setSrc(file && URL.createObjectURL(file))
        }}
        onReject={([rejected]) =>
          setError(
            rejected?.reasons.includes('file-too-large')
              ? 'Choose a picture under 25 MB.'
              : 'Choose a PNG, JPEG, WebP or GIF picture.',
          )
        }
      >
        <FileInputDropzone className="pictureDrop" pasteTarget="document">
          {src ? (
            <ImageCropper
              key={src}
              className="pictureCropper"
              aria-label="Profile picture"
              src={src}
              mode="frame"
              shape="circle"
              aspectRatio={1}
              maxZoom={5}
              disabled={busy}
              crop={crop}
              onCropChange={setCrop}
            >
              {({ error: unreadable }) =>
                unreadable ? (
                  <p className="error" role="alert">
                    That picture couldn’t be opened. Try a PNG or JPEG.
                  </p>
                ) : (
                  <>
                    <ImageCropperViewport className="pictureStage">
                      <ImageCropperImage alt="The picture you chose" />
                      <ImageCropperSelection />
                    </ImageCropperViewport>
                    <div className="pictureTools">
                      <ImageCropperZoom />
                      <ImageCropperRotate
                        className="button ghost icon small"
                        aria-label="Rotate"
                        title="Rotate"
                      >
                        <RotateCw size={16} />
                      </ImageCropperRotate>
                    </div>
                  </>
                )
              }
            </ImageCropper>
          ) : (
            <span
              className="avatar picturePreview"
              style={{ '--h': hue(email) } as React.CSSProperties}
            >
              {initials(name)}
              <OwnPicture emails={[email]} />
            </span>
          )}
          <div className="pictureChoices">
            <FileInputTrigger className="button small">
              <ImageUp size={16} />
              {src || has ? 'Choose another picture' : 'Choose a picture'}
            </FileInputTrigger>
            {has && !src && (
              <Button
                className="ghost small danger"
                disabled={busy}
                onClick={() => void save(async () => null, 'Picture removed')}
              >
                Remove
              </Button>
            )}
          </div>
          {!src && <p className="hint">Or drop or paste one here.</p>}
        </FileInputDropzone>
      </FileInput>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="dialogActions">
        <DialogClose className="ghost">Cancel</DialogClose>
        <Button
          type="submit"
          className="primary"
          disabled={busy || !src || !crop}
        >
          {busy ? 'Saving…' : 'Save picture'}
        </Button>
      </div>
    </form>
  )
}
