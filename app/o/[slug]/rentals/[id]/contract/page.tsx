// Make contract (ADR 0019): choose the documents, check the details, download.
// Two steps in the URL — no `t` is Choose, `t` names the chosen templates and
// is Check details — so Back in the browser goes back a step. The values come
// from the Rental's records and the files' own tags; nothing is saved until
// the download is made and a Save box was left ticked.

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireMember } from '@/lib/supabase-server'
import { todayBangkok } from '@/lib/dates'
import { readTemplateTags } from '@/lib/docx-template'
import { factsFromRental, getTemplateFile } from '@/lib/template-source'
import { listContractTemplates } from '@/lib/contract-drafts'
import { tagLabel, tagValues } from '@/lib/template-tags'
import {
  CONTRACT_KIND_LABELS,
  MASKED_TAGS,
  MAX_CONTRACT_TEMPLATES,
  isForeignTenant,
  layoutFields,
  orderTemplates,
  preselectTemplates,
  type SectionKey,
} from '@/lib/contract-pack'
import { pdfReady } from '@/lib/docx-pdf'
import { cleanText } from '@/lib/validate'
import { BackLink } from '@/components/BackLink'
import { PageHeader } from '@/components/PageHeader'
import { PANEL, PRIMARY_BUTTON } from '@/components/styles'
import { Tag } from '@/components/StatusPill'
import { ContractDetails, type ContractField } from './contract-form'

export default async function MakeContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>
  searchParams: Promise<{ t?: string | string[] }>
}) {
  const [{ slug, id }, query] = await Promise.all([params, searchParams])
  const org = await requireMember(slug)

  const [facts, all] = await Promise.all([factsFromRental(org.id, id), listContractTemplates(org.id)])
  if (!facts) notFound()

  const templates = orderTemplates(all)
  const known = new Set(templates.map((t) => t.id))
  const chosenIds = [query.t ?? []]
    .flat()
    .flatMap((v) => v.split(','))
    .map((v) => cleanText(v, 40))
    .filter((v) => known.has(v))
    .slice(0, MAX_CONTRACT_TEMPLATES)

  const foreign = isForeignTenant(facts.tenant)
  const rentalHref = `/o/${slug}/rentals/${id}`
  const title = facts.property?.title ?? 'Rental'

  const header = (
    <div className="flex flex-col gap-3">
      <BackLink href={rentalHref}>Back to the Rental</BackLink>
      <PageHeader title="Make contract" summary={<span>{title} · {facts.tenant?.name ?? 'No Tenant'}</span>} />
      <Steps current={chosenIds.length ? 2 : 1} />
    </div>
  )

  if (chosenIds.length === 0) {
    const ticked = new Set(preselectTemplates(templates, foreign))
    return (
      <div className="flex flex-col gap-6">
        {header}
        {templates.length === 0 ? (
          <p className={`text-sm text-muted ${PANEL}`}>
            There are no Word templates yet. Add the contract files on{' '}
            <Link href={`/o/${slug}/templates`} className="text-accent underline-offset-4 hover:underline">
              Document Templates
            </Link>
            , then come back.
          </p>
        ) : (
          <form method="get" className={`flex flex-col gap-4 ${PANEL}`}>
            <div>
              <h2 className="font-semibold">Choose the documents</h2>
              <p className="mt-1 text-sm text-muted">
                {ticked.size === 0
                  ? 'Tick the documents to make. Set a template as the default lease on Document Templates and Sala ticks it for you.'
                  : foreign
                    ? 'The tenant is not Thai, so Sala picked the bilingual lease. Change it if that is wrong.'
                    : 'Sala picked the Thai lease — nothing on file says the tenant is foreign. Change it if that is wrong.'}
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {templates.map((t) => (
                <label
                  key={t.id}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[:checked]:border-accent"
                >
                  <input type="checkbox" name="t" value={t.id} defaultChecked={ticked.has(t.id)} className="mt-1" />
                  <span className="flex flex-col gap-1">
                    <span className="font-medium">{t.title}</span>
                    <span className="text-xs text-muted">{t.fileName}</span>
                    {t.contractKind && <Tag>{CONTRACT_KIND_LABELS[t.contractKind]}</Tag>}
                  </span>
                </label>
              ))}
            </div>
            <div>
              <button type="submit" className={PRIMARY_BUTTON}>
                Next: check details
              </button>
            </div>
          </form>
        )}
      </div>
    )
  }

  // Check details: the tags of every chosen file, in their order.
  const files = await Promise.all(chosenIds.map((t) => getTemplateFile(org.id, t)))
  const problems: string[] = []
  const fileTags: string[] = []
  const chosen: { id: string; title: string }[] = []
  for (const f of files) {
    if (!f) continue
    chosen.push({ id: f.id, title: f.title })
    const read = readTemplateTags(f.bytes)
    if (!read.ok) problems.push(`${f.title}: ${read.message}`)
    else {
      if (read.tags.length === 0) problems.push(`${f.title} has no tags yet, so it downloads as it is.`)
      for (const tag of read.tags) if (!fileTags.includes(tag)) fileTags.push(tag)
    }
  }
  if (chosen.length === 0) notFound()

  const laid = layoutFields(fileTags)
  const shownTags = Object.values(laid).flat().map((f) => f.tag)
  const values = tagValues(shownTags, { today: todayBangkok(), orgName: org.name, ...facts })
  // The form posts the ID type's key; the download turns it into words.
  values.tenant_id_type = facts.tenant?.idType ?? ''
  // Typed as the day number, as the record keeps it.
  values.rent_due_day = facts.rental?.rentDueDay ? String(facts.rental.rentDueDay) : ''

  const sections = (Object.keys(laid) as SectionKey[]).map((key) => ({
    key,
    fields: laid[key].map(
      (f): ContractField => ({
        tag: f.tag,
        label: tagLabel(f.tag),
        value: values[f.tag] ?? '',
        used: f.used,
        record: f.record,
        masked: MASKED_TAGS.has(f.tag),
      }),
    ),
  }))

  return (
    <div className="flex flex-col gap-6">
      {header}
      <ContractDetails
        slug={slug}
        rentalId={id}
        templates={chosen}
        sections={sections}
        problems={problems}
        canSaveTenant={Boolean(facts.tenantId)}
        canSaveOwner={Boolean(facts.ownerId)}
        pdfReady={pdfReady()}
        chooseHref={`/o/${slug}/rentals/${id}/contract`}
      />
    </div>
  )
}

function Steps({ current }: { current: 1 | 2 }) {
  const steps = ['Choose documents', 'Check details', 'Download']
  return (
    <ol className="flex flex-wrap gap-2 text-xs">
      {steps.map((s, i) => (
        <li
          key={s}
          className={`rounded-full border px-2.5 py-1 ${i + 1 === current ? 'border-accent text-ink' : 'border-border text-muted'}`}
        >
          {i + 1}. {s}
        </li>
      ))}
    </ol>
  )
}
