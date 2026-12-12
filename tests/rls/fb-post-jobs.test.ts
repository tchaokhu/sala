/**
 * Facebook Page post jobs (0025, ADR 0018), against the real policies.
 *
 * Inserting a job is the approval to publish, so who may insert one is the
 * whole of the access control on the Page — the Edge Function only carries a
 * pending row out. These check that the row can only be written by a Member of
 * the Org it names, only about that Org's own room, and only once at a time.
 *
 *   docker compose up -d && npm run db:reset && npx vitest run tests/rls/fb-post-jobs.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://sala:sala@localhost:54329/sala'

const ORG_A = '0a000000-0000-0000-0000-0000000000f5'
const ORG_B = '0b000000-0000-0000-0000-0000000000f5'
const MEMBER_A = 'aa000000-0000-0000-0000-0000000000f5'
const MEMBER_B = 'bb000000-0000-0000-0000-0000000000f5'
const PROP_A = '11000000-0000-0000-0000-0000000000f5'
const PROP_B = '13000000-0000-0000-0000-0000000000f5'

const client = new pg.Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 })
let reachable = false
try {
  await client.connect()
  reachable = true
} catch {
  if (process.env.CI) {
    throw new Error(
      `CI could not reach ${DATABASE_URL}. The RLS tests are not optional — ` +
        `start Postgres and run db:reset before the suite.`,
    )
  }
}

/** Run statements as a signed-in user, always rolled back. */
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

const insertJob = (org: string, prop: string) =>
  client.query(
    `INSERT INTO fb_post_jobs (org_id, property_id, message, image_paths)
     VALUES ($1, $2, 'ให้เช่า', ARRAY['x/y/0.jpg'])`,
    [org, prop],
  )

beforeAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.query(
    `INSERT INTO orgs (id, slug, name) VALUES ($1,'fbjob-a','FB A'), ($2,'fbjob-b','FB B')`,
    [ORG_A, ORG_B],
  )
  await client.query(
    `INSERT INTO memberships (org_id, user_id, role) VALUES ($1,$2,'member'), ($3,$4,'member')`,
    [ORG_A, MEMBER_A, ORG_B, MEMBER_B],
  )
  await client.query(
    `INSERT INTO properties (id, org_id, title, price_monthly, property_type) VALUES
       ($1,$2,'A room',18000,'condo'), ($3,$4,'B room',18000,'condo')`,
    [PROP_A, ORG_A, PROP_B, ORG_B],
  )
})

afterAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.end()
})

describe('fb_post_jobs across Orgs', () => {
  it('has a database to inspect', () => {
    expect(
      reachable,
      `Cannot reach ${DATABASE_URL}. Run: docker compose up -d && npm run db:reset`,
    ).toBe(true)
  })

  it.runIf(reachable)('lets a Member queue a post for their own room', async () => {
    const { rowCount } = await asUser(MEMBER_A, () => insertJob(ORG_A, PROP_A))
    expect(rowCount).toBe(1)
  })

  it.runIf(reachable)('refuses a job addressed to another Org', async () => {
    await expect(asUser(MEMBER_A, () => insertJob(ORG_B, PROP_B))).rejects.toThrow(
      /row-level security/i,
    )
  })

  it.runIf(reachable)('refuses a job naming another Org’s room under its own org_id', async () => {
    await expect(asUser(MEMBER_A, () => insertJob(ORG_A, PROP_B))).rejects.toThrow(
      /fb_post_jobs_property_id_fkey/,
    )
  })

  it.runIf(reachable)('hides one Org’s jobs from another', async () => {
    await client.query('BEGIN')
    try {
      await insertJob(ORG_A, PROP_A)
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [MEMBER_B])
      await client.query('SET LOCAL ROLE authenticated')
      const { rows } = await client.query('SELECT count(*)::int AS n FROM fb_post_jobs')
      expect(rows[0].n).toBe(0)
    } finally {
      await client.query('ROLLBACK')
    }
  })
})

describe('what the database enforces on its own', () => {
  it.runIf(reachable)('allows one open job per room, so a double approval posts once', async () => {
    await client.query('BEGIN')
    try {
      await insertJob(ORG_A, PROP_A)
      await expect(insertJob(ORG_A, PROP_A)).rejects.toThrow(/fb_post_jobs_one_open_per_property/)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('lets a room be posted again once the last job has finished', async () => {
    await client.query('BEGIN')
    try {
      await insertJob(ORG_A, PROP_A)
      await client.query(`UPDATE fb_post_jobs SET status = 'done' WHERE property_id = $1`, [PROP_A])
      const { rowCount } = await insertJob(ORG_A, PROP_A)
      expect(rowCount).toBe(1)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('refuses an empty message', async () => {
    await client.query('BEGIN')
    try {
      await expect(
        client.query(
          `INSERT INTO fb_post_jobs (org_id, property_id, message) VALUES ($1,$2,'  ')`,
          [ORG_A, PROP_A],
        ),
      ).rejects.toThrow(/check constraint/i)
    } finally {
      await client.query('ROLLBACK')
    }
  })
})
