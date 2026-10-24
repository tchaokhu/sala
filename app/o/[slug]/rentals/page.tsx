// The Rental list: the counts from one aggregate (org_rental_counts), then a
// bounded keyset page. Filter, search, sort and cursor live in the URL, as on
// Properties.

import Link from 'next/link'
import { ChevronRight, ChevronsLeft, Plus } from 'lucide-react'
import { requireMember } from '@/lib/supabase-server'
import { todayBangkok } from '@/lib/dates'
import {
  getRentalCounts,
  isRentalFilter,
  listRentals,
  RENTAL_SORT_KEYS,
  RENTALS_PAGE_SIZE,
  type RentalCounts,
  type RentalFilter,
} from '@/lib/rentals'
import { listHref, parseSort } from '@/lib/list-sort'
import { searchTerm } from '@/lib/search'
import { PageHeader } from '@/components/PageHeader'
import { FilterChip, PagerLink } from '@/components/ListControls'
import { SearchForm } from '@/components/SearchForm'
import { RentalTable } from '@/components/RentalTable'

const CHIPS: { filter: RentalFilter; label: string; count: keyof RentalCounts; tone?: 'warn' }[] = [
  { filter: 'active', label: 'Active', count: 'active' },
  { filter: 'ending_this_month', label: 'Ending this month', count: 'endingThisMonth' },
  { filter: 'past_end_date', label: 'Past end date', count: 'pastEndDate', tone: 'warn' },
  { filter: 'ended', label: 'Ended', count: 'ended' },
  { filter: 'no_contract', label: 'No contract', count: 'noContract', tone: 'warn' },
]

export default async function RentalsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ filter?: string; cursor?: string; q?: string; sort?: string }>
}) {
  const { slug } = await params
  const { filter: rawFilter, cursor, q, sort: rawSort } = await searchParams
  const filter: RentalFilter | null = isRentalFilter(rawFilter) ? rawFilter : null
  const search = searchTerm(q)
  const sort = parseSort(rawSort, RENTAL_SORT_KEYS)

  const org = await requireMember(slug)
  // One "today" for the counts, the filter and every row's pill, so a chip's
  // number and the rows under it cannot straddle midnight.
  const today = todayBangkok()

  const [counts, page] = await Promise.all([
    getRentalCounts(org.id, today),
    listRentals(org.id, { filter, search, sort, cursor, today }),
  ])

  const base = `/o/${slug}/rentals`
  const list = { filter: filter ?? undefined, q: search, sort: sort ? rawSort : undefined }
  const link = (f: RentalFilter | null = null) => listHref(base, list, { filter: f ?? undefined })

  // Every Rental is active or ended; `cancelled` is never written (TASK
  // decision 8). A room let by another agent is not a Rental (ADR 0016).
  const total = counts.active + counts.ended
  const matching = filter ? counts[CHIPS.find((c) => c.filter === filter)!.count] : total
  const showing = page.rows.length

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Rentals"
        summary={
          <>
            <span className="tabular mr-1 font-semibold text-ink">{counts.active}</span> active
          </>
        }
        actions={
          <Link
            href={`${base}/new`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-accent bg-accent px-3 py-2 text-sm font-medium text-on-accent transition-opacity hover:opacity-90"
          >
            <Plus size={16} aria-hidden />
            Add Rental
          </Link>
        }
      />

      <nav aria-label="Filter Rentals" className="flex flex-wrap gap-2">
        <FilterChip href={link()} active={filter === null} label="All" count={total} />
        {CHIPS.map((c) => (
          <FilterChip
            key={c.filter}
            href={link(c.filter)}
            active={filter === c.filter}
            label={c.label}
            count={counts[c.count]}
            tone={c.tone}
          />
        ))}
      </nav>

      <SearchForm base={base} params={list} placeholder="Search by Tenant, Property or room" />

      <RentalTable
        rows={page.rows}
        slug={slug}
        today={today}
        sort={{ base, params: list, current: sort }}
        searching={Boolean(search)}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
        <span>
          {showing > 0 ? (
            <>
              Showing <span className="tabular font-semibold text-ink">{showing}</span>
              {/* The chip counts know nothing of the search. */}
              {!search && (
                <>
                  {' '}
                  of <span className="tabular font-semibold text-ink">{matching}</span>
                </>
              )}
            </>
          ) : (
            'Nothing to show'
          )}
        </span>
        <div className="flex items-center gap-2">
          <PagerLink href={listHref(base, list)} disabled={!cursor} icon={ChevronsLeft} label="First page" />
          <PagerLink
            href={listHref(base, list, { cursor: page.nextCursor })}
            disabled={!page.nextCursor}
            icon={ChevronRight}
            iconSide="right"
            label={`Next ${RENTALS_PAGE_SIZE}`}
          />
        </div>
      </div>
    </div>
  )
}
