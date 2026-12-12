'use client'

// Where this room has been advertised: the channels it is posted on, each with
// its link and date, and a dialog to add, change or remove one.
//
// It used to be a tick-list with its own "Save channels" button, drawn right
// under the Property form's "Save changes". Two save buttons for one page read
// as one too many (user, 2026-12-12), so every change now happens in a dialog
// and is saved there, and the page itself only lists what is up.
//
// The data model is the same as before: a Posting exists only where the
// advertisement does (0011), so removing one deletes the row. Every dialog
// still posts the whole list as a single JSON field to `updatePostings`, built
// from what is stored plus the one change, and `parsePostingsField` in
// lib/postings.ts is the other half of that contract. Postings on a Platform
// that has since gone inactive ride along untouched.

import { startTransition, useEffect, useState } from 'react'
import Link from 'next/link'
import { ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react'
import { Dialog } from '@/components/Dialog'
import { ConfirmAction, DELETE_TRIGGER } from '@/components/ConfirmAction'
import { BUTTON, Field, INPUT, Notice, PRIMARY_BUTTON, useFormAction } from '@/components/form'
import { formatDateThai } from '@/lib/format'
import type { PlatformOption } from '@/lib/platforms'
import type { PostingInput, PostingRow } from '@/lib/postings'
import { updatePostings } from '@/app/o/[slug]/properties/[id]/actions'
import { PANEL, ROW_LINK } from './styles'

/** The stored Postings, as the action reads them, with one changed. */
function payloadWith(
  current: PostingRow[],
  change: { set?: PostingInput; removePlatformId?: string },
): string {
  const rows: PostingInput[] = current
    .filter((p) => p.platformId !== change.removePlatformId && p.platformId !== change.set?.platformId)
    .map((p) => ({ platformId: p.platformId, postUrl: p.postUrl, postedOn: p.postedOn }))
  if (change.set) rows.push(change.set)
  return JSON.stringify(rows)
}

type Editing = { mode: 'add' } | { mode: 'edit'; posting: PostingRow }

export function PostingChecklist({
  slug,
  propertyId,
  platforms,
  capped,
  current,
  today,
  readOnly = false,
}: {
  slug: string
  propertyId: string
  platforms: PlatformOption[]
  capped: boolean
  current: PostingRow[]
  /** Bangkok's today, resolved on the server — a browser in another timezone
   *  must not decide what "today" means (CLAUDE.md). */
  today: string
  /** Viewing the Property rather than editing it: the list without its buttons. */
  readOnly?: boolean
}) {
  const [editing, setEditing] = useState<Editing | null>(null)
  const [pending, setPending] = useState(false)

  const posted = new Set(current.map((p) => p.platformId))
  const unposted = platforms.filter((p) => !posted.has(p.id))

  if (platforms.length === 0 && current.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-surface p-6 text-center">
        <p className="font-semibold">No channels yet</p>
        <p className="mt-1 text-sm text-muted">
          Add the places you advertise — Facebook, Livinginsider, a LINE group — on the
          <Link
            href={`/o/${slug}/platforms`}
            className="ml-1 text-accent underline-offset-4 hover:underline"
          >
            Platforms page
          </Link>
          , then come back and add them here.
        </p>
      </div>
    )
  }

  const heading = editing?.mode === 'edit' ? `Edit ${editing.posting.platformName}` : 'Add a channel'

  return (
    <section className={`flex flex-col gap-4 ${PANEL}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Where this room is posted</h2>
          <p className="mt-1 text-sm text-muted">
            {readOnly
              ? 'The channels this room is advertised on.'
              : 'Add a channel once the advertisement is actually up. Removing one takes it off this list.'}
          </p>
        </div>
        {!readOnly && unposted.length > 0 && (
          <button
            type="button"
            onClick={() => setEditing({ mode: 'add' })}
            className={`${PRIMARY_BUTTON} inline-flex items-center gap-1.5`}
          >
            <Plus size={14} aria-hidden />
            Add a channel
          </button>
        )}
      </div>

      {current.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted">
          Not posted anywhere yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {current.map((p) => (
            <li
              key={p.platformId}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border p-3"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">{p.platformName || 'Unnamed channel'}</span>
                {p.postUrl ? (
                  <a
                    href={p.postUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-w-0 items-center gap-1 text-xs text-accent underline-offset-4 hover:underline"
                  >
                    <span className="truncate">{p.postUrl}</span>
                    <ExternalLink size={12} aria-hidden className="shrink-0" />
                  </a>
                ) : (
                  <span className="text-xs text-muted">No link</span>
                )}
              </div>
              <span className="tabular text-sm text-muted">Posted {formatDateThai(p.postedOn)}</span>
              {!readOnly && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setEditing({ mode: 'edit', posting: p })}
                    aria-label={`Edit ${p.platformName}`}
                    className={ROW_LINK}
                  >
                    <Pencil size={14} aria-hidden />
                    Edit
                  </button>
                  <ConfirmAction
                    action={updatePostings}
                    fields={{
                      slug,
                      property_id: propertyId,
                      postings: payloadWith(current, { removePlatformId: p.platformId }),
                    }}
                    trigger={
                      <>
                        <Trash2 size={14} aria-hidden />
                        Remove
                      </>
                    }
                    triggerClassName={DELETE_TRIGGER}
                    triggerLabel={`Remove ${p.platformName}`}
                    title={`Remove ${p.platformName}?`}
                    confirmLabel="Remove"
                    pendingLabel="Removing…"
                  >
                    <p>
                      Takes {p.platformName} off this room&apos;s list, with its link and date. The
                      advertisement itself stays up on {p.platformName} until you take it down there.
                    </p>
                  </ConfirmAction>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {capped && !readOnly && (
        <p className="text-xs text-muted">
          Showing the first {platforms.length} channels. Manage the rest on the{' '}
          <Link
            href={`/o/${slug}/platforms`}
            className="text-accent underline-offset-4 hover:underline"
          >
            Platforms page
          </Link>
          .
        </p>
      )}

      <Dialog open={editing !== null} onClose={() => setEditing(null)} label={heading} busy={pending}>
        {editing && (
          <div className={`pointer-events-auto flex w-full max-w-md flex-col gap-4 ${PANEL}`}>
            <h2 className="font-semibold">{heading}</h2>
            <PostingForm
              key={editing.mode === 'edit' ? editing.posting.platformId : 'add'}
              slug={slug}
              propertyId={propertyId}
              current={current}
              choices={editing.mode === 'add' ? unposted : []}
              posting={editing.mode === 'edit' ? editing.posting : null}
              today={today}
              onPending={setPending}
              onDone={() => {
                setPending(false)
                setEditing(null)
              }}
              onCancel={() => setEditing(null)}
            />
          </div>
        )}
      </Dialog>
    </section>
  )
}

function PostingForm({
  slug,
  propertyId,
  current,
  choices,
  posting,
  today,
  onPending,
  onDone,
  onCancel,
}: {
  slug: string
  propertyId: string
  current: PostingRow[]
  /** The channels this room is not on yet — what "Add" can pick from. */
  choices: PlatformOption[]
  /** The Posting being changed, or null when adding one. */
  posting: PostingRow | null
  today: string
  onPending: (pending: boolean) => void
  onDone: () => void
  onCancel: () => void
}) {
  const [result, action, pending] = useFormAction(async (formData) => {
    const r = await updatePostings(formData)
    if (r.ok) onDone()
    return r
  })
  useEffect(() => onPending(pending), [pending, onPending])

  const [platformId, setPlatformId] = useState(posting?.platformId ?? choices[0]?.id ?? '')
  const [postUrl, setPostUrl] = useState(posting?.postUrl ?? '')
  const [postedOn, setPostedOn] = useState(posting?.postedOn ?? today)

  const payload = payloadWith(current, {
    set: { platformId, postUrl: postUrl.trim() || null, postedOn: postedOn || today },
  })

  // Submitted by hand rather than through `action=`: React resets a form once
  // its action settles, and a refusal should leave what was typed on screen.
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!platformId) return
        const formData = new FormData(e.currentTarget)
        startTransition(() => action(formData))
      }}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="property_id" value={propertyId} />
      <input type="hidden" name="postings" value={payload} />

      <div className="grid gap-4">
        {!posting && (
          <Field label="Channel" required>
            <select
              value={platformId}
              onChange={(e) => setPlatformId(e.target.value)}
              disabled={pending}
              required
              className={INPUT}
            >
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Link to the post" hint="Optional">
          <input
            type="url"
            value={postUrl}
            onChange={(e) => setPostUrl(e.target.value)}
            disabled={pending}
            placeholder="https://"
            className={INPUT}
          />
        </Field>
        <Field label="Posted on" required>
          <input
            type="date"
            value={postedOn}
            onChange={(e) => setPostedOn(e.target.value)}
            disabled={pending}
            required
            className={`${INPUT} tabular`}
          />
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending || !platformId} className={PRIMARY_BUTTON}>
          {pending ? 'Saving…' : posting ? 'Save' : 'Add channel'}
        </button>
        <button type="button" disabled={pending} onClick={onCancel} className={BUTTON}>
          Cancel
        </button>
        <Notice result={result} />
      </div>
    </form>
  )
}
