import type { Mail } from './mail'
import { SHOP } from './mail'

const latin = (s: string) => Buffer.from(s, 'latin1')

/** A one-page PDF with a line of text per entry. */
export function pdf(lines: string[]) {
  const esc = (s: string) => s.replace(/[\\()]/g, '\\$&')
  const stream = `BT /F1 12 Tf 60 780 Td 20 TL\n${lines.map((l) => `(${esc(l)}) Tj T*`).join('\n')}\nET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${latin(stream).length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]
  let out = '%PDF-1.4\n'
  const at = objects.map((o, i) => {
    const offset = latin(out).length
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
    return offset
  })
  const xref = latin(out).length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return latin(out)
}

/** Reads the text back out of a PDF made by `pdf`. */
export const readPdf = (bytes: Uint8Array) =>
  [...Buffer.from(bytes).toString('latin1').matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).join('\n')

const word = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?utf-8?B?${Buffer.from(s).toString('base64')}?=`)
const wrap = (b: Buffer) => b.toString('base64').replace(/.{76}/g, '$&\r\n')

export function mime(m: Mail, at: number) {
  const b = 'part-' + m.id
  const ok = m.auth === false ? 'fail' : 'pass'
  return new Uint8Array(
    Buffer.from(
      [
        ...(m.sent ? [] : [`Authentication-Results: mx.cloudflare.net; dkim=${ok}; spf=${ok}; dmarc=${ok}`]),
        `From: "${word(m.name)}" <${m.from}>`,
        `To: <${m.to ?? SHOP}>`,
        `Subject: ${word(m.subject)}`,
        `Date: ${new Date(at).toUTCString()}`,
        `Message-ID: <${m.id}@mail.example>`,
        ...(m.re ? [`In-Reply-To: <${m.re}@mail.example>`, `References: <${m.re}@mail.example>`] : []),
        ...Object.entries(m.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${b}"`,
        '',
        `--${b}`,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        wrap(Buffer.from(m.text)),
        ...(m.pdf ? [`--${b}`, `Content-Type: application/pdf; name="${m.pdf.name}"`, `Content-Disposition: attachment; filename="${m.pdf.name}"`, 'Content-Transfer-Encoding: base64', '', wrap(pdf(m.pdf.lines))] : []),
        `--${b}--`,
        '',
      ].join('\r\n'),
    ),
  )
}
