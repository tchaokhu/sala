// Make contract's reads and its one write (ADR 0019): the Word templates a
// contract can be made from, and the log of contracts made for a Rental.
//
// A Contract Draft records that documents were made — which template, which
// version of its file (by hash), who and when. It holds no values: what was
// typed into the contract lives in the downloaded file and, when the Save
// boxes were ticked, in the Tenant and Owner records. Nothing here logs.

import 'server-only'
import { createHash } from 'node:crypto'
import { createClient } from './supabase-server'
import { isContractKind, type ChoosableTemplate, type ContractKind } from './contract-pack'

export const CONTRACT_TEMPLATES_LIMIT = 100
export const CONTRACT_DRAFTS_LIMIT = 50

/** The Org's Word templates — only a DOCX can be filled. */
export async function listContractTemplates(orgId: string): Promise<ChoosableTemplate[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('document_templates')
    .select('id, title, file_name, storage_path, contract_kind')
    .eq('org_id', orgId)
    .like('storage_path', '%.docx')
    .order('title')
    .limit(CONTRACT_TEMPLATES_LIMIT)
  if (error) throw error
  const rows = (data ?? []) as { id: string; title: string; file_name: string; contract_kind: string | null }[]
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    fileName: r.file_name,
    contractKind: isContractKind(r.contract_kind) ? (r.contract_kind as ContractKind) : null,
  }))
}

export interface ContractDraft {
  id: string
  templateId: string | null
  templateTitle: string
  madeAt: string
}

/** The documents made for one Rental, newest first. */
export async function listContractDrafts(orgId: string, rentalId: string): Promise<ContractDraft[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('contract_drafts')
    .select('id, template_id, template_title, made_at')
    .eq('org_id', orgId)
    .eq('rental_id', rentalId)
    .order('made_at', { ascending: false })
    .limit(CONTRACT_DRAFTS_LIMIT)
  if (error) throw error
  return ((data ?? []) as { id: string; template_id: string | null; template_title: string; made_at: string }[]).map(
    (d) => ({ id: d.id, templateId: d.template_id, templateTitle: d.template_title, madeAt: d.made_at }),
  )
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
