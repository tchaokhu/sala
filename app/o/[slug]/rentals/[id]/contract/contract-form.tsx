'use client'

// Check details and Download (ADR 0019). One field per tag the chosen files
// use, plus the record fields a contract needs, grouped by who they describe.
// An empty field the files use is marked, and counted at the top; it can
// still be downloaded — it prints as a dotted line.
//
// The download comes first; only once the files are in hand does
// finishContract save what the ticked boxes say and record the draft. ID and
// account numbers are shown masked until asked for.

import Link from 'next/link'
import { useState } from 'react'
import { CheckCircle2, Download, Eye, FileText } from 'lucide-react'
import { useFeedback } from '@/components/Feedback'
import { BUTTON, Field, INPUT, PRIMARY_BUTTON } from '@/components/form'
import { PANEL } from '@/components/styles'
import { EMPTY_TAG, TENANT_ID_TYPES, TENANT_ID_TYPE_LABELS } from '@/lib/template-tags'
import { maskNumber, type SectionKey } from '@/lib/contract-pack'
import { finishContract } from './actions'

export interface ContractField {
  tag: string
  label: string
  value: string
  /** In at least one chosen file. */
  used: boolean
  /** Kept on the Tenant, Owner or Rental when its Save box is ticked. */
  record: boolean
  masked: boolean
}

const SECTION_TITLES: Record<SectionKey, string> = {
  tenant: 'Tenant',
  owner: 'Owner',
  terms: 'Room and terms',
  other: 'Other fields in the files',
}

const SAVE: Partial<Record<SectionKey, { name: string; label: string }>> = {
  tenant: { name: 'save_tenant', label: 'Save changes to the tenant' },
  owner: { name: 'save_owner', label: 'Save changes to the owner' },
  terms: { name: 'save_rental', label: 'Save the rent due day to the Rental' },
}

function fileNameOf(res: Response, fallback: string): string {
  const m = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') ?? '')
  return m ? decodeURIComponent(m[1]) : fallback
}

