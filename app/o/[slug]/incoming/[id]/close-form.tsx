'use client'

// Close a room that will not become a Property. The reason is what the sender
// reads when they ask the bot for their rooms' status.

import { Field, INPUT, Notice, useFormAction } from '@/components/form'
import { PANEL, WARN_BUTTON } from '@/components/styles'
import { closeRoom } from '../actions'

const REASONS = ['Already in Sala', 'Not a room for rent', 'Owner is not renting it now', 'Not enough details']

export function CloseForm({ slug, roomId }: { slug: string; roomId: string }) {
  const [result, action, pending] = useFormAction(closeRoom, 'Closing the room')
  return (
    <form action={action} className={`flex flex-col gap-3 ${PANEL}`}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="room_id" value={roomId} />
      <h2 className="font-semibold">Or close it</h2>
      <Field label="Why" required hint="The team sees this when they ask the bot">
        <input type="text" name="reason" required maxLength={200} list="incoming-close-reasons" disabled={pending} className={INPUT} />
      </Field>
      <datalist id="incoming-close-reasons">
        {REASONS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={WARN_BUTTON}>
          {pending ? 'Closing…' : 'Close this room'}
        </button>
        <Notice result={result} />
      </div>
    </form>
  )
}
