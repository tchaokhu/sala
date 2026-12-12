// One Rental: its facts, its Payments with Settle / Correct on each, its
// Documents, and the transitions it can still take.

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { FileSignature, Home } from 'lucide-react'
import { requireMember } from '@/lib/supabase-server'
import { todayBangkok } from '@/lib/dates'
import { formatBaht, formatDateThai } from '@/lib/format'
import { getPaymentStatus, outstanding } from '@/lib/payments'
import { getRental, getRentalStatus, listPaymentsForRental, RENTAL_PAYMENT_SORT_KEYS } from '@/lib/rentals'
import {
  DOCUMENT_SORT_KEYS,
  listRentalDocuments,
  signedDocumentUrls,
  type RentalDocument,
} from '@/lib/rental-documents'
import { parseSort } from '@/lib/list-sort'
import { BackLink } from '@/components/BackLink'
import { Fact } from '@/components/Fact'
import { PageHeader } from '@/components/PageHeader'
import { BUTTON, HEAD_CELL, PANEL, PRIMARY_BUTTON } from '@/components/styles'
import { listContractDrafts, type ContractDraft } from '@/lib/contract-drafts'
import { PaymentSettle } from '@/components/PaymentSettle'
import { PAYMENT_TYPE_LABELS, PaymentStatusPill, RentalStatePill, Tag } from '@/components/StatusPill'
import { RentalManage } from './rental-forms'
import { RentalDocuments, type ShownDocument } from './document-forms'
import { TableFrame } from '@/components/TableFrame'
import { SortHeader, type SortLinks } from '@/components/SortHeader'

const bangkokDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' })

