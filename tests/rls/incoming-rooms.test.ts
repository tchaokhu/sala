/**
 * Incoming Rooms (0027, ADR 0020), against the real policies and functions.
 *
 * The bot writes rooms with the service role through two functions; Members
 * read and decide them through RLS. These check that one Org never sees
 * another's rooms, that the functions are out of reach of a signed-in user,
 * that messages fold into rooms the way the bot relies on, and that a post
 * going up marks its room posted.
 *
 *   docker compose up -d && npm run db:reset && npx vitest run tests/rls/incoming-rooms.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://sala:sala@localhost:54329/sala'

const ORG_A = '0a000000-0000-0000-0000-0000000000e7'
const ORG_B = '0b000000-0000-0000-0000-0000000000e7'
const MEMBER_A = 'aa000000-0000-0000-0000-0000000000e7'
const MEMBER_B = 'bb000000-0000-0000-0000-0000000000e7'
const PROP_A = '11000000-0000-0000-0000-0000000000e7'
const PROP_B = '13000000-0000-0000-0000-0000000000e7'
const CHAT = -1001234567890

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

/** Run statements as a role, always rolled back. */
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

/** Fold one message in. Run inside a transaction the caller rolls back. */
async function take(
  message: number,
  opts: { sender?: number; group?: string | null; text?: string; links?: string[]; linkOnly?: boolean; org?: string } = {},
) {
  const { rows } = await client.query<{ room_id: string; created: boolean; repeated: boolean }>(
    `SELECT * FROM incoming_room_take_message($1, $2, $3, 'Fon', $4, $5, $6, $7, $8)`,
    [
      opts.org ?? ORG_A,
      CHAT,
      opts.sender ?? 42,
      message,
      opts.group ?? null,
      opts.text ?? '',
      opts.links ?? [],
      opts.linkOnly ?? false,
    ],
  )
  return rows[0]
}

