// Reading Owners — the person who owns a Property and entrusts it to the Org
// (CONTEXT.md), which has nothing to do with the `owner` Role.
//
// Deliberately the same shape as lib/buildings.ts, because an Owner is the same
// kind of thing to a Property: an org-scoped record the Property points at by
// id, picked on the Property form and managed on a page of its own.
//
// Readers with different jobs:
//   * `listOwnerOptions` fills the picker on the Property form. Name and phone,
//     because two Owners called สมชาย are told apart by the number beside them
//     when there is one.
//   * `listOwners` is the management page: the same people plus how many
//     Properties each one holds, counted in Postgres (CLAUDE.md) rather than by
//     downloading Properties and grouping them here.
//   * `getOwner` is one Owner's own page.
//   * `ownerBelongsToOrg` is the check every write does before it stores an
//     owner_id that arrived in a form.
//
// All are org-scoped through `requireMember`'s Org id, with RLS behind that.
// Nothing here writes. The Property form does not create an Owner from a typed
// name the way it does a Building: a person is added, with whatever contact
// there is, on the Owners page.

import { createClient } from './supabase-server'
import { decodeCursor, keysetAfter, pageCursor, resolveSort } from './cursor'
import type { SortState } from './list-sort'
import { ilikeAny } from './search'

/** Enough Owners for any agency this product is for, and a bound rather than no
 *  bound. `capped` is what the form says out loud when it is reached, so an
 *  Owner missing from the picker reads as "there are more than this" instead of
 *  "they are gone". Its own constant rather than Buildings' — the two lists grow
 *  for different reasons and should be free to move apart. */
export const OPTIONS_LIMIT = 500
export const OWNERS_PAGE_SIZE = 25

/** The list's sortable headers. Contact is several columns and the Property
 *  count an embed's aggregate, so neither sorts. */
export const OWNER_SORT_COLUMNS: Record<string, string> = { name: 'name', phone: 'phone' }
export const OWNER_SORT_KEYS = Object.keys(OWNER_SORT_COLUMNS)

/** What the Property form's picker renders: "name — phone", or the name alone
 *  when there is no phone (it is optional; blank is ''). */
export interface OwnerOption {
  id: string
  name: string
  phone: string
}

export async function listOwnerOptions(
  orgId: string,
): Promise<{ options: OwnerOption[]; capped: boolean }> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('owners')
    .select('id, name, phone')
    .eq('org_id', orgId)
    .order('name', { ascending: true })
    .limit(OPTIONS_LIMIT)
  if (error) throw error

  const rows = (data ?? []) as { id: string; name: string; phone: string }[]

  return {
    options: rows.map((o) => ({ id: o.id, name: o.name, phone: o.phone })),
    capped: rows.length === OPTIONS_LIMIT,
  }
}

export interface OwnerRow extends OwnerOption {
  email: string | null
  lineId: string | null
  facebookUrl: string | null
  note: string | null
  /** How many Properties name this Owner. */
  propertyCount: number
}

/** One Owner on their own page: the row plus the identity and bank details a
 *  contract needs (0026). Only `getOwner` reads these — never the list, the
 *  picker or anything logged (CLAUDE.md). */
export interface OwnerDetail extends OwnerRow {
  idCard: string | null
  address: string | null
  bankName: string | null
  bankAccountNo: string | null
  bankAccountName: string | null
}

export interface OwnerPage {
  rows: OwnerRow[]
  nextCursor: string | null
}

/**
 * One page of an Org's Owners, newest first, optionally filtered.
 *
 * Same keyset shape as the Building and Property lists — a limit and a cursor,
 * never an OFFSET. The Property count rides along as a PostgREST embedded
 * aggregate, so it is one query with a GROUP BY in the database rather than a
 * count per row.
 *
 * The search matches phone as well as name for the same reason the picker shows
 * both: the number is what tells two people with one name apart, and it is what
 * an agent has in front of them when they go looking.
 */
export async function listOwners(
  orgId: string,
  opts: { search?: string; sort?: SortState | null; cursor?: string | null; limit?: number } = {},
): Promise<OwnerPage> {
  const limit = opts.limit ?? OWNERS_PAGE_SIZE
  const by = resolveSort(OWNER_SORT_COLUMNS, opts.sort)
  const after = decodeCursor(opts.cursor, by.token)
  const supabase = await createClient()

  let query = supabase
    .from('owners')
    .select('id, name, phone, email, line_id, facebook_url, note, created_at, properties(count)')
    .eq('org_id', orgId)
    .order(by.column, { ascending: by.ascending, nullsFirst: false })
    .order('id', { ascending: by.ascending })
    .limit(limit + 1)

  if (opts.search) query = query.or(ilikeAny(['name', 'phone'], opts.search))
  // A second `or` rather than a combined one: PostgREST ANDs repeated filters,
  // which is what the keyset needs — every row after the cursor *and* matching
  // the search.
  if (after) query = query.or(keysetAfter(by, after))

  const { data, error } = await query
  if (error) throw error

  const records = (data ?? []) as {
    id: string
    name: string
    phone: string
    email: string | null
    line_id: string | null
    facebook_url: string | null
    note: string | null
    created_at: string
    properties: { count: number }[] | null
  }[]

  const page = records.slice(0, limit)
  const nextCursor = pageCursor(records, limit, by)

  return {
    rows: page.map((o) => ({
      id: o.id,
      name: o.name,
      phone: o.phone,
      email: o.email,
      lineId: o.line_id,
      facebookUrl: o.facebook_url,
      note: o.note,
      propertyCount: o.properties?.[0]?.count ?? 0,
    })),
    nextCursor,
  }
}

/** One Owner in full, for their page. Null when it is not this Org's. */
export async function getOwner(orgId: string, ownerId: string): Promise<OwnerDetail | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('owners')
    .select(
      'id, name, phone, email, line_id, facebook_url, note, id_card, address, bank_name, bank_account_no, bank_account_name, properties(count)',
    )
    .eq('id', ownerId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  const o = data as {
    id: string
    name: string
    phone: string
    email: string | null
    line_id: string | null
    facebook_url: string | null
    note: string | null
    id_card: string | null
    address: string | null
    bank_name: string | null
    bank_account_no: string | null
    bank_account_name: string | null
    properties: { count: number }[] | null
  }
  return {
    id: o.id,
    name: o.name,
    phone: o.phone,
    email: o.email,
    lineId: o.line_id,
    facebookUrl: o.facebook_url,
    note: o.note,
    idCard: o.id_card,
    address: o.address,
    bankName: o.bank_name,
    bankAccountNo: o.bank_account_no,
    bankAccountName: o.bank_account_name,
    propertyCount: o.properties?.[0]?.count ?? 0,
  }
}

/**
 * Whether this Owner is one of the Org's, read as the caller.
 *
 * The point is the refusal, not the row: an `owner_id` posted from a hand-built
 * form may name an Owner in another agency's books, and the only thing standing
 * between that and a Property quietly pointing at a stranger is this check. The
 * read runs under RLS, filtered by the Org `requireMember` returned, so a
 * foreign id finds nothing and the action turns that into a refusal — the same
 * reasoning as `buildingName`.
 *
 * Nothing comes back but the answer. A Property's title derives from its
 * Building (ADR 0008), never from its Owner, so there is no name to fetch.
 */
export async function ownerBelongsToOrg(orgId: string, ownerId: string): Promise<boolean> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('owners')
    .select('id')
    .eq('id', ownerId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error) throw error
  return data !== null
}
