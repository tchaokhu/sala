// The list search box's term, made safe for PostgREST. Pure, no I/O.

const MAX_TERM = 80

/** The term as typed, trimmed and capped, with the characters stripped that
 *  would break out of PostgREST's filter grammar. PostgREST reads * as the
 *  `ilike` wildcard; the % and _ a person types are literal to it, but commas,
 *  parens and quotes are not. Empty means no search. */
export function searchTerm(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[,()*"\\]/g, ' ').trim().slice(0, MAX_TERM)
}

/** An `or` matching the term anywhere in any of `columns`, case-insensitive. */
export function ilikeAny(columns: string[], term: string): string {
  return columns.map((c) => `${c}.ilike.*${term}*`).join(',')
}

/** How many ids a search that goes through another table carries back — a
 *  Rental found by its Property's title. A search is a narrowing, so a term
 *  that matches more than this many Properties is not a useful one. */
// ponytail: id list in the URL; an RPC with a join if a term ever needs more.
export const SEARCH_ID_LIMIT = 100
