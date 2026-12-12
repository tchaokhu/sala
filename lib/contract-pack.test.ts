import { describe, expect, it } from 'vitest'
import {
  isForeignTenant,
  layoutFields,
  maskNumber,
  orderTemplates,
  parseContractSave,
  preselectTemplates,
  safeFileName,
  sectionOf,
  type ChoosableTemplate,
} from './contract-pack'

const form = (fields: Record<string, string>) => ({ get: (n: string) => fields[n] ?? null })

const templates: ChoosableTemplate[] = [
  { id: 'r', title: 'Reservation', fileName: 'r.docx', contractKind: 'reservation' },
  { id: 'x', title: 'Another lease', fileName: 'x.docx', contractKind: null },
  { id: 'b', title: 'Lease TH/EN', fileName: 'b.docx', contractKind: 'lease_bilingual' },
  { id: 't', title: 'Lease TH', fileName: 't.docx', contractKind: 'lease_th' },
]

describe('isForeignTenant', () => {
  it('reads a passport or a non-Thai nationality as foreign', () => {
    expect(isForeignTenant({ idType: 'passport' })).toBe(true)
    expect(isForeignTenant({ nationality: 'Japanese' })).toBe(true)
  })
  it('reads Thai, nothing on file, or no Tenant as Thai', () => {
    expect(isForeignTenant({ nationality: 'ไทย' })).toBe(false)
    expect(isForeignTenant({ nationality: ' Thai ' })).toBe(false)
    expect(isForeignTenant({ idType: 'thai_id', nationality: null })).toBe(false)
    expect(isForeignTenant({})).toBe(false)
    expect(isForeignTenant(null)).toBe(false)
  })
})

describe('preselectTemplates and orderTemplates', () => {
  it('ticks the default lease that fits the Tenant, and nothing else', () => {
    expect(preselectTemplates(templates, false)).toEqual(['t'])
    expect(preselectTemplates(templates, true)).toEqual(['b'])
  })
  it('ticks nothing when no default is set', () => {
    expect(preselectTemplates(templates.filter((t) => !t.contractKind), false)).toEqual([])
  })
  it('lists defaults in kind order, then the rest by title', () => {
    expect(orderTemplates(templates).map((t) => t.id)).toEqual(['t', 'b', 'r', 'x'])
  })
})

describe('layoutFields', () => {
  it('groups tags by who they describe', () => {
    expect(sectionOf('tenant_phone')).toBe('tenant')
    expect(sectionOf('owner_bank_name')).toBe('owner')
    expect(sectionOf('monthly_rent_words')).toBe('terms')
    expect(sectionOf('witness_name')).toBe('other')
  })
  it('always shows the record fields, flags only those the files use', () => {
    const laid = layoutFields(['tenant_name', 'tenant_id_type_en', 'owner_id_card', 'witness_name'])
    const tenant = Object.fromEntries(laid.tenant.map((f) => [f.tag, f]))
    expect(tenant.tenant_id_type).toMatchObject({ used: true, record: true })
    expect(tenant.tenant_address).toMatchObject({ used: false, record: true })
    expect(tenant.tenant_name).toMatchObject({ used: true, record: false })
    expect(laid.tenant.some((f) => f.tag === 'tenant_id_type_en')).toBe(false)
    expect(laid.owner.find((f) => f.tag === 'owner_id_card')).toMatchObject({ used: true })
    expect(laid.other).toEqual([{ tag: 'witness_name', used: true, record: false }])
  })
})

describe('parseContractSave', () => {
  it('saves nothing when no box is ticked', () => {
    expect(parseContractSave(form({ 't.tenant_id_card': 'X' }))).toEqual({
      ok: true,
      values: { tenant: null, owner: null, rental: null },
    })
  })
  it('reads the ticked sections; an empty field clears the column', () => {
    const r = parseContractSave(
      form({
        save_tenant: 'on',
        save_owner: 'on',
        save_rental: 'on',
        't.tenant_id_type': 'passport',
        't.tenant_nationality': 'Japanese',
        't.tenant_id_card': 'TZ1234567',
        't.owner_bank_account': '123-4-56789-0',
        't.rent_due_day': '5',
      }),
    )
    expect(r).toEqual({
      ok: true,
      values: {
        tenant: { nationality: 'Japanese', id_type: 'passport', id_card: 'TZ1234567', address: null },
        owner: { id_card: null, address: null, bank_name: null, bank_account_no: '123-4-56789-0', bank_account_name: null },
        rental: { rent_due_day: 5 },
      },
    })
  })
  it('refuses an ID type that is not on the list, without repeating it', () => {
    const r = parseContractSave(form({ save_tenant: 'on', 't.tenant_id_type': 'driving' }))
    expect(r).toMatchObject({ ok: false })
    expect(JSON.stringify(r)).not.toContain('driving')
  })
  it('refuses a due day outside 1 to 31', () => {
    expect(parseContractSave(form({ save_rental: 'on', 't.rent_due_day': '32' }))).toMatchObject({ ok: false })
    expect(parseContractSave(form({ save_rental: 'on', 't.rent_due_day': '' }))).toEqual({
      ok: true,
      values: { tenant: null, owner: null, rental: { rent_due_day: null } },
    })
  })
})

describe('maskNumber and safeFileName', () => {
  it('keeps only enough of a number to recognise it', () => {
    expect(maskNumber('1234567890123')).toBe('1•••••••••123')
    expect(maskNumber('123')).toBe('•••')
  })
  it('strips characters a file name cannot hold', () => {
    expect(safeFileName('Lease TH/EN', 'A-12')).toBe('Lease TH-EN A-12')
  })
})
