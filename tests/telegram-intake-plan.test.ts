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
  planCallback,
  planEditReply,
  planUpdate,
  editPromptText,
  editedReply,
  escapeHtml,
  fbPostIsPublic,
  bangkokDay,
  bangkokLabel,
  bangkokToDate,
  dayButtons,
  daysFor,
  isSchedulable,
  reviewButtonData,
  scheduleButtonData,
  scheduleConfirmButtons,
  scheduledPostedReply,
  scheduledReply,
  slotButtons,
  slotsFor,
  unscheduleButtons,
  reviewButtons,
  reviewCommentText,
  reviewPhotos,
  reviewPostText,
  reviewPostedReply,
  roomPageUrl,
  sameSecret,
  startReply,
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

describe('draft review (ADR 0021)', () => {
  const NUT = 777001
  const JOB = '3fb578a4-1cb3-492b-9db3-6ea81521fe38'
  const press = (data: string, from = NUT, chat = NUT) =>
    planCallback(
      { update_id: 9, callback_query: { id: 'q1', from: { id: from }, data, message: { message_id: 50, chat: { id: chat, type: 'private' } } } },
      NUT,
    )

  it('answers /start in a private chat with the review secret, and in a group with the group one', () => {
    expect(startReply(NUT, true)).toContain('TELEGRAM_REVIEW_CHAT_ID')
    expect(startReply(GROUP, false)).toContain('TELEGRAM_GROUP_ID')
    const p = planUpdate({ update_id: 1, message: { message_id: 1, chat: { id: NUT, type: 'private' }, from: { id: NUT }, text: '/start' } }, GROUP)
    expect(p).toMatchObject({ kind: 'command', command: 'start', privateChat: true })
  })

  it('reads the three buttons from the reviewer', () => {
    expect(press(reviewButtonData('ask', JOB))).toMatchObject({ kind: 'review', action: 'ask', jobId: JOB, chatId: NUT, messageId: 50 })
    expect(press(reviewButtonData('confirm', JOB))).toMatchObject({ kind: 'review', action: 'confirm' })
    expect(press(reviewButtonData('cancel', JOB))).toMatchObject({ kind: 'review', action: 'cancel' })
  })

  it('refuses a press by anyone else in a private review chat, or in another chat', () => {
    expect(press(reviewButtonData('confirm', JOB), 42)).toEqual({ kind: 'refuse', queryId: 'q1' })
    expect(press(reviewButtonData('confirm', JOB), NUT, GROUP)).toEqual({ kind: 'refuse', queryId: 'q1' })
    expect(
      planCallback({ update_id: 9, callback_query: { id: 'q1', from: { id: NUT }, data: reviewButtonData('confirm', JOB), message: { message_id: 50, chat: { id: NUT, type: 'private' } } } }, null),
    ).toEqual({ kind: 'refuse', queryId: 'q1' })
  })

  describe('when the review chat is the team group', () => {
    const inGroup = (from: { id: number; is_bot?: boolean; first_name?: string }, chat = GROUP) =>
      planCallback(
        { update_id: 9, callback_query: { id: 'q2', from, data: reviewButtonData('confirm', JOB), message: { message_id: 60, chat: { id: chat, type: 'supergroup' } } } },
        GROUP,
      )

    it('lets anyone in the group press, and names who did', () => {
      expect(inGroup({ id: 42, first_name: 'Dear' })).toMatchObject({ kind: 'review', action: 'confirm', chatId: GROUP, pressedBy: 'Dear' })
      expect(inGroup({ id: NUT })).toMatchObject({ kind: 'review', pressedBy: null })
    })

    it('refuses the same button in any other chat, and from a bot', () => {
      expect(inGroup({ id: 42 }, -1009999999999)).toEqual({ kind: 'refuse', queryId: 'q2' })
      expect(inGroup({ id: 42 }, 42)).toEqual({ kind: 'refuse', queryId: 'q2' })
      expect(inGroup({ id: 43, is_bot: true })).toEqual({ kind: 'refuse', queryId: 'q2' })
    })

    it('says who posted', () => {
      expect(reviewPostedReply('https://fb.example/p/1', 'Dear')).toBe('✅ โพสต์ลงเพจแล้ว โดย Dear https://fb.example/p/1')
      expect(reviewPostedReply(null)).toBe('✅ โพสต์ลงเพจแล้ว')
    })
  })

  it('ignores presses that are not review buttons', () => {
    expect(press('hello').kind).toBe('ignore')
    expect(press('c:not-a-uuid').kind).toBe('ignore')
    expect(planCallback({ update_id: 9 }, NUT).kind).toBe('ignore')
  })

  it('keeps button data inside Telegram\'s 64 bytes', () => {
    expect(new TextEncoder().encode(reviewButtonData('confirm', JOB)).length).toBeLessThanOrEqual(64)
  })

  it('asks once more before posting', () => {
    const start = reviewButtons('start', JOB, 'https://sala.example/o/ck/incoming/r1')
    expect(start.inline_keyboard.map(r => r.map(b => b.text))).toEqual([['โพสต์ลงเพจ', '✏️ แก้ไข'], ['แก้ใน Sala']])
    expect(start.inline_keyboard[0][0].callback_data).toBe(reviewButtonData('ask', JOB))
    const asking = reviewButtons('asking', JOB, null)
    expect(asking.inline_keyboard.flat().map(b => b.callback_data)).toEqual([
      reviewButtonData('confirm', JOB),
      reviewButtonData('when', JOB),
      reviewButtonData('cancel', JOB),
    ])
    expect(reviewButtons('start', JOB, null).inline_keyboard).toHaveLength(1)
  })

  it('shows the photos the Property still lists, in the job\'s order, ten at most', () => {
    expect(reviewPhotos(['a/8.png', 'a/0.jpg', 'a/gone.jpg'], ['a/0.jpg', 'a/8.png'])).toEqual(['a/8.png', 'a/0.jpg'])
    const many = Array.from({ length: 14 }, (_, i) => `a/${i}.jpg`)
    expect(reviewPhotos(many, many)).toHaveLength(10)
  })

  it('says the draft is not posted, and fits Telegram\'s 4096 characters', () => {
    expect(reviewPostText('Ladda Condo View', 'ให้เช่า')).toMatch(/ยังไม่ได้โพสต์[\s\S]*ให้เช่า$/)
    expect(reviewPostText(null, 'ก'.repeat(5000)).length).toBeLessThanOrEqual(4096)
    expect(reviewCommentText(null)).toContain('ไม่มีคอมเมนต์')
    expect(reviewCommentText('For rent')).toContain('For rent')
  })

  it('links to the room page only on an https app address', () => {
    expect(roomPageUrl('https://sala-weld.vercel.app', 'cozy-keys', 'r1')).toBe('https://sala-weld.vercel.app/o/cozy-keys/incoming/r1')
    expect(roomPageUrl('http://sala.example', 'cozy-keys', 'r1')).toBeNull()
    expect(roomPageUrl(null, 'cozy-keys', 'r1')).toBeNull()
    expect(roomPageUrl('https://sala.example', 'cozy-keys', null)).toBeNull()
  })
})

