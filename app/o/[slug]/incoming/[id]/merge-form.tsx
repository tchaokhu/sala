'use client'

// The room is a Property Sala already has. Merging makes that Property
// available again with the new photos, and either queues a new Page post or
// closes the room if the post that is up is still good.

import { BUTTON, Card, Field, INPUT, Notice, useFormAction } from '@/components/form'
import { PropertyCombobox } from '@/components/PropertyCombobox'
import type { RentableProperty } from '@/lib/rentals'
import { mergeInto } from '../actions'

export function MergeForm({
  slug,
  roomId,
  options,
  capped,
  initialId,
  photoCount,
}: {
  slug: string
  roomId: string
  options: RentableProperty[]
  capped: boolean
  initialId: string | null
  photoCount: number
}) {
  const [result, action, pending] = useFormAction(mergeInto, 'Merging the room')
  const initial = options.find((o) => o.id === initialId) ?? null
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="room_id" value={roomId} />
      <Card title="Or merge into a Property already here" note="It becomes Available again and gets this room's photos, up to 20 in all">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Property" required wide>
            <PropertyCombobox options={options} capped={capped} disabled={pending} initial={initial} />
          </Field>
          <Field label="New rent (THB)" hint="Leave it blank to keep the rent on file">
            <input type="text" inputMode="decimal" name="price_monthly" disabled={pending} className={`${INPUT} tabular text-right`} />
          </Field>
          <label className="inline-flex items-center gap-2 self-end text-sm">
            <input type="checkbox" name="post_again" defaultChecked disabled={pending} />
            Post it on the Page again
          </label>
        </div>
      </Card>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={BUTTON}>
          {pending ? 'Merging…' : 'Merge into this Property'}
        </button>
        <span className="text-sm text-muted">
          {photoCount} {photoCount === 1 ? 'photo' : 'photos'} to add
        </span>
        <Notice result={result} />
      </div>
    </form>
  )
}
