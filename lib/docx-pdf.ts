// Word to PDF through Gotenberg (ADR 0017), when GOTENBERG_URL is set. Both
// download routes use it. The file is sent and nothing about it is logged
// here; the caller logs by id.

import 'server-only'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export function pdfReady(): boolean {
  return Boolean(process.env.GOTENBERG_URL)
}

/** Throws when the converter is missing or does not answer. */
export async function docxToPdf(body: Uint8Array): Promise<Uint8Array> {
  const gotenberg = process.env.GOTENBERG_URL
  if (!gotenberg) throw new Error('GOTENBERG_URL is not set')
  const upload = new FormData()
  upload.append('files', new Blob([body as BlobPart], { type: DOCX }), 'document.docx')
  const res = await fetch(`${gotenberg}/forms/libreoffice/convert`, { method: 'POST', body: upload })
  if (!res.ok) throw new Error(`Gotenberg answered ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}
