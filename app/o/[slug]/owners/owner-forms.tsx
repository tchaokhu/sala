'use client'

// The write half of the Owners pages: adding one on /owners/new, editing and
// deleting on the Owner's own page — the same shape as the Building forms.

import { Trash2 } from 'lucide-react'
import { ConfirmAction } from '@/components/ConfirmAction'
import { Field, INPUT, Notice, PRIMARY_BUTTON, useFormAction } from '@/components/form'
import { PANEL } from '@/components/styles'
import type { OwnerDetail, OwnerRow } from '@/lib/owners'
import { createOwner, deleteOwner, updateOwner } from './actions'

export function CreateOwnerForm({ slug }: { slug: string }) {
  const [result, action, pending] = useFormAction(createOwner)

  return (
    <form action={action} className={`flex flex-col gap-4 ${PANEL}`}>
      {/* Names which Org to resolve. It is not where the Org comes from — the
          action reads that from the session through requireMember (ADR 0002). */}
      <input type="hidden" name="slug" value={slug} />
      <Fields pending={pending} />

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={PRIMARY_BUTTON}>
          {pending ? 'Saving…' : 'Save Owner'}
        </button>
        <Notice result={result} />
      </div>
    </form>
  )
}

export function EditOwnerForm({
  slug,
  owner,
  readOnly,
}: {
  slug: string
  owner: OwnerDetail
  /** View mode: every field shown, none editable, no Save. The browser's own
   *  <fieldset disabled> does it, so nothing inside can be missed. */
  readOnly?: boolean
}) {
  const [result, action, pending] = useFormAction(updateOwner)

  return (
    <form action={action} className={`flex flex-col gap-4 ${PANEL}`}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="owner_id" value={owner.id} />
      <fieldset disabled={readOnly} className="contents">
        <Fields pending={pending} owner={owner} />
      </fieldset>

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className={PRIMARY_BUTTON}>
            {pending ? 'Saving…' : 'Save changes'}
          </button>
          <Notice result={result} />
        </div>
      )}
    </form>
  )
}

/** Delete, through the one confirm dialog. On the Owner's page and on their row
 *  in the list. It says what it strands, with the number (CLAUDE.md). */
export function DeleteOwnerForm({
  slug,
  owner,
  compact,
}: {
  slug: string
  owner: Pick<OwnerRow, 'id' | 'name' | 'propertyCount'>
  compact?: boolean
}) {
  return (
    <ConfirmAction
      action={deleteOwner}
      fields={{ slug, owner_id: owner.id }}
      triggerLabel={`Delete ${owner.name}`}
      trigger={
        <>
          <Trash2 size={14} aria-hidden />
          {compact ? 'Delete' : 'Delete Owner'}
        </>
      }
      title="Delete Owner"
    >
      <p>
        Delete <span className="font-semibold">{owner.name}</span>?
      </p>
      <p>
        {owner.propertyCount > 0 ? (
          <>
            The <span className="tabular font-semibold">{owner.propertyCount}</span>{' '}
            {owner.propertyCount === 1 ? 'Property' : 'Properties'} they own will stay, with no Owner
            on file.
          </>
        ) : (
          'They own no Properties.'
        )}
      </p>
    </ConfirmAction>
  )
}

/** The same fields, for adding and for editing. */
function Fields({ pending, owner }: { pending: boolean; owner?: OwnerDetail }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Name" required>
        <input
          type="text"
          name="name"
          required
          maxLength={200}
          disabled={pending}
          defaultValue={owner?.name ?? ''}
          placeholder="e.g. Somchai Rattanakul"
          className={INPUT}
        />
      </Field>

      <Field label="Phone">
        <input
          type="tel"
          name="phone"
          maxLength={40}
          disabled={pending}
          defaultValue={owner?.phone ?? ''}
          placeholder="081 234 5678"
          className={`${INPUT} tabular`}
        />
      </Field>

      <Field label="Email">
        <input
          type="email"
          name="email"
          maxLength={200}
          disabled={pending}
          defaultValue={owner?.email ?? ''}
          className={INPUT}
        />
      </Field>

      <Field label="LINE ID">
        <input
          type="text"
          name="line_id"
          maxLength={100}
          disabled={pending}
          defaultValue={owner?.lineId ?? ''}
          className={INPUT}
        />
      </Field>

      <Field label="Facebook link" wide>
        <input
          type="url"
          name="facebook_url"
          maxLength={2000}
          disabled={pending}
          defaultValue={owner?.facebookUrl ?? ''}
          placeholder="https://facebook.com/…"
          className={INPUT}
        />
      </Field>

      <Field label="Note" wide>
        <textarea
          name="note"
          rows={3}
          maxLength={2000}
          disabled={pending}
          defaultValue={owner?.note ?? ''}
          placeholder="How they prefer to be contacted, who else to call"
          className={INPUT}
        />
      </Field>

      {/* What a contract prints (ADR 0019). Optional; Make contract can fill
          them in too. */}
      <p className="text-sm font-semibold text-ink sm:col-span-2">For contracts</p>

      <Field label="ID card or passport number">
        <input
          type="text"
          name="id_card"
          maxLength={40}
          autoComplete="off"
          disabled={pending}
          defaultValue={owner?.idCard ?? ''}
          className={`${INPUT} tabular`}
        />
      </Field>

      <Field label="Bank">
        <input
          type="text"
          name="bank_name"
          maxLength={100}
          disabled={pending}
          defaultValue={owner?.bankName ?? ''}
          placeholder="e.g. Kasikornbank"
          className={INPUT}
        />
      </Field>

      <Field label="Account number">
        <input
          type="text"
          name="bank_account_no"
          maxLength={40}
          autoComplete="off"
          disabled={pending}
          defaultValue={owner?.bankAccountNo ?? ''}
          className={`${INPUT} tabular`}
        />
      </Field>

      <Field label="Account name">
        <input
          type="text"
          name="bank_account_name"
          maxLength={200}
          disabled={pending}
          defaultValue={owner?.bankAccountName ?? ''}
          className={INPUT}
        />
      </Field>

      <Field label="Address" wide>
        <textarea
          name="address"
          rows={2}
          maxLength={500}
          disabled={pending}
          defaultValue={owner?.address ?? ''}
          className={INPUT}
        />
      </Field>
    </div>
  )
}
