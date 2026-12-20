/**
 * Sending a draft Page post to Telegram and posting it from there (0028, ADR 0021).
 *
 * The press in Telegram is an approval, so it must post exactly what Nut read:
 * a draft edited after it was sent is refused, a draft is claimed for sending
 * once unless asked again, and the functions are the bot's alone.
 *
 *   docker compose up -d && npm run db:reset && npx vitest run tests/rls/fb-post-draft-review.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://sala:sala@localhost:54329/sala'

const ORG_A = '0a000000-0000-0000-0000-0000000000f6'
const ORG_B = '0b000000-0000-0000-0000-0000000000f6'
const MEMBER_A = 'aa000000-0000-0000-0000-0000000000f6'
const PROP_A = '11000000-0000-0000-0000-0000000000f6'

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

/** Run as a role, always rolled back. */
async function asRole<T>(role: 'authenticated' | 'service_role', who: string | null, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN')
  try {
    if (who) await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [who])
    await client.query(`SET LOCAL ROLE ${role}`)
    return await fn()
  } finally {
    await client.query('ROLLBACK')
  }
}

async function draft(): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO fb_post_jobs (org_id, property_id, message, comment, image_paths, status)
     VALUES ($1, $2, 'ให้เช่า', 'For rent', ARRAY['x/y/0.jpg'], 'draft') RETURNING id`,
    [ORG_A, PROP_A],
  )
  return rows[0].id
}

const claim = (job: string, resend = false) =>
  client.query('SELECT * FROM fb_post_job_claim_review($1, $2)', [job, resend]).then(r => r.rows)
const confirm = (job: string, org = ORG_A) =>
  client.query('SELECT * FROM fb_post_job_confirm_reviewed($1, $2)', [job, org]).then(r => r.rows[0])
const statusOf = (job: string) =>
  client.query('SELECT status FROM fb_post_jobs WHERE id = $1', [job]).then(r => r.rows[0]?.status)

beforeAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.query(`INSERT INTO orgs (id, slug, name) VALUES ($1,'review-a','R A'), ($2,'review-b','R B')`, [ORG_A, ORG_B])
  await client.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1,$2,'member')`, [ORG_A, MEMBER_A])
  await client.query(
    `INSERT INTO properties (id, org_id, title, price_monthly, property_type) VALUES ($1,$2,'A room',7000,'condo')`,
    [PROP_A, ORG_A],
  )
})

afterAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.end()
})

describe('draft review in Telegram', () => {
  it.runIf(reachable)('claims a draft for sending once, and again only when asked', async () => {
    await asRole('service_role', null, async () => {
      const job = await draft()
      expect(await claim(job)).toHaveLength(1)
      expect(await claim(job)).toHaveLength(0)
      expect(await claim(job, true)).toHaveLength(1)
    })
  })

  it.runIf(reachable)('sends a released claim again', async () => {
    await asRole('service_role', null, async () => {
      const job = await draft()
      await claim(job)
      await client.query('SELECT fb_post_job_release_review($1)', [job])
      expect(await claim(job)).toHaveLength(1)
    })
  })

  it.runIf(reachable)('posts what was sent, and moves it to pending', async () => {
    await asRole('service_role', null, async () => {
      const job = await draft()
      await claim(job)
      expect((await confirm(job)).outcome).toBe('confirmed')
      expect(await statusOf(job)).toBe('pending')
      // A second press finds nothing to post.
      expect((await confirm(job)).outcome).toBe('gone')
    })
  })

  it.runIf(reachable)('refuses a draft edited after it was sent', async () => {
    await asRole('service_role', null, async () => {
      const job = await draft()
      await claim(job)
      await client.query(`UPDATE fb_post_jobs SET message = 'ให้เช่า แก้แล้ว' WHERE id = $1`, [job])
      expect((await confirm(job)).outcome).toBe('changed')
      expect(await statusOf(job)).toBe('draft')
    })
  })

  it.runIf(reachable)('refuses a draft that was never sent', async () => {
    await asRole('service_role', null, async () => {
      const job = await draft()
      expect((await confirm(job)).outcome).toBe('changed')
    })
  })

  it.runIf(reachable)('refuses a press for another Org', async () => {
    await asRole('service_role', null, async () => {
      const job = await draft()
      await claim(job)
      expect((await confirm(job, ORG_B)).outcome).toBe('gone')
      expect(await statusOf(job)).toBe('draft')
    })
  })

  it.runIf(reachable)('keeps the functions from Members', async () => {
    const job = await asRole('service_role', null, draft).catch(() => null)
    expect(job).not.toBeNull()
    await asRole('authenticated', MEMBER_A, async () => {
      await expect(client.query('SELECT * FROM fb_post_job_claim_review($1, true)', [job])).rejects.toThrow(/permission denied/)
    })
    await asRole('authenticated', MEMBER_A, async () => {
      await expect(client.query('SELECT * FROM fb_post_job_confirm_reviewed($1, $2)', [job, ORG_A])).rejects.toThrow(
        /permission denied/,
      )
    })
  })
})