export default async function RentalPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>
  /** Two tables, so two sort parameters: Payments and Documents. */
  searchParams: Promise<{ psort?: string; dsort?: string }>
}) {
  const { slug, id } = await params
  const { psort: rawPsort, dsort: rawDsort } = await searchParams
  const paymentSort = parseSort(rawPsort, RENTAL_PAYMENT_SORT_KEYS)
  const documentSort = parseSort(rawDsort, DOCUMENT_SORT_KEYS)
  const org = await requireMember(slug)

  const [rental, { payments, capped }, documents, drafts] = await Promise.all([
    getRental(org.id, id),
    listPaymentsForRental(org.id, id, paymentSort),
    listRentalDocuments(org.id, id, documentSort),
    listContractDrafts(org.id, id),
  ])
  if (!rental) notFound()

  const urls = await signedDocumentUrls([...documents.own, ...documents.earlier])
  // storagePath stays on the server: the id is all Delete needs.
  const shown = (d: RentalDocument): ShownDocument => ({
    id: d.id,
    kind: d.kind,
    fileName: d.fileName,
    sizeBytes: d.sizeBytes,
    addedOn: bangkokDate.format(new Date(d.createdAt)),
    url: urls[d.storagePath]?.url ?? null,
    downloadUrl: urls[d.storagePath]?.downloadUrl ?? null,
  })

  const base = `/o/${slug}/rentals/${id}`
  const sortParams = {
    psort: paymentSort ? rawPsort : undefined,
    dsort: documentSort ? rawDsort : undefined,
  }

  const today = todayBangkok()
  const { state, daysLeft } = getRentalStatus(rental.endDate, today)
  const anySettled = payments.some((p) => p.settled_date !== null || (p.settled_amount ?? 0) > 0)
  // A capped list cannot prove nothing further down is settled, so no offer.
  const deletable = !anySettled && rental.documentCount === 0 && !capped

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <BackLink href={`/o/${slug}/rentals`}>Back to the Rentals list</BackLink>
        <PageHeader
          title={rental.propertyTitle}
          summary={
            <span className="flex items-center gap-1.5">
              <RentalStatePill status={rental.status} state={state} daysLeft={daysLeft} />
              {!rental.rentTrackedByUs && <Tag>Rent not followed</Tag>}
            </span>
          }
          actions={
            <>
              <Link
                href={`/o/${slug}/rentals/${rental.id}/contract`}
                className={`${PRIMARY_BUTTON} inline-flex items-center gap-1.5`}
              >
                <FileSignature size={14} aria-hidden />
                Make contract
              </Link>
              <Link
                href={`/o/${slug}/properties/${rental.propertyId}`}
                className={`${BUTTON} inline-flex items-center gap-1.5`}
              >
                <Home size={14} aria-hidden />
                View the Property
              </Link>
            </>
          }
        />
      </div>

      <section className={`grid gap-4 sm:grid-cols-2 lg:grid-cols-4 ${PANEL}`}>
        <Fact label="Tenant" value={rental.tenantName} />
        <Fact label="Phone" value={rental.tenantPhone ?? '—'} tabular />
        <Fact
          label="Term"
          value={`${formatDateThai(rental.startDate)} – ${formatDateThai(rental.endDate)}`}
          tabular
        />
        <Fact
          label="Rent/month"
          value={formatBaht(rental.monthlyRent)}
          tabular
        />
        <Fact label="Deposit" value={formatBaht(rental.deposit)} tabular />
        <Fact
          label="Commission"
          value={rental.rentedByUs ? formatBaht(rental.commission) : '—'}
          tabular
        />
        <Fact label="Let by" value={rental.rentedByUs ? 'Us' : 'Another agent'} />
        <Fact label="Rent" value={rental.rentTrackedByUs ? 'Followed by us' : 'Not followed'} />
        {rental.status !== 'active' && (
          <>
            <Fact
              label="Ended on"
              value={rental.endedAt ? formatDateThai(bangkokDate.format(new Date(rental.endedAt))) : '—'}
              tabular
            />
            <div className="flex flex-col gap-1 sm:col-span-1 lg:col-span-3">
              <span className="text-xs text-muted">Reason</span>
              <span className="font-medium whitespace-pre-wrap">{rental.endedReason ?? '—'}</span>
            </div>
          </>
        )}
      </section>

      <ContractPanel
        slug={slug}
        rentalId={rental.id}
        signed={documents.own.some((d) => d.kind === 'contract')}
        drafts={drafts}
      />

      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">
          Payments <span className="tabular ml-1 text-sm font-normal text-muted">{payments.length}</span>
        </h2>
        {payments.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border bg-surface p-6 text-center text-sm text-muted">
            No Payments on this Rental — the rent is not followed and there is no Deposit or Commission
          </p>
        ) : (
          <PaymentsTable
            slug={slug}
            payments={payments}
            today={today}
            // The schedule reads by due date until a header says otherwise.
            sort={{ base, params: sortParams, current: paymentSort ?? { key: 'due', dir: 'asc' }, param: 'psort' }}
          />
        )}
        {capped && (
          <p className="text-xs text-warn">
            Showing the first {payments.length} Payments — this Rental has more, which usually means
            its term was entered wrong. Delete it and enter it again if nothing is settled.
          </p>
        )}
      </section>

      <RentalDocuments
        sort={{ base, params: sortParams, current: documentSort, param: 'dsort' }}
        slug={slug}
        rentalId={rental.id}
        own={documents.own.map(shown)}
        earlier={documents.earlier.map((d) => ({
          ...shown(d),
          rentalId: d.rentalId,
          rentalStartDate: d.rentalStartDate,
          rentalEndDate: d.rentalEndDate,
        }))}
        capped={documents.capped}
      />

      <RentalManage
        slug={slug}
        rental={{
          id: rental.id,
          status: rental.status,
          startDate: rental.startDate,
          endDate: rental.endDate,
          monthlyRent: rental.monthlyRent,
          deposit: rental.deposit,
          commission: rental.commission,
          rentedByUs: rental.rentedByUs,
          rentTrackedByUs: rental.rentTrackedByUs,
        }}
        payments={payments.map((p) => ({ due_date: p.due_date, settled_date: p.settled_date }))}
        today={today}
        deletable={deletable}
      />
    </div>
  )
}


