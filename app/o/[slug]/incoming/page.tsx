// The "Incoming rooms" board (ADR 0020): every room the team sent in, in the
// column of where it stands. One read for the open rooms and the latest done
// ones, bounded in lib/incoming-rooms.ts, and a card per room linking to it.

import Link from 'next/link'
import { Camera, Clock, User } from 'lucide-react'
import { requireMember } from '@/lib/supabase-server'
import { BOARD_COLUMNS, isOverdue, listIncomingRooms, type IncomingCard } from '@/lib/incoming-rooms'
import { PageHeader } from '@/components/PageHeader'
import { Tag } from '@/components/StatusPill'
import { ConnectBotButton } from './connect-bot-button'

export default async function IncomingRoomsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const org = await requireMember(slug)
  const { cards, capped } = await listIncomingRooms(org.id)
  const now = new Date()
  const waiting = cards.filter((c) => c.status === 'to_approve').length

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Incoming rooms"
        summary={
          waiting
            ? `${waiting} ${waiting === 1 ? 'room is' : 'rooms are'} waiting for you to approve`
            : 'Rooms the team sends in the Telegram group land here'
        }
        actions={<ConnectBotButton slug={slug} />}
      />

      {capped && (
        <p className="text-sm text-muted">
          Showing the newest open rooms only. Close or approve some to see the rest.
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {BOARD_COLUMNS.map((col) => {
          const inColumn = cards.filter((c) => c.status === col.status)
          return (
            <section key={col.status} aria-labelledby={`col-${col.status}`} className="flex min-w-0 flex-col gap-2">
              <div>
                <h2 id={`col-${col.status}`} className="flex items-baseline gap-2 font-semibold">
                  {col.label}
                  <span className="tabular text-sm font-normal text-muted">{inColumn.length}</span>
                </h2>
                <p className="text-xs text-muted">{col.note}</p>
              </div>
              {inColumn.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-3 text-sm text-muted">Nothing here</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {inColumn.map((card) => (
                    <li key={card.id}>
                      <RoomCard slug={slug} card={card} overdue={isOverdue({ status: card.status, last_message_at: card.lastMessageAt }, now)} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

function RoomCard({ slug, card, overdue }: { slug: string; card: IncomingCard; overdue: boolean }) {
  return (
    <Link
      href={`/o/${slug}/incoming/${card.id}`}
      className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-3 text-sm transition-colors hover:border-accent"
    >
      <span className="font-medium text-ink">{card.headline}</span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        {card.senderName && (
          <span className="inline-flex items-center gap-1">
            <User size={12} aria-hidden />
            {card.senderName}
          </span>
        )}
        <span className="inline-flex items-center gap-1">
          <Camera size={12} aria-hidden />
          {card.photoCount} {card.photoCount === 1 ? 'photo' : 'photos'}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock size={12} aria-hidden />
          {sinceBangkok(card.lastMessageAt)}
        </span>
      </span>
      <span className="flex flex-wrap gap-1">
        {overdue && <Tag tone="warn">Waiting over a day</Tag>}
        {card.status === 'to_approve' && card.matchKind === 'duplicate' && <Tag tone="warn">Already in Sala</Tag>}
        {card.status === 'to_approve' && card.matchKind === 'maybe' && <Tag>Maybe in Sala</Tag>}
        {card.status === 'to_approve' && card.matchKind === 'new' && <Tag>New room</Tag>}
        {card.status === 'approved' && card.scheduledAt && <Tag>Post scheduled {sinceBangkok(card.scheduledAt)}</Tag>}
        {card.status === 'approved' && !card.scheduledAt && <Tag tone={card.hasDraft ? 'warn' : 'plain'}>{card.hasDraft ? 'Draft ready to confirm' : 'Waiting for Claude’s draft'}</Tag>}
        {card.addedByClaude && <Tag>Added by Claude</Tag>}
        {card.status === 'closed' && card.closedReason && <Tag>{card.closedReason}</Tag>}
      </span>
    </Link>
  )
}

/** "15 Dec 14:05", in Bangkok time, which is where the team is. */
function sinceBangkok(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso))
}
