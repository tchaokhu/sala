// Make contract (ADR 0019): which templates to tick for a Rental, how the
// fields of the chosen files are laid out, and what may be saved back to the
// Tenant, the Owner and the Rental. Pure, no I/O — the page, the download
// route and the save action all call it.
//
// Values carry identity and bank numbers. Nothing here logs, and no message
// below repeats a value.

import { cleanText } from './validate'
import { TENANT_ID_TYPES, type TenantIdType } from './template-tags'
import type { Parsed } from './property-input'

// ─── Kinds and defaults ──────────────────────────────────────────────────────

/** How many templates one Make contract fills at most. */
export const MAX_CONTRACT_TEMPLATES = 6

/** `document_templates.contract_kind` (0026). */
export const CONTRACT_KINDS = ['lease_th', 'lease_bilingual', 'agency', 'reservation'] as const
export type ContractKind = (typeof CONTRACT_KINDS)[number]

export const CONTRACT_KIND_LABELS: Record<ContractKind, string> = {
  lease_th: 'Lease (Thai tenant)',
  lease_bilingual: 'Lease TH/EN (foreign tenant)',
  agency: 'Agency agreement',
  reservation: 'Reservation agreement',
}

export function isContractKind(value: unknown): value is ContractKind {
  return typeof value === 'string' && (CONTRACT_KINDS as readonly string[]).includes(value)
}

/** Thai unless the record says otherwise: a passport, or a nationality that
 *  is not Thai. A Tenant with nothing on file is treated as Thai, the common
 *  case — the Choose step says so, so the guess is visible. */
export function isForeignTenant(t: { idType?: TenantIdType | null; nationality?: string | null } | null | undefined): boolean {
  if (!t) return false
  if (t.idType === 'passport') return true
  const n = t.nationality?.trim().toLowerCase()
  return Boolean(n) && !['thai', 'ไทย', 'th', 'thailand'].includes(n!)
}

export interface ChoosableTemplate {
  id: string
  title: string
  fileName: string
  contractKind: ContractKind | null
}

/** The templates ticked when Make contract opens: the Org's default lease for
 *  this Tenant. The agency and reservation defaults are offered, not ticked —
 *  most Rentals need neither again. */
export function preselectTemplates(templates: ChoosableTemplate[], foreign: boolean): string[] {
  const kind: ContractKind = foreign ? 'lease_bilingual' : 'lease_th'
  return templates.filter((t) => t.contractKind === kind).map((t) => t.id)
}

/** Default templates first, in kind order, then the rest by title. */
export function orderTemplates(templates: ChoosableTemplate[]): ChoosableTemplate[] {
  const rank = (t: ChoosableTemplate) => (t.contractKind ? CONTRACT_KINDS.indexOf(t.contractKind) : CONTRACT_KINDS.length)
  return [...templates].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title))
}

// ─── The Check details layout ────────────────────────────────────────────────

export type SectionKey = 'tenant' | 'owner' | 'terms' | 'other'

/** Tags that have a column behind them, by the record that holds it. These
 *  are shown on Check details whether or not the chosen files use them, so
 *  the record can be completed while the contract is being made. */
export const TENANT_RECORD_TAGS = ['tenant_nationality', 'tenant_id_type', 'tenant_id_card', 'tenant_address'] as const
export const OWNER_RECORD_TAGS = [
  'owner_id_card',
  'owner_address',
  'owner_bank_name',
  'owner_bank_account',
  'owner_bank_account_name',
] as const
export const RENTAL_RECORD_TAGS = ['rent_due_day'] as const

/** Identity and account numbers: shown masked until asked for. */
export const MASKED_TAGS = new Set(['tenant_id_card', 'owner_id_card', 'owner_bank_account'])

const SECTION_OF: [RegExp, SectionKey][] = [
  [/^(tenant_|emergency_contact$)/, 'tenant'],
  [/^owner_/, 'owner'],
  [
    /^(contract_|start_|end_|lease_months$|monthly_rent|deposit|advance_rent|commission|rent_due_day$|property_|room_number$|floor$|area_sqm$|bedrooms$|bathrooms$|building_)/,
    'terms',
  ],
]

export function sectionOf(tag: string): SectionKey {
  return SECTION_OF.find(([re]) => re.test(tag))?.[1] ?? 'other'
}

export interface LaidField {
  tag: string
  /** In at least one chosen file. A record field shown only to be completed
   *  is not, and is never flagged as missing. */
  used: boolean
  /** Has a column the section's Save can write to. */
  record: boolean
}

/** Every field Check details shows, by section, in the order the files use
 *  them — the record fields first in their own section. `tenant_id_type_en`
 *  is never its own field: it follows the ID type chosen. */
