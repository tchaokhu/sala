// Payments across an Org: the list, one row, and the chips above the list.
//
// Writes are app/o/[slug]/payments/actions.ts. Reads are org-scoped through
// `requireMember`'s Org id with RLS behind it, bounded, and name their columns.
// Like lib/rentals.ts this reaches next/headers through the server client, so
// a client component must not import it — the pure half is lib/payments.ts.

import { createClient } from './supabase-server'
import { decodeCursor, keysetAfter, pageCursor, resolveSort } from './cursor'
import { addDaysIso, todayBangkok } from './dates'
import type { SortState } from './list-sort'
import { propertyIdsMatching } from './properties'
import { rentalIdsMatching, type RentalPayment } from './rentals'

export const PAYMENTS_PAGE_SIZE = 25

/** Due soon is today through this many days ahead — org_payment_counts' rule. */
export const DUE_SOON_DAYS = 7

/** The filters, `overdue` first because the page opens on it (decision 5). */
export const PAYMENT_FILTERS = ['overdue', 'due_soon', 'refunds', 'settled', 'all'] as const
export type PaymentFilter = (typeof PAYMENT_FILTERS)[number]

export function isPaymentFilter(value: unknown): value is PaymentFilter {
  return typeof value === 'string' && (PAYMENT_FILTERS as readonly string[]).includes(value)
}

/** The Rental page's Payment row plus where it sits, so one Settle / Correct
 *  component takes either. Who pays is `payerOf(type)`; status is
 *  `getPaymentStatus` — both derived, neither carried. */
export interface PaymentListRow extends RentalPayment {
  rental_id: string
  property_id: string
  property_title: string
  /** The Rental's snapshot; the Tenant is who pays when payerOf says so. */
  tenant_name: string
  /** amount less what is settled so far — the generated column (0018). */
  outstanding: number
}

export interface PaymentPage {
  rows: PaymentListRow[]
  nextCursor: string | null
}

const COLUMNS =
  'id, rental_id, property_id, direction, type, due_date, amount, settled_date, settled_amount, ' +
  'method, note, outstanding, properties(title), rentals(tenant_name_snapshot)'

type One<T> = T | T[] | null

interface PaymentRecord extends Omit<PaymentListRow, 'property_title' | 'tenant_name'> {
  properties: One<{ title: string }>
  rentals: One<{ tenant_name_snapshot: string }>
}

function one<T>(embed: One<T> | undefined): T | null {
  return Array.isArray(embed) ? (embed[0] ?? null) : (embed ?? null)
}

function toRow(r: PaymentRecord): PaymentListRow {
  return {
    id: r.id,
    rental_id: r.rental_id,
    property_id: r.property_id,
    property_title: one(r.properties)?.title ?? '',
    tenant_name: one(r.rentals)?.tenant_name_snapshot ?? '',
    direction: r.direction,
    type: r.type,
    due_date: r.due_date,
    amount: Number(r.amount),
    settled_date: r.settled_date,
    settled_amount: r.settled_amount === null ? null : Number(r.settled_amount),
    method: r.method,
    note: r.note,
    outstanding: Number(r.outstanding),
  }
}

/** The list's sortable headers. Property and Who pays are embeds and Status
 *  is derived, so none of them sorts. */
export const PAYMENT_SORT_COLUMNS: Record<string, string> = {
  due: 'due_date',
  type: 'type',
  amount: 'amount',
  outstanding: 'outstanding',
}
export const PAYMENT_SORT_KEYS = Object.keys(PAYMENT_SORT_COLUMNS)

/** The order a filter opens in, as a header shows it. */
export function defaultPaymentSort(filter: PaymentFilter): SortState {
  return { key: 'due', dir: ASCENDING[filter] ? 'asc' : 'desc' }
}

/** Overdue and Due soon are to-do lists, oldest first; the rest are records,
 *  newest first. */
const ASCENDING: Record<PaymentFilter, boolean> = {
  overdue: true,
  due_soon: true,
  refunds: false,
  settled: false,
  all: false,
}

/**
 * One page of an Org's Payments, keyset on (sorted column, id) — the due date
 * unless a header asked for another.
 */
