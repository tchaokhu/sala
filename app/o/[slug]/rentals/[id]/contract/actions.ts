'use server'

// Make contract's one write (ADR 0019), called once the documents have
// downloaded: what the ticked Save boxes keep, and a Contract Draft per
// template so the Rental page can say a contract was made.
//
// Membership first and the Org from that gate (ADR 0002). Which Tenant and
// which Owner are saved to is read off the Rental under the Org — never taken
// from the form. The values are identity and bank numbers: nothing below logs
// or returns them; failures are logged by Rental id.

import { revalidatePath } from 'next/cache'
import { createClient, currentUser, requireMember } from '@/lib/supabase-server'
import { cleanText } from '@/lib/validate'
import { MAX_CONTRACT_TEMPLATES, parseContractSave } from '@/lib/contract-pack'
import { sha256Hex } from '@/lib/contract-drafts'
import { embeddedOne } from '@/lib/properties'
import { getTemplateFile } from '@/lib/template-source'
import type { ActionResult } from '@/lib/action-result'

const INCOMPLETE: ActionResult = { ok: false, message: 'The request was incomplete. Try again.' }
const RENTAL_NOT_FOUND: ActionResult = {
  ok: false,
  message: 'This Rental was not found — it may have been deleted. Go back to the Rentals list and try again.',
}

function failed(what: string, rentalId: string, err: unknown): ActionResult {
  console.error(`[contracts] ${what} for rental ${rentalId}:`, (err as { code?: string })?.code ?? (err as Error)?.name)
  return {
    ok: false,
    message: `The documents downloaded, but ${what} failed. Try Make contract again, and tell your administrator if it keeps failing.`,
  }
}

/** Fields: `slug`, `rental_id`, `template` (one per template, up to six),
 *  and what parseContractSave reads. */
export async function finishContract(formData: FormData): Promise<ActionResult> {
  const slug = cleanText(formData.get('slug'), 40)
  const rentalId = cleanText(formData.get('rental_id'), 40)
  const templateIds = [...new Set(formData.getAll('template').map((v) => cleanText(v, 40)).filter(Boolean))]
  if (!slug || !rentalId || templateIds.length === 0 || templateIds.length > MAX_CONTRACT_TEMPLATES) return INCOMPLETE

  const org = await requireMember(slug)

  const parsed = parseContractSave(formData)
  if (!parsed.ok) return parsed
  const save = parsed.values

  const supabase = await createClient()

  let rental: { tenant_id: string | null; properties: { owner_id: string | null } | { owner_id: string | null }[] | null } | null
  let userId: string | null
  try {
    ;[rental, userId] = await Promise.all([
      supabase
        .from('rentals')
        .select('tenant_id, properties(owner_id)')
        .eq('id', rentalId)
        .eq('org_id', org.id)
        .maybeSingle()
        .then(({ data, error }) => {
          if (error) throw error
          return data as typeof rental
        }),
      currentUser().then((u) => u?.id ?? null),
    ])
  } catch (err) {
    return failed('reading the Rental', rentalId, err)
  }
  if (!rental) return RENTAL_NOT_FOUND
  const tenantId = rental.tenant_id
  const ownerId = embeddedOne(rental.properties)?.owner_id ?? null

  // The templates are re-read, not trusted from the form: the draft records
  // the file that was actually filled, by hash.
  let templates: { id: string; title: string; hash: string }[]
  try {
    const files = await Promise.all(templateIds.map((id) => getTemplateFile(org.id, id)))
    if (files.some((f) => f === null)) {
      return { ok: false, message: 'One of the templates was not found — it may have been deleted. Reload the page.' }
    }
    templates = files.map((f) => ({ id: f!.id, title: f!.title, hash: sha256Hex(f!.bytes) }))
  } catch (err) {
    return failed('reading the templates', rentalId, err)
  }

  const saved: string[] = []
  try {
    if (save.tenant && tenantId) {
      const { error } = await supabase.from('tenants').update(save.tenant).eq('id', tenantId).eq('org_id', org.id)
      if (error) throw error
      saved.push('Tenant')
    }
    if (save.owner && ownerId) {
      const { error } = await supabase.from('owners').update(save.owner).eq('id', ownerId).eq('org_id', org.id)
      if (error) throw error
      saved.push('Owner')
    }
    if (save.rental) {
      const { error } = await supabase.from('rentals').update(save.rental).eq('id', rentalId).eq('org_id', org.id)
      if (error) throw error
    }
  } catch (err) {
    return failed('saving the details', rentalId, err)
  }

  const { error } = await supabase.from('contract_drafts').insert(
    templates.map((t) => ({
      org_id: org.id,
      rental_id: rentalId,
      template_id: t.id,
      template_title: t.title,
      template_sha256: t.hash,
      made_by: userId,
    })),
  )
  if (error) return failed('recording the contract', rentalId, error)

  revalidatePath(`/o/${slug}/rentals/${rentalId}`)
  if (saved.includes('Owner') && ownerId) revalidatePath(`/o/${slug}/owners/${ownerId}`)

  const n = templates.length
  return {
    ok: true,
    message: `${n === 1 ? 'Document' : 'Documents'} made`,
    detail: saved.length ? `${saved.join(' and ')} details saved` : templates.map((t) => t.title).join(', '),
  }
}
