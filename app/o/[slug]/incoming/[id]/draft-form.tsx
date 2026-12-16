'use client'

// The Page post Claude drafted, to read, edit and confirm. Confirm publishes it
// to the Page through fb-post (ADR 0018) and tells the team in Telegram;
// Save keeps the edits without posting.

import { BUTTON, Field, INPUT, Notice, PRIMARY_BUTTON, useFormAction } from '@/components/form'
import type { DraftJob } from '@/lib/incoming-rooms'
import { confirmPost, saveDraft } from '../actions'

export function DraftForm({ slug, roomId, draft }: { slug: string; roomId: string; draft: DraftJob }) {
  const [saved, save, saving] = useFormAction(saveDraft)
  const [posted, post, posting] = useFormAction(confirmPost, 'Posting to the Page')
  const pending = saving || posting
  return (
    <form className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="room_id" value={roomId} />
      <input type="hidden" name="job_id" value={draft.id} />
      <Field label="Post (Thai)" required>
        <textarea name="message" rows={10} maxLength={5000} required disabled={pending} defaultValue={draft.message} className={INPUT} />
      </Field>
      <Field label="First comment (English)">
        <textarea name="comment" rows={6} maxLength={5000} disabled={pending} defaultValue={draft.comment ?? ''} className={INPUT} />
      </Field>
      <p className="text-sm text-muted">
        {draft.imageCount} {draft.imageCount === 1 ? 'photo' : 'photos'} go with the post, cover first.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" formAction={post} disabled={pending} className={PRIMARY_BUTTON}>
          {posting ? 'Posting…' : 'Confirm and post to the Page'}
        </button>
        <button type="submit" formAction={save} disabled={pending} className={BUTTON}>
          {saving ? 'Saving…' : 'Save draft'}
        </button>
        <Notice result={posted} />
        <Notice result={saved} />
      </div>
    </form>
  )
}
