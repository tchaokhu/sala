// The Rentals list. A Server Component — nothing here is interactive.

import Link from 'next/link'
import { Eye } from 'lucide-react'
import { getRentalStatus, type RentalListRow } from '@/lib/rentals'
import { formatBaht, formatDateThai } from '@/lib/format'
import { RentalStatePill, Tag } from './StatusPill'
import { Bar } from '@/components/Skeleton'
import { TableFrame } from './TableFrame'
import { SortHeader, type SortLinks } from './SortHeader'
import { HEAD_CELL } from './styles'


export function RentalTable({
  rows,
  slug,
  today,
  sort,
  searching = false,
}: {
  rows: RentalListRow[]
  slug: string
  today: string
  sort: SortLinks
  searching?: boolean
}) {
  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-surface p-8 text-center">
        <p className="font-semibold">No Rentals found</p>
        <p className="mt-1 text-sm text-muted">
          {searching ? 'Try another word, clear the search,' : 'Try a different filter,'} or
          <Link
            href={`/o/${slug}/rentals/new`}
            className="ml-1 text-accent underline-offset-4 hover:underline"
          >
            add a Rental
          </Link>
        </p>
      </div>
    )
  }

  return (
    <TableFrame
      minWidth="min-w-[48rem]"
      head={
        <>
          <th scope="col" className={HEAD_CELL}>Property</th>
          <SortHeader label="Tenant" sortKey="tenant" sort={sort} />
          <SortHeader label="Term" sortKey="term" sort={sort} />
          <SortHeader label="Rent/month" sortKey="rent" sort={sort} align="right" />
          <th scope="col" className={HEAD_CELL}>State</th>
          <th scope="col" className={`${HEAD_CELL} text-right`}>Manage</th>
        </>
      }
    >
      {rows.map((row) => {
        const { state, daysLeft } = getRentalStatus(row.endDate, today)
        return (
          <tr
            key={row.id}
            className="h-14 border-b border-border transition-colors last:border-0 hover:bg-bg/60"
          >
            <td className="px-4 py-3 font-medium">{row.propertyTitle}</td>
            <td className="px-4 py-3">
              <span className="block max-w-48 truncate">{row.tenantName}</span>
            </td>
            <td className="tabular whitespace-nowrap px-4 py-3 text-muted">
              {formatDateThai(row.startDate)} – {formatDateThai(row.endDate)}
            </td>
            <td className="tabular whitespace-nowrap px-4 py-3 text-right font-medium">
              {formatBaht(row.monthlyRent)}
            </td>
            <td className="px-4 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <RentalStatePill status={row.status} state={state} daysLeft={daysLeft} />
                {!row.rentTrackedByUs && <Tag>Rent not followed</Tag>}
                {row.status === 'active' && !row.hasContract && (
                  <Tag tone="warn">No contract</Tag>
                )}
              </div>
            </td>
            <td className="px-4 py-3 text-right">
              <Link
                href={`/o/${slug}/rentals/${row.id}`}
                aria-label={`View the Rental of ${row.propertyTitle}`}
                className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted transition-colors hover:text-ink"
              >
                <Eye size={14} aria-hidden />
                View
              </Link>
            </td>
          </tr>
        )
      })}
    </TableFrame>
  )
}

export function RentalTableSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="border-b border-border bg-bg/60 px-4 py-3">
        <Bar className="h-4 w-24" />
      </div>
      <div aria-hidden>
        {Array.from({ length: rows }, (_, i) => (
          <div
            key={i}
            className="flex h-14 items-center gap-4 border-b border-border px-4 last:border-0"
          >
            <Bar className="h-4 flex-1" />
            <Bar className="h-4 w-28" />
            <Bar className="h-4 w-44" />
            <Bar className="h-4 w-20" />
            <Bar className="h-5 w-20 rounded-full" />
            <Bar className="h-4 w-12" />
          </div>
        ))}
      </div>
      <span className="sr-only">Loading the Rentals list</span>
    </div>
  )
}
