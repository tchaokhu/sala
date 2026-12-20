'use server'

// What a Member does with an Incoming Room (ADR 0020): approve it as a new
// Property, merge it into one already here, close it, and later confirm its
// Page post. Each begins with requireMember, as every write in Sala does
// (ADR 0002); the Org comes from the session and the slug, never the form.
//
// The room's photos are already in sala-images under the Org's prefix, put
// there by the bot. Approving copies them under the Property, so the room keeps
// its own copy and deleting either leaves the other whole.

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { createClient, currentUser, requireMember } from '@/lib/supabase-server'
import { cleanText } from '@/lib/validate'
import {
  composePropertyTitle,
  number,
  parseBuildingChoice,
  parsePropertyForm,
  MAX_IMAGES,
  MAX_PRICE,
} from '@/lib/property-input'
import { parseOwnerForm } from '@/lib/owner-input'
import { resolveBuilding, UnknownBuildingError } from '@/lib/buildings'
import { ownerBelongsToOrg } from '@/lib/owners'
import { BUCKET, discard } from '@/lib/property-storage'
import { DECIDABLE, type IncomingStatus } from '@/lib/incoming-rooms'
import type { ActionResult } from '@/lib/action-result'
import { flash } from '@/lib/flash'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_REASON = 200
const MAX_POST = 5000

function failed(what: string, err: unknown): ActionResult {
  console.error(`[incoming] ${what}:`, err)
  return { ok: false, message: `${what} failed. Try again, and tell your administrator if it keeps failing.` }
}

async function memberAndRoom(formData: FormData) {
  const slug = cleanText(formData.get('slug'), 40)
  const roomId = cleanText(formData.get('room_id'), 40)
  if (!slug) return { error: { ok: false, message: 'Org not found' } as ActionResult }
  const org = await requireMember(slug)
  if (!UUID.test(roomId)) return { error: { ok: false, message: 'That room was not found. Open it from the board again.' } as ActionResult }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('incoming_rooms')
    .select('id, status, links, image_paths, property_id')
    .eq('org_id', org.id)
    .eq('id', roomId)
    .maybeSingle()
  if (error) return { error: failed('Reading the room', error) }
  if (!data) return { error: { ok: false, message: 'That room was not found. Open it from the board again.' } as ActionResult }
  const room = data as { id: string; status: IncomingStatus; links: string[]; image_paths: string[]; property_id: string | null }
  return { slug, org, supabase, room }
}

const ALREADY_DECIDED: ActionResult = {
  ok: false,
  message: 'Someone has already decided this room. Reload the page to see what happened to it.',
}

/** Copy the room's photos under a Property, keeping their order. */
async function copyPhotos(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  propertyId: string,
  from: string[],
  name: (index: number) => string,
): Promise<string[]> {
  const copied: string[] = []
  try {
    await Promise.all(
      from.map(async (src, index) => {
        const ext = src.split('.').pop() ?? 'jpg'
        const dest = `${orgId}/${propertyId}/${name(index)}.${ext}`
        const { error } = await supabase.storage.from(BUCKET).copy(src, dest)
        if (error) throw error
        copied[index] = dest
      }),
    )
  } catch (err) {
    await discard(supabase, copied.filter(Boolean))
    throw err
  }
  return copied
}

async function markDecided(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  roomId: string,
  values: Record<string, unknown>,
): Promise<boolean> {
  const user = await currentUser()
  const { data, error } = await supabase
    .from('incoming_rooms')
    .update({ ...values, decided_at: new Date().toISOString(), decided_by: user?.id ?? null })
    .eq('org_id', orgId)
    .eq('id', roomId)
    .in('status', DECIDABLE as string[])
    .select('id')
  if (error) throw error
  return (data ?? []).length === 1
}

