// Make contract's download (ADR 0019): every chosen template filled from the
// same values — one Word or PDF file, or a .zip when there are several. A
// Route Handler, like the single-template one (ADR 0017), because it writes
// nothing and answers with a file. Saving the values back and recording the
// draft is finishContract's, after the download.
//
// The values carry ID and bank numbers: no log line includes them or the
// templates' text. Failures are logged by template id.

import PizZip from 'pizzip'
import { requireMember } from '@/lib/supabase-server'
import { cleanText } from '@/lib/validate'
import { fillTemplate, readTemplateTags } from '@/lib/docx-template'
import { getTemplateFile } from '@/lib/template-source'
import { docxToPdf, pdfReady } from '@/lib/docx-pdf'
import { MAX_CONTRACT_TEMPLATES, idTypeWords, safeFileName } from '@/lib/contract-pack'

const MAX_VALUE = 500
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function refuse(message: string, status: number) {
  return new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}

function attachment(body: Uint8Array, type: string, name: string, ext: string) {
  return new Response(body as BodyInit, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="contract.${ext}"; filename*=UTF-8''${encodeURIComponent(`${name}.${ext}`)}`,
      'Cache-Control': 'no-store',
    },
  })
}

/** Fields: `format` (`docx` or `pdf`), `template` per template, `t.<tag>`
 *  per field. `t.tenant_id_type` is the ID type's key; it prints as words. */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug } = await params
  const org = await requireMember(slug)
  const form = await request.formData()
  const format = form.get('format') === 'pdf' ? 'pdf' : 'docx'
  if (format === 'pdf' && !pdfReady()) {
    return refuse('PDF is not set up on this server yet. Download the Word files and save them as PDF from Word.', 503)
  }

  const ids = [...new Set(form.getAll('template').map((v) => cleanText(v, 40)).filter(Boolean))]
  if (ids.length === 0) return refuse('Choose at least one document first.', 400)
  if (ids.length > MAX_CONTRACT_TEMPLATES) return refuse(`Choose up to ${MAX_CONTRACT_TEMPLATES} documents at a time.`, 400)

  const values: Record<string, string> = {}
  for (const [key, raw] of form.entries()) {
    if (!key.startsWith('t.')) continue
    const value = cleanText(raw, MAX_VALUE)
    if (value) values[key.slice(2)] = value
  }
  const idType = values.tenant_id_type && idTypeWords(values.tenant_id_type)
  if (idType) {
    values.tenant_id_type = idType.th
    values.tenant_id_type_en = idType.en
  }

  const made: { title: string; body: Uint8Array }[] = []
  for (const id of ids) {
    const template = await getTemplateFile(org.id, id).catch((err) => {
      console.error(`[contracts] template ${id} could not be read:`, (err as Error).name)
      return undefined
    })
    if (template === undefined) return refuse('A template could not be read. Try again in a moment.', 502)
    if (template === null) return refuse('A template was not found, or is not a Word file. Go back and choose again.', 404)

    const read = readTemplateTags(template.bytes)
    if (!read.ok) return refuse(`${template.title}: ${read.message}`, 422)
    const own: Record<string, string> = {}
    for (const tag of read.tags) if (values[tag]) own[tag] = values[tag]

    let body: Uint8Array
    try {
      body = fillTemplate(template.bytes, own)
    } catch (err) {
      console.error(`[contracts] template ${id} could not be filled:`, (err as Error).name)
      return refuse(`${template.title} could not be filled. Check its tags in Word and upload it again.`, 422)
    }
    if (format === 'pdf') {
      try {
        body = await docxToPdf(body)
      } catch (err) {
        console.error(`[contracts] template ${id} could not be converted to PDF:`, (err as Error).message)
        return refuse('The PDF could not be made — the converter is not answering. Download the Word files instead, or try again.', 502)
      }
    }
    made.push({ title: template.title, body })
  }

  // Named after the templates and the room, never the Tenant.
  const room = values.room_number
  if (made.length === 1) {
    return attachment(made[0].body, format === 'pdf' ? 'application/pdf' : DOCX, safeFileName(made[0].title, room), format)
  }
  const zip = new PizZip()
  const used = new Set<string>()
  for (const m of made) {
    let name = `${safeFileName(m.title, room)}.${format}`
    for (let n = 2; used.has(name); n++) name = `${safeFileName(m.title, room, `(${n})`)}.${format}`
    used.add(name)
    zip.file(name, m.body)
  }
  const body = zip.generate({ type: 'uint8array', compression: 'DEFLATE' })
  return attachment(body, 'application/zip', safeFileName('Contract', room), 'zip')
}
