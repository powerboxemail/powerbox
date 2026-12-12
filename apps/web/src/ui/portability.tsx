import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select'
import { Check, ChevronDown, Download, FolderInput, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Session } from '../model'
import { toast } from './toast'

type ImportResult = {
  imported: number
  skipped: number
  errors: string[]
}

const FOLDERS = [
  { value: 'archive', label: 'Archive' },
  { value: 'inbox', label: 'Inbox' },
  { value: 'sent', label: 'Sent' },
] as const

export function MailPortability({ session }: { session: Session }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [folder, setFolder] = useState<'archive' | 'inbox' | 'sent'>('archive')
  const [address, setAddress] = useState<string>(session.addresses[0] ?? '')
  const [exportDomain, setExportDomain] = useState<string>('all')
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<ImportResult | null>(null)

  const domainItems = [
    { value: 'all', label: 'All domains' },
    ...session.domains.map((d) => ({ value: d.name, label: d.name })),
  ]

  const addressItems = session.addresses.map((a) => ({ value: a, label: a }))

  const exportHref =
    exportDomain === 'all'
      ? '/api/export.mbox'
      : `/api/export.mbox?domain=${encodeURIComponent(exportDomain)}`

  const onFile = async (file: File | undefined) => {
    if (!file) return
    const format = file.name.toLowerCase().endsWith('.eml') ? 'eml' : 'mbox'
    setBusy(true)
    setSummary(null)
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'x-import-format': format,
        'x-import-folder': folder,
      }
      if (address) headers['x-import-address'] = address
      const res = await fetch('/api/import', {
        method: 'POST',
        headers,
        body: file,
      })
      const data = (await res.json().catch(() => ({}))) as ImportResult & {
        error?: string
      }
      if (!res.ok) throw new Error(data.error || 'Import failed.')
      setSummary(data)
      toast(
        `Imported ${data.imported} ${data.imported === 1 ? 'message' : 'messages'}` +
          (data.skipped ? ` (${data.skipped} skipped)` : ''),
      )
    } catch (error) {
      toast((error as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <section className="card" id="portability">
      <h2>
        <FolderInput size={18} /> Import &amp; export
      </h2>
      <p className="hint">
        Export your mail as a standard .mbox archive at any time, or import
        existing .mbox and .eml backups. Duplicate messages are skipped
        automatically.
      </p>

      <Field className="settingRow">
        <FieldLabel>Export mailbox</FieldLabel>
        <div className="inlineForm">
          {domainItems.length > 1 && (
            <Select
              value={exportDomain}
              onValueChange={(next) =>
                typeof next === 'string' && setExportDomain(next)
              }
              items={domainItems}
            >
              <SelectTrigger className="selectTrigger">
                <SelectValue />
                <ChevronDown size={16} aria-hidden="true" />
              </SelectTrigger>
              <SelectContent className="menu selectContent">
                {domainItems.map((i) => (
                  <SelectItem key={i.value} value={i.value}>
                    <SelectItemIndicator>
                      <Check size={15} />
                    </SelectItemIndicator>
                    {i.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button
            className="ghost"
            render={<a href={exportHref} download />}
          >
            <Download size={16} /> Download .mbox
          </Button>
        </div>
      </Field>

      {session.admin && (
        <>
          <Field className="settingRow">
            <FieldLabel>Import destination</FieldLabel>
            <SegmentedControl
              value={folder}
              onValueChange={(value) =>
                value && setFolder(value as 'archive' | 'inbox' | 'sent')
              }
            >
              <SegmentedControlIndicator />
              {FOLDERS.map((f) => (
                <SegmentedControlItem key={f.value} value={f.value}>
                  {f.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </Field>

          {addressItems.length > 0 && (
            <Field className="settingRow">
              <FieldLabel>Default address</FieldLabel>
              <Select
                value={address || null}
                onValueChange={(next) =>
                  typeof next === 'string' && setAddress(next)
                }
                items={addressItems}
                placeholder="Match message headers"
              >
                <SelectTrigger className="selectTrigger">
                  <SelectValue />
                  <ChevronDown size={16} aria-hidden="true" />
                </SelectTrigger>
                <SelectContent className="menu selectContent">
                  {addressItems.map((i) => (
                    <SelectItem key={i.value} value={i.value}>
                      <SelectItemIndicator>
                        <Check size={15} />
                      </SelectItemIndicator>
                      {i.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}

          <div className="settingRow">
            <input
              ref={fileRef}
              type="file"
              accept=".mbox,.eml,application/mbox,message/rfc822"
              hidden
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
            <Button
              className="ghost"
              disabled={busy || !session.domains.length}
              onClick={() => fileRef.current?.click()}
            >
              <Upload size={16} />
              {busy ? 'Importing…' : 'Import .mbox or .eml'}
            </Button>
          </div>

          {summary && (
            <p className="hint">
              Imported {summary.imported}, skipped {summary.skipped}.
              {summary.errors.length > 0 && ' ' + summary.errors[0]}
            </p>
          )}
        </>
      )}
    </section>
  )
}
