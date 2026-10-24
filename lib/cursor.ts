// Keyset pagination cursors and the filter that seeks past one. Pure, no I/O.
//
// Every list in Sala is bounded (CLAUDE.md): a limit and a cursor, always.
// The cursor is the sort key of the last row on the page — the sorted column's
// value and an id — not an offset. OFFSET makes the database count past
// everything it skips, which gets slower the further in you go, and it repeats
// or drops rows when something is inserted while a person is paging.
//
// The id is half the key, not a decoration. Payments and Properties arrive in
// batches — the Cozy Keys import will write thousands of rows inside one
// transaction, all sharing a created_at — and a cursor on the value alone
// cannot tell those rows apart at a page boundary. Two rooms at one rent are
// the same problem with a sortable column.

import { sortToken, type SortState } from './list-sort'

/** The order a list query runs in: one column, then id the same way. */
export interface ResolvedSort {
  /** Names the order inside the cursor, so a cursor from another order is
   *  refused rather than seeking to a meaningless place. */
  token: string
  column: string
  ascending: boolean
}

/** Every list's order when nobody has asked for another. */
export const NEWEST_FIRST: ResolvedSort = { token: 'created', column: 'created_at', ascending: false }

/** The column behind a header's key, or the list's own order. */
export function resolveSort(
  columns: Record<string, string>,
  sort: SortState | null | undefined,
  fallback: ResolvedSort = NEWEST_FIRST,
): ResolvedSort {
  const column = sort ? columns[sort.key] : undefined
  return sort && column ? { token: sortToken(sort), column, ascending: sort.dir === 'asc' } : fallback
}

export interface PageKey {
  /** The ResolvedSort token the page was read in. */
  sort: string
  /** The sorted column's value exactly as Postgres returned it, as text. */
  value: string | null
  id: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Opaque, URL-safe. Opaque because a cursor is an implementation detail of the
 *  query, and a caller that starts constructing them by hand is one schema
 *  change away from a broken page. */
export function encodeCursor(key: PageKey): string {
  return Buffer.from(JSON.stringify([key.sort, key.value, key.id]), 'utf8').toString('base64url')
}

/** Null for anything this module did not write, and for a cursor read in
 *  another order. Cursors come from the address bar, so a malformed one is an
 *  ordinary event: the caller falls back to the first page rather than failing
 *  the request. */
export function decodeCursor(raw: string | null | undefined, sort: string): PageKey | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) return null
  const [s, value, id] = parsed
  if (s !== sort) return null
  if (typeof id !== 'string' || !UUID.test(id)) return null
  if (value !== null && (typeof value !== 'string' || value === '')) return null
  return { sort: s, value, id }
}

/** The cursor for the page after `records`, which hold one more row than the
 *  page when there is another page. */
export function pageCursor(records: { id: string }[], limit: number, by: ResolvedSort): string | null {
  if (records.length <= limit) return null
  const last = records[limit - 1] as { id: string } & Record<string, unknown>
  // Taken as Postgres wrote it. Passing a timestamp through a JavaScript Date
  // first silently truncates microseconds to milliseconds, and then `eq`
  // matches nothing and `lt` excludes the very rows that share the cursor's
  // value — every row of a batch import shares it, so the second page comes
  // back empty.
  const value = last[by.column]
  return encodeCursor({ sort: by.token, value: value === null || value === undefined ? null : String(value), id: last.id })
}

/** A value inside a PostgREST filter, quoted so the commas, dots and parens of
 *  a Property title cannot break out of the `or` grammar. */
function literal(value: string): string {
  return `"${value.replace(/["\\]/g, (c) => `\\${c}`)}"`
}

/**
 * The PostgREST `or` that keeps every row strictly after the cursor, for a
 * query ordered `column` then `id`, both `ascending`, nulls last. A second
 * `or` on a query is ANDed with the first, so this sits beside a search's.
 */
export function keysetAfter(by: ResolvedSort, after: PageKey): string {
  const op = by.ascending ? 'gt' : 'lt'
  const col = by.column
  if (after.value === null) return `and(${col}.is.null,id.${op}.${after.id})`
  const v = literal(after.value)
  return `${col}.${op}.${v},and(${col}.eq.${v},id.${op}.${after.id}),${col}.is.null`
}
