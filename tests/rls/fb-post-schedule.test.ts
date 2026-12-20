/**
 * Scheduling a draft Page post from Telegram (0029, ADR 0022).
 *
 * Scheduling is the same approval as posting now, with a time: it holds only
 * for what was sent, only for a time ahead, and a due post is taken once, by
 * one run. The functions are the bot's alone.
 *
 *   docker compose up -d && npm run db:reset && npx vitest run tests/rls/fb-post-schedule.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://sala:sala@localhost:54329/sala'

const ORG_A = '0a000000-0000-0000-0000-0000000000f7'
const ORG_B = '0b000000-0000-0000-0000-0000000000f7'
const MEMBER_A = 'aa000000-0000-0000-0000-0000000000f7'
const PROP_A = '11000000-0000-0000-0000-0000000000f7'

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

/** A draft that was sent to Telegram, as the bot leaves it. */
async function sentDraft(property = PROP_A): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO fb_post_jobs (org_id, property_id, message, comment, image_paths, status)
     VALUES ($1, $2, 'ให้เช่า', 'For rent', ARRAY['x/y/0.jpg'], 'draft') RETURNING id`,
    [ORG_A, property],
  )
  await client.query('SELECT * FROM fb_post_job_claim_review($1, false)', [rows[0].id])
  return rows[0].id
}

const schedule = (job: string, at: string, org = ORG_A) =>
  client
    .query('SELECT * FROM fb_post_job_schedule_reviewed($1, $2, $3, $4, $5, $6)', [job, org, at, 'Dear', -1006025266045, 50])
    .then(r => r.rows[0])
const row = (job: string) =>
  client
    .query('SELECT status, scheduled_at, scheduled_by, tg_reply_chat_id, tg_reply_message_id FROM fb_post_jobs WHERE id = $1', [job])
    .then(r => r.rows[0])
const inAnHour = () => new Date(Date.now() + 3600_000).toISOString()
const minutesAhead = (m: number) => new Date(Date.now() + m * 60_000).toISOString()

beforeAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.query(`INSERT INTO orgs (id, slug, name) VALUES ($1,'sched-a','S A'), ($2,'sched-b','S B')`, [ORG_A, ORG_B])
  await client.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1,$2,'member')`, [ORG_A, MEMBER_A])
  await client.query(
    `INSERT INTO properties (id, org_id, title, price_monthly, property_type)
     VALUES ($1,$2,'A room',7000,'condo')`,
    [PROP_A, ORG_A],
  )
})

afterAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.end()
})

describe('scheduling a Page post from Telegram', () => {
  it.runIf(reachable)('approves what was sent, with a time, for fb-post to hand to Meta', async () => {
    await asRole('service_role', null, async () => {
      const job = await sentDraft()
      const at = inAnHour()
      expect((await schedule(job, at)).outcome).toBe('scheduled')
      const r = await row(job)
      expect(r.status).toBe('pending')
      expect(new Date(r.scheduled_at).toISOString()).toBe(at)
      expect(r).toMatchObject({ scheduled_by: 'Dear', tg_reply_chat_id: '-1006025266045', tg_reply_message_id: '50' })
      // A second press finds nothing to schedule.
      expect((await schedule(job, at)).outcome).toBe('gone')
    })
  })

  it.runIf(reachable)('refuses a time Meta would not take: under ten minutes, past, or over thirty days', async () => {
    await asRole('service_role', null, async () => {
      const job = await sentDraft()
      expect((await schedule(job, minutesAhead(-1))).outcome).toBe('past')
      expect((await schedule(job, minutesAhead(5))).outcome).toBe('past')
      expect((await schedule(job, minutesAhead(31 * 24 * 60))).outcome).toBe('past')
      expect((await row(job)).status).toBe('draft')
      expect((await schedule(job, minutesAhead(15))).outcome).toBe('scheduled')
    })
  })

  it.runIf(reachable)('refuses a draft edited after it was sent, or another Org\'s', async () => {
    await asRole('service_role', null, async () => {
      const job = await sentDraft()
      expect((await schedule(job, inAnHour(), ORG_B)).outcome).toBe('gone')
      await client.query(`UPDATE fb_post_jobs SET comment = 'For rent, edited' WHERE id = $1`, [job])
      expect((await schedule(job, inAnHour())).outcome).toBe('changed')
      expect((await row(job)).status).toBe('draft')
    })
  })

  it.runIf(reachable)('keeps a job scheduled only while Meta holds it', async () => {
    await asRole('service_role', null, async () => {
      const job = await sentDraft()
      await expect(client.query(`UPDATE fb_post_jobs SET status = 'scheduled', scheduled_at = now() + interval '1 hour' WHERE id = $1`, [job])).rejects.toThrow(
        /fb_post_jobs_scheduled_in_meta/,
      )
    })
  })

  it.runIf(reachable)('keeps a scheduled post as the room\'s one open post', async () => {
    await asRole('service_role', null, async () => {
      const job = await sentDraft()
      await client.query(
        `UPDATE fb_post_jobs SET status = 'scheduled', scheduled_at = now() + interval '1 hour', fb_post_id = '1_2' WHERE id = $1`,
        [job],
      )
      await expect(sentDraft()).rejects.toThrow(/fb_post_jobs_one_open_per_property/)
    })
  })

  it.runIf(reachable)('keeps the function from Members', async () => {
    await asRole('authenticated', MEMBER_A, async () => {
      await expect(
        client.query(`SELECT * FROM fb_post_job_schedule_reviewed('${PROP_A}', '${ORG_A}', now(), 'x', 1, 1)`),
      ).rejects.toThrow(/permission denied/)
    })
  })
})