describe('scheduling a Page post (ADR 0022)', () => {
  const NUT = 777001
  const JOB = '3fb578a4-1cb3-492b-9db3-6ea81521fe38'
  const press = (data: string) =>
    planCallback(
      { update_id: 9, callback_query: { id: 'q3', from: { id: 42, first_name: 'Dear' }, data, message: { message_id: 70, chat: { id: GROUP, type: 'supergroup' } } } },
      GROUP,
    )
  // Sat 26 Dec 2026, 13:30 in Bangkok.
  const NOW = new Date('2026-12-26T06:30:00Z')

  it('reads Bangkok wall time as UTC+7, and refuses dates that do not exist', () => {
    expect(bangkokToDate('202612261800')?.toISOString()).toBe('2026-12-26T11:00:00.000Z')
    expect(bangkokToDate('20261227')?.toISOString()).toBe('2026-12-26T17:00:00.000Z')
    expect(bangkokToDate('202602300800')).toBeNull()
    expect(bangkokToDate('202612262460')).toBeNull()
    expect(bangkokDay(new Date('2026-12-26T17:30:00Z'))).toBe('20261227')
    expect(bangkokLabel(bangkokToDate('202612261800')!)).toBe('ส. 26 ธ.ค. 18:00')
  })

  it('offers only the slots still ahead today, and the next week', () => {
    expect(slotsFor('20261226', NOW)).toEqual(['202612261500', '202612261800', '202612262000'])
    // 14:50 is not offered: the run that posts goes every five minutes.
    expect(slotsFor('20261226', new Date('2026-12-26T07:50:00Z'))).toEqual(['202612261800', '202612262000'])
    expect(daysFor(NOW)).toEqual(['20261226', '20261227', '20261228', '20261229', '20261230', '20261231', '20270101'])
    // Late at night, today has nothing left and drops out.
    expect(daysFor(new Date('2026-12-26T14:00:00Z'))[0]).toBe('20261227')
  })

  it('accepts a time only while it is on offer', () => {
    expect(isSchedulable('202612261800', NOW)).toBe(true)
    expect(isSchedulable('202612261200', NOW)).toBe(false)
    expect(isSchedulable('202612261730', NOW)).toBe(false)
    expect(isSchedulable('202701081800', NOW)).toBe(false)
  })

  it('reads the scheduling buttons, with the day or time', () => {
    expect(press(reviewButtonData('when', JOB))).toMatchObject({ kind: 'review', action: 'when', jobId: JOB, when: null })
    expect(press(scheduleButtonData('day', '20261227', JOB))).toMatchObject({ action: 'day', when: '20261227' })
    expect(press(scheduleButtonData('slot', '202612271800', JOB))).toMatchObject({ action: 'slot', when: '202612271800' })
    expect(press(scheduleButtonData('schedule', '202612271800', JOB))).toMatchObject({ action: 'schedule', when: '202612271800', pressedBy: 'Dear' })
    expect(press(reviewButtonData('unschedule', JOB))).toMatchObject({ action: 'unschedule' })
  })

  it('ignores a day or time that does not fit its button', () => {
    expect(press(`d:202612271800:${JOB}`).kind).toBe('ignore')
    expect(press(`k:20261227:${JOB}`).kind).toBe('ignore')
    expect(press(`k:202602301800:${JOB}`).kind).toBe('ignore')
    expect(press(`t:20261227:${JOB}`).kind).toBe('ignore')
  })

  it('refuses scheduling from anywhere but the review chat', () => {
    const elsewhere = planCallback(
      { update_id: 9, callback_query: { id: 'q4', from: { id: 42 }, data: scheduleButtonData('schedule', '202612271800', JOB), message: { message_id: 70, chat: { id: -1009999999999, type: 'supergroup' } } } },
      GROUP,
    )
    expect(elsewhere).toEqual({ kind: 'refuse', queryId: 'q4' })
    const privateOther = planCallback(
      { update_id: 9, callback_query: { id: 'q5', from: { id: 42 }, data: reviewButtonData('when', JOB), message: { message_id: 70, chat: { id: NUT, type: 'private' } } } },
      NUT,
    )
    expect(privateOther).toEqual({ kind: 'refuse', queryId: 'q5' })
  })

  it('keeps every button inside Telegram\'s 64 bytes', () => {
    const all = [
      ...dayButtons(JOB, NOW).inline_keyboard.flat(),
      ...slotButtons(JOB, '20261227', NOW).inline_keyboard.flat(),
      ...scheduleConfirmButtons(JOB, '202612271800').inline_keyboard.flat(),
      ...unscheduleButtons(JOB).inline_keyboard.flat(),
    ]
    for (const b of all) expect(new TextEncoder().encode(b.callback_data!).length).toBeLessThanOrEqual(64)
  })

  it('lays out the days and times, each with a way back', () => {
    const days = dayButtons(JOB, NOW).inline_keyboard
    expect(days.flat().map(b => b.text).slice(0, 3)).toEqual(['วันนี้', 'พรุ่งนี้', 'จ. 28 ธ.ค.'])
    expect(days.at(-1)![0].callback_data).toBe(reviewButtonData('ask', JOB))
    const times = slotButtons(JOB, '20261227', NOW).inline_keyboard
    expect(times.flat().map(b => b.text)).toEqual(['08:00', '10:00', '12:00', '15:00', '18:00', '20:00', '« เลือกวันใหม่'])
    const confirm = scheduleConfirmButtons(JOB, '202612271800').inline_keyboard
    expect(confirm[0][0]).toEqual({ text: 'ยืนยัน ตั้งเวลา อา. 27 ธ.ค. 18:00', callback_data: scheduleButtonData('schedule', '202612271800', JOB) })
  })

  it('says when it will post, who set it, and when it went up', () => {
    expect(scheduledReply(bangkokToDate('202612271800')!, 'Dear')).toMatch(/^⏰ ตั้งเวลาโพสต์ลงเพจ อา\. 27 ธ\.ค\. 18:00 แล้ว โดย Dear\n.*Meta Business Suite/)
    expect(scheduledPostedReply('https://fb.example/p/1', 'Dear')).toBe('✅ โพสต์ลงเพจตามเวลาแล้ว (ตั้งเวลาโดย Dear) https://fb.example/p/1')
    expect(scheduledPostedReply(null, null)).toBe('✅ โพสต์ลงเพจตามเวลาแล้ว')
  })
})

