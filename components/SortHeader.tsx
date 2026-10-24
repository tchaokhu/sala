// A sortable column header: a link, because the sort is a location like the
// filter and the cursor (lib/list-sort.ts). The arrow is the state's form, not
// just its colour — the sorted column shows which way, the others a faint
// double arrow that says they can be.

import Link from 'next/link'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { listHref, nextSort, type ListParams, type SortState } from '@/lib/list-sort'
import { HEAD_CELL } from './styles'

/** Where a table's header links go: the page, its other parameters, and which
 *  parameter is this table's sort. */
export interface SortLinks {
  base: string
  params: ListParams
  current: SortState | null
  /** `sort` unless the page has two tables. */
  param?: string
}

export function SortHeader({
  label,
  sortKey,
  sort,
  align = 'left',
}: {
  label: string
  sortKey: string
  sort: SortLinks
  align?: 'left' | 'right'
}) {
  const dir = sort.current?.key === sortKey ? sort.current.dir : null
  const Icon = dir === 'asc' ? ArrowUp : dir === 'desc' ? ArrowDown : ArrowUpDown
  const href = listHref(sort.base, sort.params, { [sort.param ?? 'sort']: nextSort(sort.current, sortKey) })

  return (
    <th
      scope="col"
      aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
      className={`${HEAD_CELL} ${align === 'right' ? 'text-right' : ''}`}
    >
      <Link
        href={href}
        scroll={false}
        className={
          'inline-flex items-center gap-1 transition-colors hover:text-ink ' +
          (align === 'right' ? 'flex-row-reverse ' : '') +
          (dir ? 'text-ink' : '')
        }
      >
        {label}
        <Icon size={12} aria-hidden className={dir ? '' : 'opacity-40'} />
      </Link>
    </th>
  )
}
