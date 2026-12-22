// Incoming Rooms — rooms the team sent in that no Member has decided on yet
// (CONTEXT.md, ADR 0020). The telegram-intake function writes them; this is
// what the "Incoming rooms" page reads, and the judgement it shows (which
// column, overdue or not, what the approve form starts with) as pure functions
// so they can be tested without a database.

import { createClient } from './supabase-server'
import { PROPERTY_TYPES, type PropertyType } from './property-input'

export const INCOMING_STATUSES = ['received', 'needs_chrome', 'to_approve', 'approved', 'posted', 'closed'] as const
export type IncomingStatus = (typeof INCOMING_STATUSES)[number]

export function isIncomingStatus(value: unknown): value is IncomingStatus {
  return typeof value === 'string' && (INCOMING_STATUSES as readonly string[]).includes(value)
}

/** The board's columns, left to right, in the order a room moves. */
export const BOARD_COLUMNS: { status: IncomingStatus; label: string; note: string }[] = [
  { status: 'received', label: 'Received', note: 'Waiting for Claude to read' },
  { status: 'needs_chrome', label: 'Waiting for Chrome', note: 'A Facebook link that needs signing in to read' },
  { status: 'to_approve', label: 'To approve', note: 'Read and matched, waiting for you' },
  { status: 'approved', label: 'To post', note: 'A Property now, waiting for its Page post' },
  { status: 'posted', label: 'Posted', note: 'On the Page, the team was told' },
  { status: 'closed', label: 'Closed', note: 'Skipped, a duplicate, or merged' },
]

/** Statuses a Member can still decide on: approve, merge or close. */
export const DECIDABLE: readonly IncomingStatus[] = ['received', 'needs_chrome', 'to_approve']

/** Waiting longer than this on the team's side reads as overdue on the board. */
export const OVERDUE_HOURS = 24

/** Whether a room has waited too long for whoever has it now. Posted and
 *  closed rooms are done, and a room waiting for its draft is Claude's. */
export function isOverdue(row: { status: IncomingStatus; last_message_at: string }, now: Date): boolean {
  if (!DECIDABLE.includes(row.status)) return false
  return now.getTime() - new Date(row.last_message_at).getTime() > OVERDUE_HOURS * 3600 * 1000
}

