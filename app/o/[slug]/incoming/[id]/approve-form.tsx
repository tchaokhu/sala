'use client'

// Approve an Incoming Room as a new Property. The add-Property fields, started
// with what Claude read from the message, so the Member checks rather than
// types. The room's photos come along; there is no picker here.

import { useState } from 'react'
import { BuildingCombobox } from '@/components/BuildingCombobox'
import { OwnerCombobox } from '@/components/OwnerCombobox'
import { Card, Field, INPUT, Notice, PRIMARY_BUTTON, useFormAction } from '@/components/form'
import type { BuildingOption } from '@/lib/buildings'
import type { OwnerOption } from '@/lib/owners'
import type { Parsed } from '@/lib/incoming-rooms'
import { PROPERTY_TYPES, PROPERTY_TYPE_LABELS } from '@/lib/property-input'
import { approveAsNew } from '../actions'

export function ApproveForm({
  slug,
  roomId,
  parsed,
  photoCount,
  buildings,
  buildingsCapped,
  owners,
  ownersCapped,
}: {
  slug: string
  roomId: string
  parsed: Parsed
  photoCount: number
  buildings: BuildingOption[]
  buildingsCapped: boolean
  owners: OwnerOption[]
  ownersCapped: boolean
}) {
  const [result, action, pending] = useFormAction(approveAsNew, 'Approving the room')
  // A typed owner phone that matches one on file picks that Owner instead of
  // making a second one.
  const known = parsed.owner_phone
    ? owners.find((o) => o.phone?.replace(/\D/g, '') === parsed.owner_phone?.replace(/\D/g, ''))
    : undefined
  const [newOwner, setNewOwner] = useState(!known && Boolean(parsed.owner_name))
  const n = (v: number | undefined) => (v === undefined ? '' : String(v))

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="room_id" value={roomId} />
      <input type="hidden" name="status" value="available" />

      <Card title="Approve as a new Property" note="Check what Claude read, fix anything wrong, then save. Nothing is posted yet.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Building" required hint="Not in the list? Keep the typed name and it will be created" wide>
            <BuildingCombobox options={buildings} capped={buildingsCapped} disabled={pending} initialText={parsed.building_name} />
          </Field>
          <Field label="Room number" hint="Leave it blank for a whole house">
            <input type="text" name="room_number" maxLength={40} disabled={pending} defaultValue={parsed.room_number ?? ''} className={INPUT} />
          </Field>
          <Field label="Type" required>
            <select name="property_type" required disabled={pending} defaultValue={parsed.property_type ?? 'condo'} className={INPUT}>
              {PROPERTY_TYPES.map((type) => (
                <option key={type} value={type}>
                  {PROPERTY_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Rent per month (THB)" required>
            <input type="text" inputMode="decimal" name="price_monthly" required disabled={pending} defaultValue={n(parsed.price_monthly)} className={`${INPUT} tabular text-right`} />
          </Field>
          <Field label="Floor">
            <input type="number" name="floor" min={-10} max={200} step={1} disabled={pending} defaultValue={n(parsed.floor)} className={`${INPUT} tabular`} />
          </Field>
          <Field label="Bedrooms">
            <input type="number" name="bedrooms" min={0} max={99} step={1} disabled={pending} defaultValue={n(parsed.bedrooms)} className={`${INPUT} tabular`} />
          </Field>
          <Field label="Bathrooms">
            <input type="number" name="bathrooms" min={0} max={99} step={1} disabled={pending} defaultValue={n(parsed.bathrooms)} className={`${INPUT} tabular`} />
          </Field>
          <Field label="Area (sq m)">
            <input type="text" inputMode="decimal" name="area_sqm" disabled={pending} defaultValue={n(parsed.area_sqm)} className={`${INPUT} tabular`} />
          </Field>
          <Field label="Description" wide>
            <textarea name="description" rows={4} maxLength={4000} disabled={pending} defaultValue={parsed.description ?? ''} className={INPUT} />
          </Field>
        </div>
      </Card>

      <Card title="Owner" note={parsed.owner_name ? `The message names ${parsed.owner_name}${parsed.owner_phone ? `, ${parsed.owner_phone}` : ''}` : 'The message names no owner'}>
        <div className="flex gap-4 text-sm">
          <label className="inline-flex items-center gap-2">
            <input type="radio" name="owner_mode" checked={!newOwner} onChange={() => setNewOwner(false)} disabled={pending} />
            On file, or none
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="radio" name="owner_mode" checked={newOwner} onChange={() => setNewOwner(true)} disabled={pending} />
            A new Owner
          </label>
        </div>
        {newOwner ? (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Name" required>
              <input type="text" name="owner_new_name" required maxLength={200} disabled={pending} defaultValue={parsed.owner_name ?? ''} className={INPUT} />
            </Field>
            <Field label="Phone">
              <input type="text" name="owner_new_phone" maxLength={40} disabled={pending} defaultValue={parsed.owner_phone ?? ''} className={INPUT} />
            </Field>
            <Field label="LINE ID">
              <input type="text" name="owner_new_line" maxLength={100} disabled={pending} defaultValue={parsed.owner_line ?? ''} className={INPUT} />
            </Field>
          </div>
        ) : (
          <Field label="Owner" hint="Leave it blank if nobody is on file for this room">
            <OwnerCombobox options={owners} capped={ownersCapped} disabled={pending} initial={known ?? null} />
          </Field>
        )}
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={PRIMARY_BUTTON}>
          {pending ? 'Saving…' : 'Approve as a new Property'}
        </button>
        <span className="text-sm text-muted">
          {photoCount} {photoCount === 1 ? 'photo comes' : 'photos come'} with it
        </span>
        <Notice result={result} />
      </div>
    </form>
  )
}