describe('editing a draft from Telegram (ADR 0023)', () => {
  const JOB = '3fb578a4-1cb3-492b-9db3-6ea81521fe38'
  const BOT = 8000001
  const reply = (over: Partial<TgMessage> = {}, chat = GROUP) =>
    planEditReply(
      {
        update_id: 3,
        message: {
          message_id: 71,
          chat: { id: chat, type: chat > 0 ? 'private' : 'supergroup' },
          from: { id: 42, first_name: 'Dear' },
          text: 'ให้เช่า 8,000 บาท',
          reply_to_message: { message_id: 70, from: { id: BOT, is_bot: true } },
          ...over,
        },
      },
      GROUP,
    )

  it('offers แก้ไข beside โพสต์ลงเพจ, then asks which part', () => {
    const start = reviewButtons('start', JOB, null)
    expect(start.inline_keyboard[0][1]).toEqual({ text: '✏️ แก้ไข', callback_data: reviewButtonData('edit', JOB) })
    const editing = reviewButtons('editing', JOB, null)
    expect(editing.inline_keyboard.flat().map(b => b.callback_data)).toEqual([
      reviewButtonData('editPost', JOB),
      reviewButtonData('editComment', JOB),
      reviewButtonData('cancel', JOB),
    ])
  })

  it('reads the three edit buttons from anyone in the group', () => {
    const press = (data: string) =>
      planCallback(
        { update_id: 9, callback_query: { id: 'q3', from: { id: 42, first_name: 'Dear' }, data, message: { message_id: 60, chat: { id: GROUP, type: 'supergroup' } } } },
        GROUP,
      )
    expect(press(reviewButtonData('edit', JOB))).toMatchObject({ kind: 'review', action: 'edit', jobId: JOB })
    expect(press(reviewButtonData('editPost', JOB))).toMatchObject({ kind: 'review', action: 'editPost', pressedBy: 'Dear' })
    expect(press(reviewButtonData('editComment', JOB))).toMatchObject({ kind: 'review', action: 'editComment' })
  })

  it('takes a person\'s reply to a bot message in the review chat as a possible edit', () => {
    expect(reply()).toEqual({ chatId: GROUP, messageId: 71, promptId: 70, text: 'ให้เช่า 8,000 บาท', senderName: 'Dear' })
  })

  it('leaves everything else to the usual handling', () => {
    expect(reply({ reply_to_message: undefined })).toBeNull()
    expect(reply({ reply_to_message: { message_id: 70, from: { id: 42 } } })).toBeNull()
    expect(reply({ from: { id: 43, is_bot: true } })).toBeNull()
    expect(reply({ text: '   ' })).toBeNull()
    expect(reply({}, -1009999999999)).toBeNull()
    expect(planEditReply({ update_id: 3 }, GROUP)).toBeNull()
    expect(planEditReply({ update_id: 3, message: { message_id: 1, chat: { id: GROUP, type: 'supergroup' }, from: { id: 42 }, text: 'x', reply_to_message: { message_id: 2, from: { id: BOT, is_bot: true } } } }, null)).toBeNull()
  })

  it('in a private review chat, takes only its owner\'s reply', () => {
    const NUT = 777001
    const own = planEditReply(
      { update_id: 3, message: { message_id: 5, chat: { id: NUT, type: 'private' }, from: { id: NUT }, text: 'ใหม่', reply_to_message: { message_id: 4, from: { id: BOT, is_bot: true } } } },
      NUT,
    )
    expect(own).toMatchObject({ promptId: 4, text: 'ใหม่' })
  })

  it('shows the current text in a box that copies, escaped for HTML', () => {
    const p = editPromptText('message', 'ราคา <8,000> & ต่อรองได้', 'Dear')
    expect(p).toContain('แก้โพสต์ไทย (Dear)')
    expect(p).toContain('<pre>ราคา &lt;8,000&gt; &amp; ต่อรองได้</pre>')
    expect(editPromptText('comment', null, null)).toContain('ยังไม่มีข้อความ')
    expect(escapeHtml('a<b>&c')).toBe('a&lt;b&gt;&amp;c')
  })

  it('fits a long text into one message without breaking the HTML', () => {
    const p = editPromptText('message', '&'.repeat(5000), null)
    expect(p.length).toBeLessThanOrEqual(4096)
    expect(p).toMatch(/<pre>(&amp;)+\n…\(ยาวเกิน คัดลอกจากร่างด้านบนแทน\)<\/pre>$/)
  })

  it('says what was edited, by whom, and that the old copy\'s buttons are off', () => {
    expect(editedReply('comment', 'Dear')).toBe('✏️ แก้คอมเมนต์ภาษาอังกฤษแล้ว โดย Dear ส่งร่างฉบับใหม่ไว้ด้านล่าง ปุ่มใต้ฉบับเก่าใช้ไม่ได้แล้ว')
    expect(editedReply('message', null)).toContain('แก้โพสต์ไทยแล้ว ส่งร่างฉบับใหม่')
  })
})