export async function listPayments(
  orgId: string,
  opts: {
    filter?: PaymentFilter | null
    /** A searchTerm(); matches the Property's title or room number, or the
     *  Tenant's name. */
    search?: string
    sort?: SortState | null
    cursor?: string | null
    today?: string
    limit?: number
  } = {},
): Promise<PaymentPage> {
  const filter = opts.filter ?? 'overdue'
  const limit = opts.limit ?? PAYMENTS_PAGE_SIZE
  const today = opts.today ?? todayBangkok()
  const by = resolveSort(PAYMENT_SORT_COLUMNS, opts.sort ?? defaultPaymentSort(filter))
  const after = decodeCursor(opts.cursor, by.token)

  // Payments carry no words of their own to match, so a search finds the
  // Properties and Rentals first — independent of each other, so together.
  let matching: { propertyIds: string[]; rentalIds: string[] } | null = null
  if (opts.search) {
    const [propertyIds, rentalIds] = await Promise.all([
      propertyIdsMatching(orgId, opts.search),
      rentalIdsMatching(orgId, opts.search),
    ])
    if (propertyIds.length === 0 && rentalIds.length === 0) return { rows: [], nextCursor: null }
    matching = { propertyIds, rentalIds }
  }
  const supabase = await createClient()

  let query = supabase
    .from('payments')
    .select(COLUMNS)
    .eq('org_id', orgId)
    .order(by.column, { ascending: by.ascending, nullsFirst: false })
    .order('id', { ascending: by.ascending })
    .limit(limit + 1)

  switch (filter) {
    case 'overdue':
      query = query.gt('outstanding', 0).lt('due_date', today)
      break
    case 'due_soon':
      query = query.gt('outstanding', 0).gte('due_date', today).lte('due_date', addDaysIso(today, DUE_SOON_DAYS))
      break
    case 'refunds':
      query = query.eq('type', 'deposit_refund')
      break
    case 'settled':
      query = query.lte('outstanding', 0)
      break
  }
  if (matching) {
    const { propertyIds, rentalIds } = matching
    query = query.or(
      [
        propertyIds.length ? `property_id.in.(${propertyIds})` : '',
        rentalIds.length ? `rental_id.in.(${rentalIds})` : '',
      ]
        .filter(Boolean)
        .join(','),
    )
  }
  if (after) {
    // On the due date, the plain bound is what lets payments_org_due_idx seek
    // to the page; the OR alone is only a filter, applied to every row before
    // the cursor (0018). due_date is NOT NULL, so the bound drops nothing.
    if (by.column === 'due_date' && after.value) {
      query = by.ascending ? query.gte('due_date', after.value) : query.lte('due_date', after.value)
    }
    query = query.or(keysetAfter(by, after))
  }

  const { data, error } = await query
  if (error) throw error

  const records = (data ?? []) as unknown as PaymentRecord[]
  return { rows: records.slice(0, limit).map(toRow), nextCursor: pageCursor(records, limit, by) }
}

/** One Payment, or null — another Org's and a missing one are the same null. */
export async function getPayment(orgId: string, id: string): Promise<PaymentListRow | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('payments')
    .select(COLUMNS)
    .eq('id', id)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error) throw error
  return data ? toRow(data as unknown as PaymentRecord) : null
}

export interface PaymentCounts {
  /** Money owed in, past due, still outstanding. */
  overdueCount: number
  overdueAmount: number
  /** Deposit Refunds past due — owed out, never added to the above. */
  refundsLateCount: number
  refundsLateAmount: number
  /** Today through DUE_SOON_DAYS ahead, both directions. */
  dueSoonCount: number
  /** Settled in full, last settlement inside today's calendar month. */
  settledThisMonthCount: number
}

/** One row from Postgres (ADR 0005), not a count per chip. */
export async function getPaymentCounts(
  orgId: string,
  today: string = todayBangkok(),
): Promise<PaymentCounts> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .rpc('org_payment_counts', { p_org: orgId, p_today: today })
    .single()
  if (error) throw error
  const row = data as Record<string, number | string>
  return {
    overdueCount: Number(row.overdue_count),
    overdueAmount: Number(row.overdue_amount),
    refundsLateCount: Number(row.refunds_late_count),
    refundsLateAmount: Number(row.refunds_late_amount),
    dueSoonCount: Number(row.due_soon_count),
    settledThisMonthCount: Number(row.settled_this_month_count),
  }
}
