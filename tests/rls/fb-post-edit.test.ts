/**
 * Editing a draft Page post from Telegram (0030, ADR 0023).
 *
 * A reply counts only to the draft's newest prompt, once, for its own Org,
 * while the draft is still a draft. The edit makes the copy already in
 * Telegram unpostable until the draft is sent again. The function is the
 * bot's alone.
 *
 *   docker compose up -d && npm run db:reset && npx vitest run tests/rls/fb-post-edit.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://sala:sala@localhost:54329/sala'

const ORG_A = '0a000000-0000-0000-0000-0000000000e8'
const ORG_B = '0b000000-0000-0000-0000-0000000000e8'
const MEMBER_A = 'aa000000-0000-0000-0000-0000000000e8'
const PROP_A = '11000000-0000-0000-0000-0000000000e8'
const CHAT = -1006025266045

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

/** A draft sent to Telegram, with the bot's prompt to edit one part of it. One draft per test: a room has one open post. */
async function promptedDraft(field: 'message' | 'comment', promptId: number, age = '0 minutes'): Promise<string> {
  await client.query(`DELETE FROM fb_post_jobs WHERE property_id = $1`, [PROP_A])
  const { rows } = await client.query(
    `INSERT INTO fb_post_jobs (org_id, property_id, message, comment, image_paths, status)
     VALUES ($1, $2, 'ให้เช่า', 'For rent', ARRAY['x/y/0.jpg'], 'draft') RETURNING id`,
    [ORG_A, PROP_A],
  )
  await client.query('SELECT * FROM fb_post_job_claim_review($1, false)', [rows[0].id])
  await client.query(
    `UPDATE fb_post_jobs SET tg_edit_chat_id = $1, tg_edit_message_id = $2, tg_edit_field = $3,
            tg_edit_asked_at = now() - $4::interval
      WHERE id = $5`,
    [CHAT, promptId, field, age, rows[0].id],
  )
  return rows[0].id
}

const edit = (prompt: number, text: string, org = ORG_A) =>
  client.query('SELECT * FROM fb_post_job_edit_from_review($1, $2, $3, $4)', [org, CHAT, prompt, text]).then(r => r.rows[0])
const job = (id: string) => client.query('SELECT message, comment, status FROM fb_post_jobs WHERE id = $1', [id]).then(r => r.rows[0])
const confirm = (id: string) =>
  client.query('SELECT * FROM fb_post_job_confirm_reviewed($1, $2)', [id, ORG_A]).then(r => r.rows[0].outcome)

beforeAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.query(`INSERT INTO orgs (id, slug, name) VALUES ($1,'edit-a','E A'), ($2,'edit-b','E B')`, [ORG_A, ORG_B])
  await client.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1,$2,'member')`, [ORG_A, MEMBER_A])
  await client.query(
    `INSERT INTO properties (id, org_id, title, price_monthly, property_type)
     VALUES ($1,$2,'A room',8000,'condo')`,
    [PROP_A, ORG_A],
  )
})

afterAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.end()
})

describe('editing a draft from Telegram', () => {
  it.runIf(reachable)('replaces the part the prompt asked for, once', async () => {
    await asRole('service_role', null, async () => {
      const id = await promptedDraft('message', 900)
      expect(await edit(900, '  ให้เช่า 8,000 บาท  ')).toMatchObject({ outcome: 'edited', job_id: id, field: 'message' })
      expect(await job(id)).toMatchObject({ message: 'ให้เช่า 8,000 บาท', comment: 'For rent', status: 'draft' })
      // The prompt is used up: a second reply to it changes nothing.
      expect((await edit(900, 'อีกที')).outcome).toBe('gone')
      expect((await job(id)).message).toBe('ให้เช่า 8,000 บาท')
    })
  })

  it.runIf(reachable)('edits the comment when that is what was asked', async () => {
    await asRole('service_role', null, async () => {
      const id = await promptedDraft('comment', 901)
      expect((await edit(901, 'For rent, 8,000 THB')).outcome).toBe('edited')
      expect(await job(id)).toMatchObject({ message: 'ให้เช่า', comment: 'For rent, 8,000 THB' })
    })
  })

  it.runIf(reachable)('stops the copy already in Telegram from posting until it is sent again', async () => {
    await asRole('service_role', null, async () => {
      const id = await promptedDraft('message', 902)
      await edit(902, 'ฉบับใหม่')
      expect(await confirm(id)).toBe('changed')
      await client.query('SELECT * FROM fb_post_job_claim_review($1, true)', [id])
      expect(await confirm(id)).toBe('confirmed')
    })
  })

  it.runIf(reachable)('keeps the prompt for another try when the reply is empty', async () => {
    await asRole('service_role', null, async () => {
      const id = await promptedDraft('message', 903)
      expect((await edit(903, '   ')).outcome).toBe('empty')
      expect((await edit(903, 'ก'.repeat(60001))).outcome).toBe('empty')
      expect((await edit(903, 'ได้แล้ว')).outcome).toBe('edited')
      expect((await job(id)).message).toBe('ได้แล้ว')
    })
  })

  it.runIf(reachable)('refuses a prompt over a day old, another Org\'s, or a reply to no prompt', async () => {
    await asRole('service_role', null, async () => {
      const old = await promptedDraft('message', 904, '25 hours')
      expect((await edit(904, 'สาย')).outcome).toBe('stale')
      expect((await job(old)).message).toBe('ให้เช่า')
    })
    await asRole('service_role', null, async () => {
      await promptedDraft('message', 905)
      expect(await edit(905, 'ข้ามองค์กร', ORG_B)).toMatchObject({ outcome: 'gone', job_id: null })
      expect(await edit(999, 'ไม่ใช่คำขอแก้')).toMatchObject({ outcome: 'gone', job_id: null })
    })
  })

  it.runIf(reachable)('leaves a draft alone once it is no longer a draft', async () => {
    await asRole('service_role', null, async () => {
      const id = await promptedDraft('message', 906)
      await client.query(`UPDATE fb_post_jobs SET status = 'pending' WHERE id = $1`, [id])
      expect(await edit(906, 'หลังกดโพสต์')).toMatchObject({ outcome: 'gone', job_id: id })
      expect((await job(id)).message).toBe('ให้เช่า')
    })
  })

  it.runIf(reachable)('keeps a prompt whole: all four columns, or none', async () => {
    await asRole('service_role', null, async () => {
      const id = await promptedDraft('message', 907)
      await expect(client.query('UPDATE fb_post_jobs SET tg_edit_field = NULL WHERE id = $1', [id])).rejects.toThrow(/fb_post_jobs_edit_prompt_whole/)
    })
  })

  it.runIf(reachable)('keeps the function from Members', async () => {
    await asRole('authenticated', MEMBER_A, async () => {
      await expect(client.query(`SELECT * FROM fb_post_job_edit_from_review('${ORG_A}', 1, 1, 'x')`)).rejects.toThrow(/permission denied/)
    })
  })
})
