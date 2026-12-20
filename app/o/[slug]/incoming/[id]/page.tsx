// One Incoming Room: what the team sent, what Claude read from it, and what a
// Member can do with it now (ADR 0020). requireMember first; the read is
// org-scoped, so another Org's room is the same notFound() as no room.

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ExternalLink } from 'lucide-react'
import { requireMember } from '@/lib/supabase-server'
import { listBuildingOptions } from '@/lib/buildings'
import { listOwnerOptions } from '@/lib/owners'
import { listRentableProperties } from '@/lib/rentals'
import { signedPropertyImageUrls } from '@/lib/property-storage'
import { safeHttpUrl } from '@/lib/validate'
import { BOARD_COLUMNS, DECIDABLE, getDraftJob, getIncomingRoom, roomHeadline } from '@/lib/incoming-rooms'
import { BackLink } from '@/components/BackLink'
import { PageHeader } from '@/components/PageHeader'
import { Tag } from '@/components/StatusPill'
import { PANEL } from '@/components/styles'
import { ApproveForm } from './approve-form'
import { MergeForm } from './merge-form'
import { CloseForm } from './close-form'
import { DraftForm } from './draft-form'
import { NotifyButton } from './notify-button'

export default async function IncomingRoomPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params
  const org = await requireMember(slug)

  const room = await getIncomingRoom(org.id, id)
  if (!room) notFound()
  const deciding = DECIDABLE.includes(room.status)

  // All of these wait on the room only for whether they are needed at all;
  // none waits on another.
  const [photos, buildings, owners, rentable, draft] = await Promise.all([
    signedPropertyImageUrls(room.imagePaths),
    deciding ? listBuildingOptions(org.id) : null,
    deciding ? listOwnerOptions(org.id) : null,
    deciding ? listRentableProperties(org.id) : null,
    room.status === 'approved' && room.property ? getDraftJob(org.id, room.property.id) : null,
  ])
  const column = BOARD_COLUMNS.find((c) => c.status === room.status)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <BackLink href={`/o/${slug}/incoming`}>Back to the Incoming rooms board</BackLink>
        <PageHeader
          title={roomHeadline(room)}
          summary={
            <span className="flex flex-wrap items-center gap-2">
              <Tag>{column?.label ?? room.status}</Tag>
              <span className="text-sm text-muted">{column?.note}</span>
            </span>
          }
        />
      </div>

      <section className={`flex flex-col gap-3 ${PANEL}`}>
        <h2 className="font-semibold">What the team sent</h2>
        <p className="text-sm text-muted">
          {room.senderName ? `From ${room.senderName}, ` : ''}
          {bangkok(room.createdAt)}
        </p>
        {room.text ? (
          <p className="whitespace-pre-wrap text-sm">{room.text}</p>
        ) : (
          <p className="text-sm text-muted">No text, only photos</p>
        )}
        {room.links.length > 0 && (
          <ul className="flex flex-col gap-1 text-sm">
            {room.links.map((l) => {
              const href = safeHttpUrl(l)
              return href ? (
                <li key={l}>
                  <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all text-accent underline-offset-4 hover:underline">
                    <ExternalLink size={12} aria-hidden />
                    {l}
                  </a>
                </li>
              ) : null
            })}
          </ul>
        )}
        {photos.length > 0 && (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {photos.map((p, i) => (
              <li key={p.path}>
                {p.url ? (
                  <a href={p.url} target="_blank" rel="noopener noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.url} alt={`Photo ${i + 1}`} className="aspect-square w-full rounded-lg border border-border object-cover" />
                  </a>
                ) : (
                  <span className="grid aspect-square place-items-center rounded-lg border border-border text-xs text-muted">
                    Photo {i + 1} could not load
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {room.matchProperty && deciding && (
        <section className={`flex flex-col gap-1 ${PANEL}`}>
          <h2 className="font-semibold">{room.matchKind === 'duplicate' ? 'Claude thinks this is already in Sala' : 'This may already be in Sala'}</h2>
          <p className="text-sm">
            <Link href={`/o/${slug}/properties/${room.matchProperty.id}`} className="text-accent underline-offset-4 hover:underline">
              {room.matchProperty.title}
            </Link>
            {room.matchNote ? ` — ${room.matchNote}` : ''}
          </p>
          <p className="text-sm text-muted">If it is, merge it below rather than adding it again.</p>
        </section>
      )}

      {deciding && buildings && owners && rentable && (
        <>
          <ApproveForm
            slug={slug}
            roomId={room.id}
            parsed={room.parsed}
            photoCount={room.imagePaths.length}
            buildings={buildings.options}
            buildingsCapped={buildings.capped}
            owners={owners.options}
            ownersCapped={owners.capped}
          />
          <MergeForm
            slug={slug}
            roomId={room.id}
            options={rentable.options}
            capped={rentable.capped}
            initialId={room.matchProperty?.id ?? null}
            photoCount={room.imagePaths.length}
          />
          <CloseForm slug={slug} roomId={room.id} />
        </>
      )}

      {room.status === 'approved' && room.property && (
        <section className={`flex flex-col gap-3 ${PANEL}`}>
          <h2 className="font-semibold">Page post</h2>
          <p className="text-sm">
            Added as{' '}
            <Link href={`/o/${slug}/properties/${room.property.id}`} className="text-accent underline-offset-4 hover:underline">
              {room.property.title}
            </Link>
          </p>
          {draft?.scheduledAt ? (
            <div className="flex flex-col gap-2 text-sm">
              <p>
                Scheduled from Telegram for{' '}
                {new Date(draft.scheduledAt).toLocaleString('en-GB', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' })}{' '}
                (Bangkok). It waits in the Page's scheduled posts in Meta Business Suite; Sala adds the English comment once it is live. To change it, press ยกเลิกการตั้งเวลา under it in Telegram.
              </p>
              <p className="whitespace-pre-wrap rounded-lg border border-border p-3">{draft.message}</p>
            </div>
          ) : draft ? (
            <DraftForm slug={slug} roomId={room.id} draft={draft} />
          ) : (
            <p className="text-sm text-muted">
              Claude writes the post on its next run. It shows here for you to read and confirm; nothing is posted before you do.
            </p>
          )}
        </section>
      )}

      {room.status === 'posted' && (
        <section className={`flex flex-col gap-3 ${PANEL}`}>
          <h2 className="font-semibold">On the Page</h2>
          {room.postUrl && safeHttpUrl(room.postUrl) && (
            <a href={safeHttpUrl(room.postUrl)!} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-accent underline-offset-4 hover:underline">
              <ExternalLink size={12} aria-hidden />
              Open the post
            </a>
          )}
          {room.notifiedAt ? (
            <p className="text-sm text-muted">The team was told in Telegram on {bangkok(room.notifiedAt)}.</p>
          ) : (
            <NotifyButton slug={slug} roomId={room.id} />
          )}
        </section>
      )}

      {room.status === 'closed' && (
        <section className={`flex flex-col gap-1 ${PANEL}`}>
          <h2 className="font-semibold">Closed</h2>
          <p className="text-sm">{room.closedReason}</p>
          {room.property && (
            <Link href={`/o/${slug}/properties/${room.property.id}`} className="text-sm text-accent underline-offset-4 hover:underline">
              {room.property.title}
            </Link>
          )}
        </section>
      )}
    </div>
  )
}

function bangkok(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso))
}