/** A new Property from the room: the add-Property rules, with the room's photos. */
export async function approveAsNew(formData: FormData): Promise<ActionResult> {
  const got = await memberAndRoom(formData)
  if ('error' in got) return got.error as ActionResult
  const { slug, org, supabase, room } = got
  if (!DECIDABLE.includes(room.status)) return ALREADY_DECIDED

  const parsed = parsePropertyForm(formData)
  if (!parsed.ok) return parsed
  const choice = parseBuildingChoice(formData)
  if (!choice.ok) return choice

  // An Owner from the list, or a new one typed on this form. Not both.
  const newOwnerName = cleanText(formData.get('owner_new_name'), 200)
  let ownerId = parsed.values.owner_id
  if (ownerId && newOwnerName) {
    return { ok: false, message: 'Pick an Owner from the list or type a new one, not both' }
  }
  if (ownerId && !(await ownerBelongsToOrg(org.id, ownerId))) {
    return { ok: false, message: 'The Owner you chose was not found. Choose it again.' }
  }

  let building: { id: string; name: string }
  try {
    building = await resolveBuilding(org.id, choice.values)
  } catch (err) {
    if (err instanceof UnknownBuildingError) {
      return { ok: false, message: 'The Building you chose was not found. Choose it again.' }
    }
    return failed('Adding the Building', err)
  }

  if (newOwnerName) {
    const owner = parseOwnerForm({
      get: (k: string) =>
        k === 'name' ? newOwnerName : k === 'phone' ? formData.get('owner_new_phone') : k === 'line_id' ? formData.get('owner_new_line') : null,
    })
    if (!owner.ok) return owner
    const { data, error } = await supabase
      .from('owners')
      .insert({ org_id: org.id, ...owner.values })
      .select('id')
      .single()
    if (error) return failed('Adding the Owner', error)
    ownerId = data.id as string
  }

  const id = crypto.randomUUID()
  let images: string[]
  try {
    images = await copyPhotos(supabase, org.id, id, room.image_paths.slice(0, MAX_IMAGES), (i) => String(i))
  } catch (err) {
    return failed('Copying the photos', err)
  }

  const title = composePropertyTitle(building.name, parsed.values.room_number)
  const { error } = await supabase.from('properties').insert({
    id,
    org_id: org.id,
    building_id: building.id,
    title,
    ...parsed.values,
    owner_id: ownerId,
    images,
    source_url: room.links[0] ?? null,
  })
  if (error) {
    await discard(supabase, images)
    return failed('Adding the Property', error)
  }

  try {
    if (!(await markDecided(supabase, org.id, room.id, { status: 'approved', property_id: id }))) {
      await supabase.from('properties').delete().eq('org_id', org.id).eq('id', id)
      await discard(supabase, images)
      return ALREADY_DECIDED
    }
  } catch (err) {
    return failed('Saving the decision', err)
  }

  revalidatePath(`/o/${slug}/incoming`)
  revalidatePath(`/o/${slug}/properties`)
  revalidatePath(`/o/${slug}`)
  await flash('Room approved', title)
  redirect(`/o/${slug}/incoming/${room.id}`)
}

/** The room is a Property already here: make it available again, add the new
 *  photos, and either post it again or close the room. */
export async function mergeInto(formData: FormData): Promise<ActionResult> {
  const got = await memberAndRoom(formData)
  if ('error' in got) return got.error as ActionResult
  const { slug, org, supabase, room } = got
  if (!DECIDABLE.includes(room.status)) return ALREADY_DECIDED

  const propertyId = cleanText(formData.get('property_id'), 40)
  if (!UUID.test(propertyId)) return { ok: false, message: 'Pick the Property this room already is' }

  const priceRead = number(formData.get('price_monthly'), { label: 'The new rent', min: 1, max: MAX_PRICE })
  if (!priceRead.ok) return priceRead
  const price = priceRead.values
  const postAgain = formData.get('post_again') === 'on'

  const { data: prop, error: readError } = await supabase
    .from('properties')
    .select('id, title, images, rentals(id)')
    .eq('org_id', org.id)
    .eq('id', propertyId)
    .eq('rentals.status', 'active')
    .maybeSingle()
  if (readError) return failed('Reading the Property', readError)
  if (!prop) return { ok: false, message: 'The Property you chose was not found. Choose it again.' }
  if ((prop.rentals as unknown[] | null)?.length) {
    return { ok: false, message: 'That Property has an active Rental. End the Rental first, then merge the room.' }
  }

  const room8 = room.id.slice(0, 8)
  const roomForPhotos = Math.max(0, MAX_IMAGES - (prop.images?.length ?? 0))
  let added: string[]
  try {
    added = await copyPhotos(supabase, org.id, prop.id, room.image_paths.slice(0, roomForPhotos), (i) => `in-${room8}-${i}`)
  } catch (err) {
    return failed('Copying the photos', err)
  }

  const { error: updateError } = await supabase
    .from('properties')
    .update({
      status: 'available',
      images: [...(prop.images ?? []), ...added],
      ...(price === null ? {} : { price_monthly: price }),
    })
    .eq('org_id', org.id)
    .eq('id', prop.id)
  if (updateError) {
    await discard(supabase, added)
    return failed('Updating the Property', updateError)
  }

  try {
    const decided = postAgain
      ? { status: 'approved', property_id: prop.id }
      : { status: 'closed', property_id: prop.id, closed_reason: `Merged into ${prop.title}` }
    if (!(await markDecided(supabase, org.id, room.id, decided))) return ALREADY_DECIDED
  } catch (err) {
    return failed('Saving the decision', err)
  }

  revalidatePath(`/o/${slug}/incoming`)
  revalidatePath(`/o/${slug}/properties`)
  await flash('Room merged', prop.title)
  redirect(`/o/${slug}/incoming/${room.id}`)
}