function PaymentsTable({
  slug,
  payments,
  today,
  sort,
}: {
  slug: string
  payments: Awaited<ReturnType<typeof listPaymentsForRental>>['payments']
  today: string
  sort: SortLinks
}) {
  return (
    <TableFrame
      minWidth="min-w-[52rem]"
      head={
        <>
          <SortHeader label="Type" sortKey="type" sort={sort} />
          <SortHeader label="Due" sortKey="due" sort={sort} />
          <SortHeader label="Amount" sortKey="amount" sort={sort} align="right" />
          <SortHeader label="Outstanding" sortKey="outstanding" sort={sort} align="right" />
          <th scope="col" className={HEAD_CELL}>Status</th>
          <SortHeader label="Settled" sortKey="settled" sort={sort} />
          <th scope="col" className={`${HEAD_CELL} text-right`}>Manage</th>
        </>
      }
    >
      {payments.map((p) => {
        const left = outstanding(p)
        return (
          <tr key={p.id} className="h-12 border-b border-border last:border-0">
            <td className="px-4 py-2">{PAYMENT_TYPE_LABELS[p.type]}</td>
            <td className="tabular whitespace-nowrap px-4 py-2 text-muted">{formatDateThai(p.due_date)}</td>
            <td className="tabular whitespace-nowrap px-4 py-2 text-right font-medium">
              {formatBaht(p.amount)}
            </td>
            <td className="tabular whitespace-nowrap px-4 py-2 text-right">
              {left > 0 ? formatBaht(left) : <span className="text-muted">—</span>}
            </td>
            <td className="px-4 py-2">
              <PaymentStatusPill status={getPaymentStatus(p, today)} />
            </td>
            <td className="tabular whitespace-nowrap px-4 py-2 text-muted">
              {p.settled_date
                ? `${formatDateThai(p.settled_date)} · ${formatBaht(p.settled_amount)}`
                : '—'}
            </td>
            <td className="px-4 py-2 text-right">
              <PaymentSettle
                slug={slug}
                payment={{
                  id: p.id,
                  amount: p.amount,
                  settled_amount: p.settled_amount,
                  settled_date: p.settled_date,
                  method: p.method,
                  note: p.note,
                  outstanding: left,
                }}
                today={today}
                title={`${PAYMENT_TYPE_LABELS[p.type]} due ${formatDateThai(p.due_date)}`}
              />
            </td>
          </tr>
        )
      })}
    </TableFrame>
  )
}


/** Where the contract stands (ADR 0019): signed once a contract Document is
 *  uploaded, drafted once Make contract has been used, not drafted before. */
function ContractPanel({
  slug,
  rentalId,
  signed,
  drafts,
}: {
  slug: string
  rentalId: string
  signed: boolean
  drafts: ContractDraft[]
}) {
  const latest = new Map<string, ContractDraft>()
  for (const d of drafts) if (!latest.has(d.templateTitle)) latest.set(d.templateTitle, d)
  return (
    <section className={`flex flex-col gap-3 ${PANEL}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Contract</h2>
        {signed ? (
          <Tag>Signed</Tag>
        ) : drafts.length > 0 ? (
          <Tag tone="warn">Drafted, awaiting signature</Tag>
        ) : (
          <Tag>Not drafted</Tag>
        )}
      </div>
      {latest.size > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {[...latest.values()].map((d) => (
            <li key={d.id} className="flex flex-wrap gap-x-2">
              <span className="font-medium">{d.templateTitle}</span>
              <span className="tabular text-muted">made {formatDateThai(bangkokDate.format(new Date(d.madeAt)))}</span>
              {d.templateId && (
                <Link
                  href={`/o/${slug}/templates/${d.templateId}/fill?rental=${rentalId}`}
                  className="text-accent underline-offset-4 hover:underline"
                >
                  Fill again
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">
          Make contract fills the lease and the other documents from this Rental, its Tenant and Owner.
        </p>
      )}
      {!signed && drafts.length > 0 && (
        <p className="text-xs text-muted">Once it is signed, upload it under Documents as a Contract.</p>
      )}
    </section>
  )
}