/** A short name for a room on a card: the first line of what was sent. */
export function roomHeadline(row: { text: string; parsed: Parsed }): string {
  const fromParsed = [row.parsed.building_name, row.parsed.room_number].filter(Boolean).join(' ')
  if (fromParsed) return fromParsed
  const first = row.text.split('\n').map((s) => s.trim()).find(Boolean)
  if (!first) return 'Photos only'
  // No links, and no phone numbers: the board is read by the whole Org, and an
  // owner's number belongs on the room's own page, not on every card.
  const noLinks = first
    .replace(/https?:\/\/\S+/g, '')
    .replace(/(?:\+66|0)[\s-]?\d(?:[\s-]?\d){7,8}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return (noLinks || 'Facebook link').slice(0, 80)
}

/** What the routine read out of the text. Every key is optional and comes from
 *  jsonb a routine wrote, so each is checked before the form uses it. */
export interface Parsed {
  building_name?: string
  room_number?: string
  floor?: number
  area_sqm?: number
  bedrooms?: number
  bathrooms?: number
  price_monthly?: number
  property_type?: PropertyType
  owner_name?: string
  owner_phone?: string
  owner_line?: string
  description?: string
}

/** Keep only what has the right shape; drop anything else a routine wrote. */
export function readParsed(raw: unknown): Parsed {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const r = raw as Record<string, unknown>
  const text = (k: string, max: number) =>
    typeof r[k] === 'string' && (r[k] as string).trim() ? (r[k] as string).trim().slice(0, max) : undefined
  const num = (k: string) => {
    const v = typeof r[k] === 'string' ? Number((r[k] as string).replace(/,/g, '')) : r[k]
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
  }
  const out: Parsed = {
    building_name: text('building_name', 200),
    room_number: text('room_number', 40),
    floor: num('floor'),
    area_sqm: num('area_sqm'),
    bedrooms: num('bedrooms'),
    bathrooms: num('bathrooms'),
    price_monthly: num('price_monthly'),
    property_type: (PROPERTY_TYPES as readonly unknown[]).includes(r.property_type) ? (r.property_type as PropertyType) : undefined,
    owner_name: text('owner_name', 200),
    owner_phone: text('owner_phone', 40),
    owner_line: text('owner_line', 100),
    description: text('description', 4000),
  }
  for (const k of Object.keys(out) as (keyof Parsed)[]) if (out[k] === undefined) delete out[k]
  return out
}

export interface IncomingCard {
  id: string
  status: IncomingStatus
  headline: string
  senderName: string | null
  photoCount: number
  lastMessageAt: string
  matchKind: 'new' | 'duplicate' | 'maybe' | null
  closedReason: string | null
  postUrl: string | null
  propertyId: string | null
  /** Only for `approved`: whether the routine has written the post yet. */
  hasDraft: boolean
  /** Only for `approved`: when the post is scheduled to go up (ADR 0022), or null. */
  scheduledAt: string | null
  /** Made a Property by Claude without a Member's approval (ADR 0024): decided, but by nobody signed in. */
  addedByClaude: boolean
}

/** How many of each the board reads. Open rooms are few and all shown; the
 *  done columns show the latest only, since nobody scrolls back through them. */
export const OPEN_LIMIT = 200
export const DONE_LIMIT = 30

const CARD_COLUMNS =
  'id, status, text, parsed, tg_sender_name, image_paths, last_message_at, match_kind, closed_reason, post_url, property_id, decided_at, decided_by'

type CardRow = {
  id: string
  status: IncomingStatus
  text: string
  parsed: unknown
  tg_sender_name: string | null
  image_paths: string[]
  last_message_at: string
  match_kind: IncomingCard['matchKind']
  closed_reason: string | null
  post_url: string | null
  property_id: string | null
  decided_at: string | null
  decided_by: string | null
}

/** The board: every open room, and the latest posted and closed ones. */
export async function listIncomingRooms(orgId: string): Promise<{ cards: IncomingCard[]; capped: boolean }> {
  const supabase = await createClient()
  const [open, posted, closed] = await Promise.all([
    supabase
      .from('incoming_rooms')
      .select(CARD_COLUMNS)
      .eq('org_id', orgId)
      .in('status', ['received', 'needs_chrome', 'to_approve', 'approved'])
      .order('last_message_at', { ascending: false })
      .limit(OPEN_LIMIT),
    supabase
      .from('incoming_rooms')
      .select(CARD_COLUMNS)
      .eq('org_id', orgId)
      .eq('status', 'posted')
      .order('updated_at', { ascending: false })
      .limit(DONE_LIMIT),
    supabase
      .from('incoming_rooms')
      .select(CARD_COLUMNS)
      .eq('org_id', orgId)
      .eq('status', 'closed')
      .order('updated_at', { ascending: false })
      .limit(DONE_LIMIT),
  ])
  for (const r of [open, posted, closed]) if (r.error) throw r.error
  const rows = [...(open.data ?? []), ...(posted.data ?? []), ...(closed.data ?? [])] as CardRow[]

  // Which approved rooms already have a draft. Waits on the rows above: the
  // Property ids come from them.
  const approvedIds = rows.filter((r) => r.status === 'approved' && r.property_id).map((r) => r.property_id as string)
  const drafted = new Set<string>()
  const scheduled = new Map<string, string>()
  if (approvedIds.length) {
    const { data, error } = await supabase
      .from('fb_post_jobs')
      .select('property_id, status, scheduled_at')
      .eq('org_id', orgId)
      .in('status', ['draft', 'scheduled'])
      .in('property_id', approvedIds)
    if (error) throw error
    for (const d of data ?? []) {
      if (d.status === 'scheduled' && d.scheduled_at) scheduled.set(d.property_id as string, d.scheduled_at as string)
      else drafted.add(d.property_id as string)
    }
  }

  return {
    cards: rows.map((r) => ({
      id: r.id,
      status: r.status,
      headline: roomHeadline({ text: r.text, parsed: readParsed(r.parsed) }),
      senderName: r.tg_sender_name,
      photoCount: r.image_paths?.length ?? 0,
      lastMessageAt: r.last_message_at,
      matchKind: r.match_kind,
      closedReason: r.closed_reason,
      postUrl: r.post_url,
      propertyId: r.property_id,
      hasDraft: r.property_id ? drafted.has(r.property_id) : false,
      addedByClaude: (r.status === 'approved' || r.status === 'posted') && r.decided_at !== null && r.decided_by === null,
      scheduledAt: r.property_id ? (scheduled.get(r.property_id) ?? null) : null,
    })),
    capped: (open.data?.length ?? 0) === OPEN_LIMIT,
  }
}

export interface IncomingRoomDetail {
  id: string
  status: IncomingStatus
  text: string
  links: string[]
  imagePaths: string[]
  senderName: string | null
  createdAt: string
  lastMessageAt: string
  parsed: Parsed
  matchKind: IncomingCard['matchKind']
  matchNote: string | null
  matchProperty: { id: string; title: string } | null
  property: { id: string; title: string } | null
  closedReason: string | null
  postUrl: string | null
  notifiedAt: string | null
}

export interface DraftJob {
  id: string
  message: string
  comment: string | null
  imageCount: number
  /** When it was last sent to Telegram to be read (ADR 0021), or null. */
  reviewSentAt: string | null
  /** Set when the post was scheduled from Telegram (ADR 0022): approved, so no longer editable here. */
  scheduledAt: string | null
}

/** One room, org-scoped: a room of another Org comes back as null, the same as
 *  one that never existed. */
export async function getIncomingRoom(orgId: string, id: string): Promise<IncomingRoomDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('incoming_rooms')
    .select(
      'id, status, text, links, image_paths, tg_sender_name, created_at, last_message_at, parsed, match_kind, match_note, closed_reason, post_url, notified_at, ' +
        'match:properties!incoming_rooms_match_property_fkey(id, title), property:properties!incoming_rooms_property_fkey(id, title)',
    )
    .eq('org_id', orgId)
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  const r = data as unknown as {
    id: string
    status: IncomingStatus
    text: string
    links: string[]
    image_paths: string[]
    tg_sender_name: string | null
    created_at: string
    last_message_at: string
    parsed: unknown
    match_kind: IncomingCard['matchKind']
    match_note: string | null
    closed_reason: string | null
    post_url: string | null
    notified_at: string | null
    match: { id: string; title: string } | null
    property: { id: string; title: string } | null
  }
  return {
    id: r.id,
    status: r.status,
    text: r.text,
    links: r.links ?? [],
    imagePaths: r.image_paths ?? [],
    senderName: r.tg_sender_name,
    createdAt: r.created_at,
    lastMessageAt: r.last_message_at,
    parsed: readParsed(r.parsed),
    matchKind: r.match_kind,
    matchNote: r.match_note,
    matchProperty: r.match,
    property: r.property,
    closedReason: r.closed_reason,
    postUrl: r.post_url,
    notifiedAt: r.notified_at,
  }
}

/** The draft Page post for a Property, if the routine has written one. */
export async function getDraftJob(orgId: string, propertyId: string): Promise<DraftJob | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('fb_post_jobs')
    .select('id, message, comment, image_paths, tg_review_sent_at, status, scheduled_at')
    .eq('org_id', orgId)
    .eq('property_id', propertyId)
    .in('status', ['draft', 'scheduled'])
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return {
    id: data.id,
    message: data.message,
    comment: data.comment,
    imageCount: data.image_paths?.length ?? 0,
    reviewSentAt: data.tg_review_sent_at,
    scheduledAt: data.status === 'scheduled' ? data.scheduled_at : null,
  }
}