export function ContractDetails({
  slug,
  rentalId,
  templates,
  sections,
  problems,
  canSaveTenant,
  canSaveOwner,
  pdfReady,
  chooseHref,
}: {
  slug: string
  rentalId: string
  templates: { id: string; title: string }[]
  sections: { key: SectionKey; fields: ContractField[] }[]
  problems: string[]
  canSaveTenant: boolean
  canSaveOwner: boolean
  pdfReady: boolean
  chooseHref: string
}) {
  const feedback = useFeedback()
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(sections.flatMap((s) => s.fields.map((f) => [f.tag, f.value]))),
  )
  const [pending, setPending] = useState<'docx' | 'pdf' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const missing = sections.flatMap((s) => s.fields).filter((f) => f.used && !values[f.tag]?.trim()).length
  const canSave: Partial<Record<SectionKey, boolean>> = { tenant: canSaveTenant, owner: canSaveOwner, terms: true }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const format = submitter?.value === 'pdf' ? 'pdf' : 'docx'
    const body = new FormData(e.currentTarget)
    body.set('format', format)
    setPending(format)
    setError(null)
    feedback?.begin(format === 'pdf' ? 'Making the PDFs' : 'Filling the documents')
    try {
      const res = await fetch(`/o/${slug}/rentals/${rentalId}/contract/file`, { method: 'POST', body })
      if (!res.ok) {
        setError(await res.text())
        return
      }
      const name = fileNameOf(res, `contract.${format}`)
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = name
      a.click()
      URL.revokeObjectURL(url)

      const result = await finishContract(body)
      if (!result.ok) {
        setError(result.message)
        return
      }
      feedback?.toast({ message: result.message, detail: result.detail })
      setDone(name)
    } catch {
      setError('The download did not finish — check the connection and try again.')
    } finally {
      setPending(null)
      feedback?.end()
    }
  }

  if (done) {
    return (
      <section className={`flex flex-col gap-3 ${PANEL}`}>
        <h2 className="flex items-center gap-2 font-semibold">
          <CheckCircle2 size={18} className="text-ok" aria-hidden />
          Documents made
        </h2>
        <p className="text-sm">
          <span className="font-medium">{done}</span> is in your downloads.
        </p>
        <p className="text-sm text-muted">
          Print it and have everyone sign by hand. Then upload the signed contract under Documents on the Rental,
          and the Rental shows it as signed.
        </p>
        <div>
          <Link href={`/o/${slug}/rentals/${rentalId}`} className={PRIMARY_BUTTON}>
            Back to the Rental
          </Link>
        </div>
      </section>
    )
  }

  const busy = pending !== null
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="rental_id" value={rentalId} />
      {templates.map((t) => (
        <input key={t.id} type="hidden" name="template" value={t.id} />
      ))}

      <section className={`flex flex-col gap-2 ${PANEL}`}>
        <h2 className="font-semibold">Check details</h2>
        <p className="text-sm text-muted">
          Making {templates.map((t) => t.title).join(', ')}.{' '}
          <Link href={chooseHref} className="text-accent underline-offset-4 hover:underline">
            Choose other documents
          </Link>
        </p>
        {missing > 0 && (
          <p role="status" className="rounded-lg border border-hold/50 px-3 py-2 text-sm text-hold">
            {missing} {missing === 1 ? 'field is' : 'fields are'} empty. You can still download; empty fields print as{' '}
            <span className="font-mono">{EMPTY_TAG}</span>
          </p>
        )}
        {problems.map((p) => (
          <p key={p} className="text-sm text-warn">
            {p}
          </p>
        ))}
      </section>

      {sections
        .filter((s) => s.fields.length > 0)
        .map((s) => {
          const save = SAVE[s.key]
          const saveable = save && canSave[s.key] && s.fields.some((f) => f.record)
          return (
            <section key={s.key} className={`flex flex-col gap-4 ${PANEL}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">{SECTION_TITLES[s.key]}</h2>
                {save && s.fields.some((f) => f.record) && (
                  <label className={`flex items-center gap-2 text-sm ${saveable ? '' : 'text-muted'}`}>
                    <input type="checkbox" name={save.name} defaultChecked={saveable} disabled={!saveable || busy} />
                    {saveable ? save.label : s.key === 'owner' ? 'No Owner on the Property to save to' : 'No Tenant record to save to'}
                  </label>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {s.fields.map((f) => (
                  <ContractInput
                    key={f.tag}
                    field={f}
                    value={values[f.tag] ?? ''}
                    disabled={busy}
                    onChange={(v) => setValues((old) => ({ ...old, [f.tag]: v }))}
                  />
                ))}
              </div>
            </section>
          )
        })}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" value="docx" disabled={busy} className={`${PRIMARY_BUTTON} inline-flex items-center gap-1.5`}>
          <Download size={14} aria-hidden />
          {pending === 'docx' ? 'Making…' : 'Make documents'}
        </button>
        <button type="submit" value="pdf" disabled={busy || !pdfReady} className={`${BUTTON} inline-flex items-center gap-1.5`}>
          <FileText size={14} aria-hidden />
          {pending === 'pdf' ? 'Making the PDFs…' : 'Make as PDF'}
        </button>
        {!pdfReady && <span className="text-xs text-muted">PDF is not set up on this server yet — Word only.</span>}
        {error && (
          <p role="status" className="text-sm text-warn">
            {error}
          </p>
        )}
      </div>
    </form>
  )
}

function ContractInput({
  field,
  value,
  disabled,
  onChange,
}: {
  field: ContractField
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const [shown, setShown] = useState(!field.masked || !value)
  const empty = field.used && !value.trim()
  const border = empty ? 'border-hold' : ''
  const name = `t.${field.tag}`

  if (field.tag === 'tenant_id_type') {
    return (
      <Field label={field.label} hint={`{${field.tag}}`}>
        <select name={name} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${INPUT} ${border}`}>
          <option value="">Not on file</option>
          {TENANT_ID_TYPES.map((t) => (
            <option key={t} value={t}>
              {TENANT_ID_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>
    )
  }

  if (!shown) {
    return (
      <Field
        label={field.label}
        hint={`{${field.tag}}`}
        action={
          <button type="button" onClick={() => setShown(true)} className="inline-flex items-center gap-1 text-xs text-accent">
            <Eye size={12} aria-hidden />
            Show
          </button>
        }
      >
        <input type="hidden" name={name} value={value} />
        <input readOnly value={maskNumber(value)} aria-label={`${field.label}, hidden`} className={`${INPUT} tabular text-muted`} />
      </Field>
    )
  }

  return (
    <Field label={field.label} hint={`{${field.tag}}`}>
      <input
        name={name}
        value={value}
        maxLength={500}
        autoComplete="off"
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT} ${border} ${field.masked ? 'tabular' : ''}`}
      />
    </Field>
  )
}
