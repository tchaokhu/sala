/**
 * Make contract (0026, ADR 0019), against the real policies: a Contract Draft
 * can only be written by a Member of its Org, about that Org's own Rental and
 * template; one default template per kind; the new identity columns refuse
 * values outside their CHECKs.
 *
 *   docker compose up -d && npm run db:reset && npx vitest run tests/rls/contract-drafts.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://sala:sala@localhost:54329/sala'

const ORG_A = '0a000000-0000-0000-0000-0000000000c7'
const ORG_B = '0b000000-0000-0000-0000-0000000000c7'
const MEMBER_A = 'aa000000-0000-0000-0000-0000000000c7'
const MEMBER_B = 'bb000000-0000-0000-0000-0000000000c7'
const PROP_A = '11000000-0000-0000-0000-0000000000c7'
const PROP_B = '13000000-0000-0000-0000-0000000000c7'
const RENTAL_A = '21000000-0000-0000-0000-0000000000c7'
const RENTAL_B = '23000000-0000-0000-0000-0000000000c7'
const TPL_A = '31000000-0000-0000-0000-0000000000c7'
const TPL_A2 = '32000000-0000-0000-0000-0000000000c7'
const TPL_B = '33000000-0000-0000-0000-0000000000c7'
const HASH = 'a'.repeat(64)

const client = new pg.Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 })
let reachable = false
try {
  await client.connect()
  reachable = true
} catch {
  if (process.env.CI) {
    throw new Error(`CI could not reach ${DATABASE_URL}. The RLS tests are not optional.`)
  }
}

async function asUser<T>(who: string, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN')
  try {
    await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [who])
    await client.query('SET LOCAL ROLE authenticated')
    return await fn()
  } finally {
    await client.query('ROLLBACK')
  }
}

const insertDraft = (org: string, rental: string, template: string | null) =>
  client.query(
    `INSERT INTO contract_drafts (org_id, rental_id, template_id, template_title, template_sha256)
     VALUES ($1, $2, $3, 'Lease', $4)`,
    [org, rental, template, HASH],
  )

beforeAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.query(`INSERT INTO orgs (id, slug, name) VALUES ($1,'contract-a','C A'), ($2,'contract-b','C B')`, [
    ORG_A,
    ORG_B,
  ])
  await client.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1,$2,'member'), ($3,$4,'member')`, [
    ORG_A,
    MEMBER_A,
    ORG_B,
    MEMBER_B,
  ])
  await client.query(
    `INSERT INTO properties (id, org_id, title, price_monthly, property_type) VALUES
       ($1,$2,'A room',18000,'condo'), ($3,$4,'B room',18000,'condo')`,
    [PROP_A, ORG_A, PROP_B, ORG_B],
  )
  await client.query(
    `INSERT INTO rentals (id, org_id, property_id, tenant_name_snapshot, start_date, end_date, monthly_rent) VALUES
       ($1,$2,$3,'Sample Tenant','2026-01-01','2026-12-31',18000), ($4,$5,$6,'Sample Tenant','2026-01-01','2026-12-31',18000)`,
    [RENTAL_A, ORG_A, PROP_A, RENTAL_B, ORG_B, PROP_B],
  )
  await client.query(
    `INSERT INTO document_templates (id, org_id, title, storage_path, file_name, size_bytes) VALUES
       ($1,$4,'Lease','a/templates/1.docx','lease.docx',100),
       ($2,$4,'Lease 2','a/templates/2.docx','lease2.docx',100),
       ($3,$5,'Lease','b/templates/3.docx','lease.docx',100)`,
    [TPL_A, TPL_A2, TPL_B, ORG_A, ORG_B],
  )
})

afterAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.end()
})

describe('contract_drafts across Orgs', () => {
  it('has a database to inspect', () => {
    expect(reachable, `Cannot reach ${DATABASE_URL}. Run: docker compose up -d && npm run db:reset`).toBe(true)
  })

  it.runIf(reachable)('lets a Member record a draft for their own Rental and template', async () => {
    const { rowCount } = await asUser(MEMBER_A, () => insertDraft(ORG_A, RENTAL_A, TPL_A))
    expect(rowCount).toBe(1)
  })

  it.runIf(reachable)('refuses a draft in another Org', async () => {
    await expect(asUser(MEMBER_A, () => insertDraft(ORG_B, RENTAL_B, TPL_B))).rejects.toThrow()
  })

  it.runIf(reachable)("refuses another Org's Rental or template under one's own Org", async () => {
    await expect(asUser(MEMBER_A, () => insertDraft(ORG_A, RENTAL_B, null))).rejects.toThrow()
    await expect(asUser(MEMBER_A, () => insertDraft(ORG_A, RENTAL_A, TPL_B))).rejects.toThrow()
  })

  it.runIf(reachable)("hides another Org's drafts", async () => {
    const seen = await asUser(MEMBER_B, async () => {
      await client.query('RESET ROLE')
      await insertDraft(ORG_A, RENTAL_A, TPL_A)
      await client.query('SET LOCAL ROLE authenticated')
      return client.query('SELECT id FROM contract_drafts WHERE org_id = $1', [ORG_A])
    })
    expect(seen.rowCount).toBe(0)
  })

  it.runIf(reachable)('keeps the draft, without its template, when the template is deleted', async () => {
    const left = await asUser(MEMBER_A, async () => {
      await insertDraft(ORG_A, RENTAL_A, TPL_A2)
      await client.query('DELETE FROM document_templates WHERE id = $1', [TPL_A2])
      return client.query('SELECT template_id, template_title FROM contract_drafts WHERE rental_id = $1', [RENTAL_A])
    })
    expect(left.rows).toEqual([{ template_id: null, template_title: 'Lease' }])
  })
})

describe('the columns Make contract fills', () => {
  it.runIf(reachable)('allows one default template per kind in an Org', async () => {
    await expect(
      asUser(MEMBER_A, async () => {
        await client.query(`UPDATE document_templates SET contract_kind = 'lease_th' WHERE id = $1`, [TPL_A])
        await client.query(`UPDATE document_templates SET contract_kind = 'lease_th' WHERE id = $1`, [TPL_A2])
      }),
    ).rejects.toThrow(/one_default_per_kind/)
  })

  it.runIf(reachable)('refuses an ID type or due day outside the list', async () => {
    await expect(
      asUser(MEMBER_A, () => client.query(`UPDATE rentals SET rent_due_day = 32 WHERE id = $1`, [RENTAL_A])),
    ).rejects.toThrow()
    await expect(
      asUser(MEMBER_A, () =>
        client.query(`INSERT INTO tenants (org_id, name, id_type) VALUES ($1, 'Sample', 'driving')`, [ORG_A]),
      ),
    ).rejects.toThrow()
  })
})
