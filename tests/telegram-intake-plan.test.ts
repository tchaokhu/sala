/**
 * The decisions the telegram-intake Edge Function makes before it touches
 * Telegram or the database (ADR 0020). The function runs on Deno; its
 * judgement lives in plan.ts so it can be checked here.
 */

import { describe, expect, it } from 'vitest'
import {
  extractLinks,
  isFacebookLink,
  isRoomLike,
  photoPath,
  pickPhoto,
  planUpdate,
  sameSecret,
  statusReply,
  webhookSecret,
  type TgMessage,
} from '../supabase/functions/telegram-intake/plan'

const GROUP = -1001234567890

function msg(over: Partial<TgMessage>): TgMessage {
  return { message_id: 5, chat: { id: GROUP, type: 'supergroup' }, from: { id: 42, first_name: 'Fon' }, ...over }
}
const plan = (over: Partial<TgMessage>, group: number | null = GROUP) =>
  planUpdate({ update_id: 1, message: msg(over) }, group)

describe('which messages are rooms', () => {
  it('takes a room with a price and a phone number', () => {
    const p = plan({ text: 'คอนโด Cape Town ชั้น 12 ราคา 9,500 โทร 081-234-5678' })
    expect(p.kind).toBe('room')
  })

  it('stays out of the conversation', () => {
    expect(plan({ text: 'ok ขอบคุณครับ' })).toEqual({ kind: 'ignore', why: 'not about a room' })
  })

  it('takes a photo with no caption', () => {
    const p = plan({ photo: [{ file_id: 'a', width: 90, height: 90, file_size: 1000 }] })
    expect(p.kind).toBe('room')
  })

  it('takes an album photo that says nothing, so it joins its room', () => {
    const p = plan({ media_group_id: 'g1', photo: [{ file_id: 'a', width: 90, height: 90, file_size: 9e6 }] })
    expect(p).toMatchObject({ kind: 'room', mediaGroup: 'g1', photo: null })
  })

  it('marks a bare Facebook link as needing Chrome', () => {
    const p = plan({ text: 'https://www.facebook.com/groups/1/posts/2' })
    expect(p).toMatchObject({ kind: 'room', linkOnly: true, links: ['https://www.facebook.com/groups/1/posts/2'] })
  })

  it('does not wait for Chrome when the link comes with details', () => {
    const p = plan({ text: 'https://www.facebook.com/groups/1/posts/2 ห้อง 2 นอน 15,000' })
    expect(p).toMatchObject({ kind: 'room', linkOnly: false })
  })

  it('does not wait for Chrome for a link that is not Facebook', () => {
    expect(plan({ text: 'https://www.ddproperty.com/x' })).toMatchObject({ kind: 'room', linkOnly: false })
  })

  it('ignores other bots', () => {
    expect(plan({ text: '9,000', from: { id: 1, is_bot: true } }).kind).toBe('ignore')
  })
})

describe('where the bot acts', () => {
  it('answers /start anywhere, so the group id can be read before it is set', () => {
    expect(plan({ text: '/start' }, null)).toMatchObject({ kind: 'command', command: 'start', chatId: GROUP })
    expect(plan({ text: '/start@CozyKeysBot' }, null)).toMatchObject({ kind: 'command', command: 'start' })
  })

  it('takes no rooms until the group is set', () => {
    expect(plan({ text: '9,000 บาท' }, null)).toEqual({ kind: 'ignore', why: 'not the team group' })
  })

  it('takes no rooms from another chat', () => {
    expect(plan({ text: '9,000 บาท', chat: { id: 77, type: 'private' } })).toEqual({
      kind: 'ignore',
      why: 'not the team group',
    })
  })

  it('answers สถานะ in the group', () => {
    expect(plan({ text: 'สถานะ' })).toMatchObject({ kind: 'command', command: 'status', senderId: 42 })
    expect(plan({ text: '/status' })).toMatchObject({ kind: 'command', command: 'status' })
  })
})

