// Document Templates: the reads. Same bucket and rules as Rental Documents
// (lib/rental-documents.ts) — keys are `{org_id}/templates/{template_id}.{ext}`
// and the uploaded filename lives only in `file_name`.

import 'server-only'
import { createClient } from './supabase-server'
import { resolveSort, type ResolvedSort } from './cursor'
import type { SortState } from './list-sort'
import { ilikeAny } from './search'
import type { TemplateCategory } from './template-input'
import { isContractKind, type ContractKind } from './contract-pack'

export interface DocumentTemplate {
  id: string
  category: TemplateCategory
  title: string
  fileName: string
  sizeBytes: number
  createdAt: string
  storagePath: string
  /** The kind of contract Make contract ticks it for (ADR 0019), or null. */
  contractKind: ContractKind | null
}

export const TEMPLATES_LIMIT = 200

/** The Templates table's sortable headers; by category otherwise. */
export const TEMPLATE_SORT_COLUMNS: Record<string, string> = {
  title: 'title',
  category: 'category',
  file: 'file_name',
  size: 'size_bytes',
  added: 'created_at',
}
export const TEMPLATE_SORT_KEYS = Object.keys(TEMPLATE_SORT_COLUMNS)
const BY_CATEGORY: ResolvedSort = { token: 'category', column: 'category', ascending: true }

export async function listTemplates(
  orgId: string,
  opts: { search?: string; sort?: SortState | null } = {},
): Promise<{ templates: DocumentTemplate[]; capped: boolean }> {
  const by = resolveSort(TEMPLATE_SORT_COLUMNS, opts.sort, BY_CATEGORY)
  const supabase = await createClient()
  let query = supabase
    .from('document_templates')
    .select('id, category, title, file_name, size_bytes, created_at, storage_path, contract_kind')
    .eq('org_id', orgId)
  if (opts.search) query = query.or(ilikeAny(['title', 'file_name'], opts.search))
  const { data, error } = await query
    .order(by.column, { ascending: by.ascending })
    // Title then file name inside a category, as the list always read.
    .order('title')
    .order('file_name')
    .limit(TEMPLATES_LIMIT + 1)
  if (error) throw error

  const rows = (data ?? []) as {
    id: string
    category: TemplateCategory
    title: string
    file_name: string
    size_bytes: number
    created_at: string
    storage_path: string
    contract_kind: string | null
  }[]
  return {
    templates: rows.slice(0, TEMPLATES_LIMIT).map((r) => ({
      id: r.id,
      category: r.category,
      title: r.title,
      fileName: r.file_name,
      sizeBytes: Number(r.size_bytes),
      createdAt: r.created_at,
      storagePath: r.storage_path,
      contractKind: isContractKind(r.contract_kind) ? r.contract_kind : null,
    })),
    capped: rows.length > TEMPLATES_LIMIT,
  }
}