/** Not a room for us. The reason is what the sender sees when they ask. */
export async function closeRoom(formData: FormData): Promise<ActionResult> {
  const got = await memberAndRoom(formData)
  if ('error' in got) return got.error as ActionResult
  const { slug, org, supabase, room } = got
  if (!DECIDABLE.includes(room.status)) return ALREADY_DECIDED

  const reason = cleanText(formData.get('reason'), MAX_REASON)
  if (!reason) return { ok: false, message: 'Say why, in a few words — the team sees it when they ask' }

  try {
    if (!(await markDecided(supabase, org.id, room.id, { status: 'closed', closed_reason: reason }))) return ALREADY_DECIDED
  } catch (err) {
    return failed('Closing the room', err)
  }
  revalidatePath(`/o/${slug}/incoming`)
  return { ok: true, message: 'Room closed', detail: reason }
}

function readPost(formData: FormData): { message: string; comment: string | null } | ActionResult {
  const message = cleanText(formData.get('message'), MAX_POST)
  if (!message) return { ok: false, message: 'The post needs some text' }
  return { message, comment: cleanText(formData.get('comment'), MAX_POST) || null }
}

/** Keep edits to the draft without posting it. */
export async function saveDraft(formData: FormData): Promise<ActionResult> {
  const got = await memberAndRoom(formData)
  if ('error' in got) return got.error as ActionResult
  const { slug, org, supabase, room } = got
  const post = readPost(formData)
  if ('ok' in post) return post
  const jobId = cleanText(formData.get('job_id'), 40)
  if (!UUID.test(jobId) || !room.property_id) return { ok: false, message: 'That draft was not found. Reload the page.' }

  const { data, error } = await supabase
    .from('fb_post_jobs')
    .update(post)
    .eq('org_id', org.id)
    .eq('id', jobId)
    .eq('property_id', room.property_id)
    .eq('status', 'draft')
    .select('id')
  if (error) return failed('Saving the draft', error)
  if (!data?.length) return { ok: false, message: 'That draft has already been posted or removed. Reload the page.' }
  revalidatePath(`/o/${slug}/incoming/${room.id}`)
  return { ok: true, message: 'Draft saved' }
}

/**
 * Publish the draft. Moving it from `draft` to `pending` is the approval ADR
 * 0018 describes; the call to `fb-post` only carries it out, and the trigger
 * in 0027 marks the room posted when it is done. Then the bot replies in the
 * group with the link.
 */
export async function confirmPost(formData: FormData): Promise<ActionResult> {
  const got = await memberAndRoom(formData)
  if ('error' in got) return got.error as ActionResult
  const { slug, org, supabase, room } = got
  if (room.status !== 'approved' || !room.property_id) {
    return { ok: false, message: 'This room is not waiting for a post. Reload the page.' }
  }
  const post = readPost(formData)
  if ('ok' in post) return post
  const jobId = cleanText(formData.get('job_id'), 40)
  if (!UUID.test(jobId)) return { ok: false, message: 'That draft was not found. Reload the page.' }

  const { data, error } = await supabase
    .from('fb_post_jobs')
    .update({ ...post, status: 'pending' })
    .eq('org_id', org.id)
    .eq('id', jobId)
    .eq('property_id', room.property_id)
    .eq('status', 'draft')
    .select('id')
  if (error) return failed('Confirming the post', error)
  if (!data?.length) return { ok: false, message: 'That draft has already been posted or removed. Reload the page.' }

  const { data: res, error: callError } = await supabase.functions.invoke('fb-post', { body: { job_id: jobId } })
  revalidatePath(`/o/${slug}/incoming`)
  revalidatePath(`/o/${slug}/incoming/${room.id}`)
  if (callError || !res?.ok) {
    console.error('[incoming] fb-post:', callError ?? res)
    return {
      ok: false,
      message: 'The post was confirmed but Facebook did not take it. It is saved as a failed job; ask Claude to look before trying again, so it is not posted twice.',
    }
  }

  const told = await supabase.functions.invoke('telegram-intake', { body: { action: 'notify', room_id: room.id } })
  if (told.error || !told.data?.ok) console.error('[incoming] notify:', told.error ?? told.data)
  return {
    ok: true,
    message: 'Post published',
    detail: told.error || !told.data?.ok ? 'The team was not told yet — use Tell the team on the room' : 'The team was told in Telegram',
  }
}