describe('links', () => {
  it('reads marked, hidden and plain links once each, without trailing punctuation', () => {
    const text = 'ดู https://fb.com/a. และ ลิงก์นี้'
    const links = extractLinks(text, [
      { type: 'url', offset: 3, length: 17 },
      { type: 'text_link', offset: 23, length: 6, url: 'https://example.com/b' },
    ])
    expect(links.sort()).toEqual(['https://example.com/b', 'https://fb.com/a'])
  })

  it('knows a Facebook link', () => {
    expect(isFacebookLink('https://m.facebook.com/x')).toBe(true)
    expect(isFacebookLink('https://fb.me/x')).toBe(true)
    expect(isFacebookLink('https://notfacebook.com/x')).toBe(false)
    expect(isFacebookLink('not a link')).toBe(false)
  })

  it('counts a price written as 9.5k or a phone as a room', () => {
    expect(isRoomLike('ห้องละ 9.5k', [], false)).toBe(true)
    expect(isRoomLike('+66 81 234 5678', [], false)).toBe(true)
    expect(isRoomLike('ชั้น 12', [], false)).toBe(false)
  })
})

describe('photos', () => {
  it('takes the largest size Storage will hold', () => {
    const p = pickPhoto(
      msg({
        photo: [
          { file_id: 's', width: 90, height: 90, file_size: 2_000 },
          { file_id: 'm', width: 800, height: 800, file_size: 200_000 },
          { file_id: 'l', width: 4000, height: 4000, file_size: 6_000_000 },
        ],
      }),
    )
    expect(p).toEqual({ fileId: 'm', ext: 'jpg', contentType: 'image/jpeg' })
  })

  it('takes an image sent as a file, and nothing else sent as a file', () => {
    expect(pickPhoto(msg({ document: { file_id: 'd', mime_type: 'image/png', file_size: 10 } }))?.ext).toBe('png')
    expect(pickPhoto(msg({ document: { file_id: 'd', mime_type: 'application/pdf', file_size: 10 } }))).toBeNull()
  })

  it('keeps the photo under the Org, as the bucket policies require', () => {
    expect(photoPath('org', 'room', 7, 'jpg')).toBe('org/incoming/room/7.jpg')
  })
})

describe('the webhook secret', () => {
  it('differs per Org and per token, and fits Telegram’s alphabet', async () => {
    const a = await webhookSecret('123:abc', 'org-a')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(await webhookSecret('123:abc', 'org-a')).toBe(a)
    expect(await webhookSecret('123:abc', 'org-b')).not.toBe(a)
    expect(await webhookSecret('123:xyz', 'org-a')).not.toBe(a)
  })

  it('compares exactly', () => {
    expect(sameSecret('abc', 'abc')).toBe(true)
    expect(sameSecret('abc', 'abd')).toBe(false)
    expect(sameSecret('abc', 'ab')).toBe(false)
  })
})

describe('the status reply', () => {
  it('lists the sender’s rooms with where each stands', () => {
    const text = statusReply([
      { status: 'posted', text: 'Cape Town 9,500\nรายละเอียด', post_url: 'https://facebook.com/1', closed_reason: null, created_at: '' },
      { status: 'closed', text: '', post_url: null, closed_reason: 'มีในระบบแล้ว', created_at: '' },
    ])
    expect(text).toBe(
      'ห้องที่คุณส่งใน 7 วันที่ผ่านมา\n1. Cape Town 9,500: ขึ้นเพจแล้ว https://facebook.com/1\n2. ห้องที่ส่งเป็นรูป: ปิดแล้ว (มีในระบบแล้ว)',
    )
  })

  it('says so when there is nothing', () => {
    expect(statusReply([])).toBe('ยังไม่มีห้องที่คุณส่งใน 7 วันที่ผ่านมา')
  })
})