describe('telling a public Facebook post from a closed one (ADR 0024)', () => {
  // The head of a public group post as Facebook sends it to a server that is not signed in.
  const publicPost = [
    '<html><head><title>Cheap Condo Sriracha | ปล่อยเช่า ดี คอนโด บลิซ | Facebook</title>',
    '<meta property="og:type" content="video.other" />',
    '<meta property="og:title" content="&#x1f381; &#xe1b;&#xe25;&#xe48;&#xe2d;&#xe22;&#xe40;&#xe0a;&#xe48;&#xe32; | Facebook" />',
    '<meta property="og:description" content="&#xe1b;&#xe25;&#xe48;&#xe2d;&#xe22;&#xe40;&#xe0a;&#xe48;&#xe32; &#xe14;&#xe35; &#xe04;&#xe2d;&#xe19;&#xe42;&#xe14; ห้องขนาด 24.7 ค่าเช่า 8,000..." />',
    '<meta property="og:url" content="https://www.facebook.com/groups/451332015067863/posts/3429774167223618/" />',
    '</head><body>…</body></html>',
  ].join('\n')

  it('sees a post anyone can open', () => {
    expect(fbPostIsPublic(publicPost)).toBe(true)
    expect(fbPostIsPublic(publicPost.replace('/groups/451332015067863/posts/3429774167223618/', '/permalink.php?story_fbid=1&id=2'))).toBe(true)
    expect(fbPostIsPublic(publicPost.replace(/property="og:url" content="[^"]*"/, "property='og:url' content='https://m.facebook.com/groups/1/permalink/2/'"))).toBe(true)
  })

  it('sees the sign-in page of a closed group as not public', () => {
    const signIn = '<meta property="og:url" content="https://www.facebook.com/login/" /><meta property="og:title" content="Log in to Facebook" />'
    expect(fbPostIsPublic(signIn)).toBe(false)
    expect(fbPostIsPublic('<html><head><title>Facebook</title></head></html>')).toBe(false)
  })

  it('needs the post\'s own text, and an address on Facebook', () => {
    expect(fbPostIsPublic(publicPost.replace(/property="og:description" content="[^"]*"/, 'property="og:description" content=""'))).toBe(false)
    expect(fbPostIsPublic(publicPost.replace('https://www.facebook.com/groups', 'https://evil.example/groups'))).toBe(false)
    expect(fbPostIsPublic(publicPost.replace('/groups/451332015067863/posts/3429774167223618/', '/groups/451332015067863/'))).toBe(false)
  })
})
