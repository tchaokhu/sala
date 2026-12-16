'use client'

import { BUTTON, Notice, useFormAction } from '@/components/form'
import { notifyTeam } from '../actions'

/** Shown only while the team has not been told: the reply after posting did not go. */
export function NotifyButton({ slug, roomId }: { slug: string; roomId: string }) {
  const [result, action, pending] = useFormAction(notifyTeam, 'Telling the team')
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="room_id" value={roomId} />
      <span className="text-sm text-muted">The team has not been told yet.</span>
      <button type="submit" disabled={pending} className={BUTTON}>
        {pending ? 'Sending…' : 'Tell the team in Telegram'}
      </button>
      <Notice result={result} />
    </form>
  )
}
