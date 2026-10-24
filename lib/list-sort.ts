// A table's sort and its list URL. Pure, no I/O, no Buffer — the column
// headers that use it are drawn by Server and client components alike.
//
// The sort lives in the URL like the filter and the cursor, one parameter per
// table: `?sort=rent` ascending, `?sort=-rent` descending. A page with two
// tables names two parameters (the Rental page: `psort`, `dsort`).

export type SortDir = 'asc' | 'desc'

export interface SortState {
  key: string
  dir: SortDir
}

/** Null for anything that is not one of `keys` — the address bar is input, and
 *  an unknown column falls back to the list's own order rather than failing. */
export function parseSort(raw: unknown, keys: readonly string[]): SortState | null {
  if (typeof raw !== 'string') return null
  const desc = raw.startsWith('-')
  const key = desc ? raw.slice(1) : raw
  return keys.includes(key) ? { key, dir: desc ? 'desc' : 'asc' } : null
}

export function sortToken(sort: SortState): string {
  return sort.dir === 'desc' ? `-${sort.key}` : sort.key
}

/** What clicking a header asks for: the other direction on the column already
 *  sorted, ascending on any other. */
export function nextSort(current: SortState | null, key: string): string {
  return current?.key === key && current.dir === 'asc' ? `-${key}` : key
}

export type ListParams = Record<string, string | null | undefined>

/** The list's own address with some parameters changed. Empty values drop
 *  out, and the cursor always does — a cursor belongs to one search and one
 *  sort, so any change starts again from the first page. */
export function listHref(base: string, params: ListParams, changes: ListParams = {}): string {
  const merged: ListParams = { ...params, cursor: undefined, ...changes }
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(merged)) if (v) q.set(k, v)
  const qs = q.toString()
  return qs ? `${base}?${qs}` : base
}