/**
 * Send the draft to Telegram to read (ADR 0021). It goes to the one review chat
 * the bot is set up with, and is sent again even if it went before: Save draft
 * first, so what arrives is what is in the form.
 */
export async function sendDraftToTelegram(formData: FormData): Promise<ActionResult> {
  const got = await memberAndRoom(formData)
  if ('error' in got) return got.error as ActionResult
  const { slug, supabase, room } = got
  const jobId = cleanText(formData.get('job_id'), 40)
  if (!UUID.test(jobId)) return { ok: false, message: 'That draft was not found. Reload the page.' }
  const { data, error } = await supabase.functions.invoke('telegram-intake', {
    body: { action: 'review', job_id: jobId, resend: true },
  })
  if (error || !data?.ok) {
    console.error('[incoming] review:', error ?? data)
    const status = (error as { context?: { status?: number } } | null)?.context?.status
    if (status === 409) {
      return { ok: false, message: 'No review chat is set. Send /start to the bot in a private chat, then put that id in TELEGRAM_REVIEW_CHAT_ID.' }
    }
    return { ok: false, message: 'The bot could not send the draft. Check you have started a private chat with it, then try again.' }
  }
  revalidatePath(`/o/${slug}/incoming/${room.id}`)
  return { ok: true, message: 'Draft sent to Telegram', detail: 'Only what is saved goes: save your edits first' }
}

/** Reply in the group with the post link, for when the first try did not go. */
export async function notifyTeam(formData: FormData): Promise<ActionResult> {
  const got = await memberAndRoom(formData)
  if ('error' in got) return got.error as ActionResult
  const { slug, supabase, room } = got
  if (room.status !== 'posted') return { ok: false, message: 'This room is not posted yet' }
  const { data, error } = await supabase.functions.invoke('telegram-intake', { body: { action: 'notify', room_id: room.id } })
  if (error || !data?.ok) {
    console.error('[incoming] notify:', error ?? data)
    return { ok: false, message: 'The bot could not reply in the group. Check the bot is still in the group, then try again.' }
  }
  revalidatePath(`/o/${slug}/incoming/${room.id}`)
  return { ok: true, message: 'Team told', detail: data.already ? 'They had been told already' : undefined }
}

/** Point the Telegram bot at Sala for this Org. The function checks the
 *  caller is an Org admin on their own session. */
export async function connectBot(formData: FormData): Promise<ActionResult> {
  const slug = cleanText(formData.get('slug'), 40)
  if (!slug) return { ok: false, message: 'Org not found' }
  const org = await requireMember(slug)
  const supabase = await createClient()
  const { data, error } = await supabase.functions.invoke('telegram-intake', { body: { action: 'connect', org_id: org.id } })
  if (error || !data?.ok) {
    console.error('[incoming] connect:', error ?? data)
    const status = (error as { context?: { status?: number } } | null)?.context?.status
    if (status === 403) return { ok: false, message: 'Only an Org admin can connect the bot' }
    return {
      ok: false,
      message: 'The bot could not be connected. Check TELEGRAM_BOT_TOKEN is set in Supabase Edge Function secrets, then try again.',
    }
  }
  return {
    ok: true,
    message: 'Bot connected',
    detail: [
      data.group_set
        ? `@${data.bot_username} now files rooms from the team group.`
        : `@${data.bot_username} is listening. Send /start in the team group to get its id for TELEGRAM_GROUP_ID.`,
      data.review_set
        ? 'Draft posts go to the review chat.'
        : 'To read draft posts in Telegram, send the bot /start in a private chat and put that id in TELEGRAM_REVIEW_CHAT_ID.',
    ].join(' '),
  }
}