export function layoutFields(fileTags: string[]): Record<SectionKey, LaidField[]> {
  const used = new Set(fileTags)
  const out: Record<SectionKey, LaidField[]> = { tenant: [], owner: [], terms: [], other: [] }
  const seen = new Set<string>(['tenant_id_type_en'])
  const add = (tag: string, record: boolean) => {
    if (seen.has(tag)) return
    seen.add(tag)
    out[sectionOf(tag)].push({ tag, used: used.has(tag) || (tag === 'tenant_id_type' && used.has('tenant_id_type_en')), record })
  }
  for (const tag of ['tenant_name', ...TENANT_RECORD_TAGS, ...OWNER_RECORD_TAGS, ...RENTAL_RECORD_TAGS]) {
    add(tag, tag !== 'tenant_name')
  }
  for (const tag of fileTags) add(tag, false)
  return out
}

// ─── Saving back ─────────────────────────────────────────────────────────────

export interface ContractSave {
  tenant: {
    nationality: string | null
    id_type: TenantIdType | null
    id_card: string | null
    address: string | null
  } | null
  owner: {
    id_card: string | null
    address: string | null
    bank_name: string | null
    bank_account_no: string | null
    bank_account_name: string | null
  } | null
  rental: { rent_due_day: number | null } | null
}

const text = (form: { get(name: string): unknown }, tag: string, max: number) =>
  cleanText(form.get(`t.${tag}`), max) || null

/**
 * What the ticked Save boxes write, read from the same `t.<tag>` fields the
 * download posts. An empty field clears the column: what the person sees on
 * the form is what is saved. Fields: `save_tenant`, `save_owner`,
 * `save_rental` (`on` when ticked), `t.tenant_id_type` (one of
 * TENANT_ID_TYPES or empty) and the `t.<tag>` of each record field.
 */
export function parseContractSave(form: { get(name: string): unknown }): Parsed<ContractSave> {
  let tenant: ContractSave['tenant'] = null
  if (form.get('save_tenant') === 'on') {
    const rawType = cleanText(form.get('t.tenant_id_type'), 20)
    if (rawType && !(TENANT_ID_TYPES as readonly string[]).includes(rawType)) {
      return { ok: false, message: 'Choose the ID type from the list — Thai ID card, Passport or Other' }
    }
    tenant = {
      nationality: text(form, 'tenant_nationality', 100),
      id_type: (rawType || null) as TenantIdType | null,
      id_card: text(form, 'tenant_id_card', 40),
      address: text(form, 'tenant_address', 500),
    }
  }

  let owner: ContractSave['owner'] = null
  if (form.get('save_owner') === 'on') {
    owner = {
      id_card: text(form, 'owner_id_card', 40),
      address: text(form, 'owner_address', 500),
      bank_name: text(form, 'owner_bank_name', 100),
      bank_account_no: text(form, 'owner_bank_account', 40),
      bank_account_name: text(form, 'owner_bank_account_name', 200),
    }
  }

  let rental: ContractSave['rental'] = null
  if (form.get('save_rental') === 'on') {
    const raw = cleanText(form.get('t.rent_due_day'), 10)
    const day = raw ? Number(raw.replace(/\D+$/, '')) : null
    if (raw && !(Number.isInteger(day) && day! >= 1 && day! <= 31)) {
      return { ok: false, message: 'The rent due day must be a day of the month, 1 to 31' }
    }
    rental = { rent_due_day: day }
  }

  return { ok: true, values: { tenant, owner, rental } }
}

/** `{x}` of the ID type as the contract prints it, from the value the form
 *  posts (the enum). Anything else is passed through as typed. */
export function idTypeWords(value: string): { th: string; en: string } | null {
  switch (value) {
    case 'thai_id':
      return { th: 'บัตรประจำตัวประชาชน', en: 'Thai ID card' }
    case 'passport':
      return { th: 'หนังสือเดินทาง', en: 'Passport' }
    case 'other':
      return { th: 'เอกสารแสดงตน', en: 'Identity document' }
    default:
      return null
  }
}

/** A download's name: templates and room, never the Tenant. */
export function safeFileName(...parts: (string | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ').replace(/[\\/:*?"<>|]/g, '-').slice(0, 150)
}

/** `M••••482` — enough to recognise a number, not to copy it. */
export function maskNumber(value: string): string {
  const v = value.trim()
  if (v.length <= 4) return '•'.repeat(v.length)
  return v.slice(0, 1) + '•'.repeat(Math.max(3, v.length - 4)) + v.slice(-3)
}
