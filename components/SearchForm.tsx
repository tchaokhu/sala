// The search box every list page draws above its table. A form, not a
// controlled input: the search term is a location. The page's other
// parameters — filter, sort — ride along as hidden fields, so searching keeps
// them; the cursor never does, since a new search starts at the first page.

import Link from 'next/link'
import { Search } from 'lucide-react'
import { listHref, type ListParams } from '@/lib/list-sort'
import { SEARCH_INPUT } from './styles'

export function SearchForm({
  base,
  params,
  placeholder,
}: {
  base: string
  /** The page's parameters as they stand, `q` among them. */
  params: ListParams
  placeholder: string
}) {
  const q = (params.q ?? '').trim()
  const keep = Object.entries(params).filter(
    (e): e is [string, string] => Boolean(e[1]) && e[0] !== 'q' && e[0] !== 'cursor',
  )

  return (
    // min-h-10 is the loaders' search bar, so nothing moves when the page lands.
    <form action={base} className="flex min-h-10 flex-wrap items-center gap-2">
      {keep.map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div className="relative flex-1 sm:max-w-xs">
        <Search
          size={16}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
        />
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder={placeholder}
          aria-label={placeholder}
          className={`${SEARCH_INPUT} w-full pl-9`}
        />
      </div>
      <button
        type="submit"
        className="rounded-lg border border-border px-3 py-2 text-sm transition-colors hover:text-ink"
      >
        Search
      </button>
      {q && (
        <Link href={listHref(base, params, { q: undefined })} className="text-sm text-muted transition-colors hover:text-ink">
          Clear search
        </Link>
      )}
    </form>
  )
}