beforeAll(async () => {
  if (!reachable) return
  await client.query('DELETE FROM orgs WHERE id = ANY($1)', [[ORG_A, ORG_B]])
  await client.query(
    `INSERT INTO orgs (id, slug, name) VALUES ($1,'incoming-a','In A'), ($2,'incoming-b','In B')`,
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

describe('incoming_rooms across Orgs', () => {
  it('has a database to inspect', () => {
    expect(reachable, `Cannot reach ${DATABASE_URL}. Run: docker compose up -d && npm run db:reset`).toBe(true)
  })

  it.runIf(reachable)('hides one Org’s rooms from another', async () => {
    await client.query('BEGIN')
    try {
      await take(1)
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [MEMBER_B])
      await client.query('SET LOCAL ROLE authenticated')
      const { rows } = await client.query('SELECT count(*)::int AS n FROM incoming_rooms')
      expect(rows[0].n).toBe(0)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('lets a Member see and decide their own Org’s room', async () => {
    await client.query('BEGIN')
    try {
      const room = await take(1, { text: 'ห้องว่าง 9,000' })
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [MEMBER_A])
      await client.query('SET LOCAL ROLE authenticated')
      const { rowCount } = await client.query(
        `UPDATE incoming_rooms SET status = 'closed', closed_reason = 'Not a room' WHERE id = $1`,
        [room.room_id],
      )
      expect(rowCount).toBe(1)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('refuses a room pointing at another Org’s Property', async () => {
    await client.query('BEGIN')
    try {
      const room = await take(1)
      await expect(
        client.query(`UPDATE incoming_rooms SET match_property_id = $1 WHERE id = $2`, [PROP_B, room.room_id]),
      ).rejects.toThrow(/incoming_rooms_match_property_fkey/)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('keeps the bot’s functions away from a signed-in user', async () => {
    await expect(
      asRole('authenticated', MEMBER_A, () =>
        client.query(`SELECT * FROM incoming_room_take_message($1, 1, 1, 'x', 1, null, 'x', '{}', false)`, [ORG_A]),
      ),
    ).rejects.toThrow(/permission denied/i)
    await expect(
      asRole('authenticated', MEMBER_A, () =>
        client.query(`SELECT incoming_room_add_photo(gen_random_uuid(), 'x')`),
      ),
    ).rejects.toThrow(/permission denied/i)
  })

  it.runIf(reachable)('lets the service role call them', async () => {
    const row = await asRole('service_role', null, () =>
      client
        .query(`SELECT * FROM incoming_room_take_message($1, $2, 7, 'x', 99, null, 'hi', '{}', false)`, [ORG_A, CHAT])
        .then(r => r.rows[0]),
    )
    expect(row.created).toBe(true)
  })
})

describe('how messages fold into rooms', () => {
  it.runIf(reachable)('adds a resent message once', async () => {
    await client.query('BEGIN')
    try {
      const first = await take(10, { text: 'Condo A' })
      const again = await take(10, { text: 'Condo A' })
      expect(again).toEqual({ room_id: first.room_id, created: false, repeated: true })
      const { rows } = await client.query('SELECT text, tg_message_ids FROM incoming_rooms WHERE id = $1', [first.room_id])
      expect(rows[0].text).toBe('Condo A')
      expect(rows[0].tg_message_ids.map(Number)).toEqual([10])
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('folds a sender’s follow-up into the same room', async () => {
    await client.query('BEGIN')
    try {
      const first = await take(10, { text: 'Condo A', links: ['https://facebook.com/p/1'] })
      const second = await take(11, { text: 'ราคา 9,000' })
      expect(second.room_id).toBe(first.room_id)
      const { rows } = await client.query('SELECT text FROM incoming_rooms WHERE id = $1', [first.room_id])
      expect(rows[0].text).toBe('Condo A\n\nราคา 9,000')
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('starts a new room for a different link', async () => {
    await client.query('BEGIN')
    try {
      const first = await take(10, { links: ['https://facebook.com/p/1'] })
      const second = await take(11, { links: ['https://facebook.com/p/2'] })
      expect(second.created).toBe(true)
      expect(second.room_id).not.toBe(first.room_id)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('keeps two senders’ rooms apart', async () => {
    await client.query('BEGIN')
    try {
      const a = await take(10, { sender: 1, text: 'one' })
      const b = await take(11, { sender: 2, text: 'two' })
      expect(b.room_id).not.toBe(a.room_id)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('puts an album in one room, even from a fresh sender', async () => {
    await client.query('BEGIN')
    try {
      const a = await take(10, { group: 'album-1' })
      await client.query(`UPDATE incoming_rooms SET last_message_at = now() - interval '1 hour' WHERE id = $1`, [a.room_id])
      const b = await take(11, { group: 'album-1' })
      expect(b.room_id).toBe(a.room_id)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('starts a new room after ten quiet minutes', async () => {
    await client.query('BEGIN')
    try {
      const a = await take(10, { text: 'one' })
      await client.query(`UPDATE incoming_rooms SET last_message_at = now() - interval '11 minutes' WHERE id = $1`, [a.room_id])
      const b = await take(11, { text: 'two' })
      expect(b.room_id).not.toBe(a.room_id)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('waits for Chrome on a bare Facebook link, and not once a photo comes', async () => {
    await client.query('BEGIN')
    try {
      const a = await take(10, { links: ['https://facebook.com/p/1'], linkOnly: true })
      const status = async () =>
        (await client.query('SELECT status FROM incoming_rooms WHERE id = $1', [a.room_id])).rows[0].status
      expect(await status()).toBe('needs_chrome')
      const added = await client.query('SELECT incoming_room_add_photo($1, $2) AS ok', [a.room_id, `${ORG_A}/incoming/x/1.jpg`])
      expect(added.rows[0].ok).toBe(true)
      expect(await status()).toBe('received')
      const twice = await client.query('SELECT incoming_room_add_photo($1, $2) AS ok', [a.room_id, `${ORG_A}/incoming/x/1.jpg`])
      expect(twice.rows[0].ok).toBe(false)
    } finally {
      await client.query('ROLLBACK')
    }
  })
})

describe('drafts and posts', () => {
  const draft = (status = 'draft') =>
    client.query(
      `INSERT INTO fb_post_jobs (org_id, property_id, message, status) VALUES ($1, $2, 'ให้เช่า', $3) RETURNING id`,
      [ORG_A, PROP_A, status],
    )

  it.runIf(reachable)('allows one draft per room, and no draft beside a post in flight', async () => {
    await client.query('BEGIN')
    try {
      await draft()
      await expect(draft('pending')).rejects.toThrow(/fb_post_jobs_one_open_per_property/)
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('marks the room posted, with its link, when the post goes up', async () => {
    await client.query('BEGIN')
    try {
      const room = await take(10, { text: 'Condo A' })
      await client.query(`UPDATE incoming_rooms SET status = 'approved', property_id = $1 WHERE id = $2`, [PROP_A, room.room_id])
      const job = await draft('running')
      await client.query(`UPDATE fb_post_jobs SET status = 'done', post_url = 'https://facebook.com/1_2' WHERE id = $1`, [job.rows[0].id])
      const { rows } = await client.query('SELECT status, post_url FROM incoming_rooms WHERE id = $1', [room.room_id])
      expect(rows[0]).toEqual({ status: 'posted', post_url: 'https://facebook.com/1_2' })
    } finally {
      await client.query('ROLLBACK')
    }
  })

  it.runIf(reachable)('refuses to close a room without a reason', async () => {
    await client.query('BEGIN')
    try {
      const room = await take(10)
      await expect(
        client.query(`UPDATE incoming_rooms SET status = 'closed' WHERE id = $1`, [room.room_id]),
      ).rejects.toThrow(/incoming_rooms_closed_has_reason/)
    } finally {
      await client.query('ROLLBACK')
    }
  })
})
