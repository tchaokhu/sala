// The decisions the telegram-intake function makes, kept free of Deno and of
// the network so vitest can check them (tests/telegram-intake-plan.test.ts).
// index.ts is the thin part that carries them to Telegram and Supabase.
// See ADR 0020.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The Storage bucket's own limit (0002). Telegram can send bigger; those are skipped. */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024

/** The parts of a Telegram update this function reads. Everything else is ignored. */
export interface TgEntity {
  type: string
  offset: number
  length: number
  url?: string
}
export interface TgPhotoSize {
  file_id: string
  file_size?: number
  width: number
  height: number
}
export interface TgMessage {
  message_id: number
  chat: { id: number; type: string }
  from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string }
  media_group_id?: string
  text?: string
  caption?: string
  entities?: TgEntity[]
  caption_entities?: TgEntity[]
  photo?: TgPhotoSize[]
  document?: { file_id: string; mime_type?: string; file_size?: number }
  /** The message this one answers, when it is a reply. Only who sent it and its id are read. */
  reply_to_message?: { message_id: number; from?: { id: number; is_bot?: boolean } }
}
export interface TgCallbackQuery {
  id: string
  from: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string }
  /** The bot's own message the button is on. Absent when it is too old for Telegram to send. */
  message?: { message_id: number; chat: { id: number; type: string } }
  data?: string
}
export interface TgUpdate {
  update_id: number
  message?: TgMessage
  callback_query?: TgCallbackQuery
}

export interface PhotoToFetch {
  fileId: string
  ext: 'jpg' | 'png' | 'webp'
  contentType: string
}

export type Plan =
  | { kind: 'ignore'; why: string }
  | { kind: 'command'; command: 'start'; chatId: number; messageId: number; senderId: number | null; privateChat: boolean }
  | { kind: 'command'; command: 'status'; chatId: number; messageId: number; senderId: number | null }
  | {
      kind: 'room'
      chatId: number
      messageId: number
      senderId: number | null
      senderName: string | null
      mediaGroup: string | null
      text: string
      links: string[]
      /** A Facebook link and nothing else: it needs Chrome to read. */
      linkOnly: boolean
      photo: PhotoToFetch | null
    }

const URL_IN_TEXT = /https?:\/\/[^\s<>"'()]+/gi

/** Every link in a message: the ones Telegram marked, and any it did not. */
export function extractLinks(text: string, entities: TgEntity[] | undefined): string[] {
  const out = new Set<string>()
  for (const e of entities ?? []) {
    if (e.type === 'text_link' && e.url) out.add(cleanLink(e.url))
    if (e.type === 'url') out.add(cleanLink(sliceUtf16(text, e.offset, e.length)))
  }
  for (const m of text.match(URL_IN_TEXT) ?? []) out.add(cleanLink(m))
  return [...out].filter(u => /^https?:\/\//i.test(u))
}

/** Telegram's offsets count UTF-16 code units, which is what JS strings are. */
function sliceUtf16(text: string, offset: number, length: number) {
  return text.slice(offset, offset + length)
}

/** Trailing punctuation that was the end of a sentence, not of the link. */
function cleanLink(url: string) {
  return url.trim().replace(/[.,;:!?)\]]+$/, '')
}

export function isFacebookLink(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'fb.com' || host === 'fb.me' || host === 'facebook.com' || host.endsWith('.facebook.com')
  } catch {
    return false
  }
}

/** A phone number as people type them in Thailand: 0x, +66, with spaces or dashes. */
const PHONE = /(?:\+66|0)[\s-]?\d(?:[\s-]?\d){7,8}/
/** A price: a number of four or more digits (9000, 9,000) or a k-shorthand (9k, 9.5k). */
const PRICE = /\d{1,3}(?:,\d{3})+|\d{4,}|\d+(?:\.\d+)?\s?[kK]\b|บาท/

/**
 * Whether a message is about a room, rather than talk in the group. A room
 * comes with a link, a photo, a phone number or a price; "ok" and "thanks" do
 * not, and the bot stays out of the conversation.
 */
export function isRoomLike(text: string, links: string[], hasPhoto: boolean): boolean {
  return hasPhoto || links.length > 0 || PHONE.test(text) || PRICE.test(text)
}

/** The text with its links taken out, to tell a bare link from a link with words. */
function textWithoutLinks(text: string, links: string[]) {
  let rest = text
  for (const l of links) rest = rest.split(l).join(' ')
  return rest.replace(URL_IN_TEXT, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * The largest photo Telegram offers that Storage will take. Telegram lists
 * sizes smallest first; a size with no file_size is taken on trust and the
 * download checks it.
 */
export function pickPhoto(message: TgMessage): PhotoToFetch | null {
  if (message.photo?.length) {
    const fits = message.photo.filter(p => (p.file_size ?? 0) <= MAX_PHOTO_BYTES)
    const best = fits.at(-1)
    return best ? { fileId: best.file_id, ext: 'jpg', contentType: 'image/jpeg' } : null
  }
  const doc = message.document
  if (doc && (doc.file_size ?? 0) <= MAX_PHOTO_BYTES) {
    if (doc.mime_type === 'image/jpeg') return { fileId: doc.file_id, ext: 'jpg', contentType: 'image/jpeg' }
    if (doc.mime_type === 'image/png') return { fileId: doc.file_id, ext: 'png', contentType: 'image/png' }
    if (doc.mime_type === 'image/webp') return { fileId: doc.file_id, ext: 'webp', contentType: 'image/webp' }
  }
  return null
}

function senderName(from: TgMessage['from']): string | null {
  if (!from) return null
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ').trim()
  return (name || from.username || '').slice(0, 100) || null
}

/**
 * What to do with one update.
 *
 * `groupId` is the TELEGRAM_GROUP_ID secret, or null while it is not set. Until
 * it is, the bot answers /start with the chat's id, so Nut can read it and set
 * the secret, and does nothing else. After, it acts only in that group.
 */
export function planUpdate(update: TgUpdate, groupId: number | null): Plan {
  const m = update.message
  if (!m) return { kind: 'ignore', why: 'not a new message' }
  if (m.from?.is_bot) return { kind: 'ignore', why: 'from a bot' }

  const text = (m.text ?? m.caption ?? '').trim()
  const command = text.split(/\s+/)[0]?.toLowerCase().replace(/@.*$/, '') ?? ''
  const senderId = m.from?.id ?? null

  if (command === '/start') {
    return { kind: 'command', command: 'start', chatId: m.chat.id, messageId: m.message_id, senderId, privateChat: m.chat.type === 'private' }
  }
  if (groupId === null || m.chat.id !== groupId) return { kind: 'ignore', why: 'not the team group' }
  if (command === '/status' || text === 'สถานะ') {
    return { kind: 'command', command: 'status', chatId: m.chat.id, messageId: m.message_id, senderId }
  }

  const links = extractLinks(text, m.entities ?? m.caption_entities)
  const photo = pickPhoto(m)
  // An album's other photos come as their own messages with no caption; they
  // belong to the room the first one started even though they say nothing.
  if (!isRoomLike(text, links, photo !== null || Boolean(m.photo?.length)) && !m.media_group_id) {
    return { kind: 'ignore', why: 'not about a room' }
  }

  const linkOnly =
    photo === null &&
    links.length > 0 &&
    links.every(isFacebookLink) &&
    textWithoutLinks(text, links).length === 0

  return {
    kind: 'room',
    chatId: m.chat.id,
    messageId: m.message_id,
    senderId,
    senderName: senderName(m.from),
    mediaGroup: m.media_group_id ?? null,
    text: text.slice(0, 4000),
    links: links.slice(0, 10),
    linkOnly,
    photo,
  }
}

/** Where a room's photo is kept: under the Org, so the bucket's policies apply (0002). */
export function photoPath(orgId: string, roomId: string, messageId: number, ext: string) {
  return `${orgId}/incoming/${roomId}/${messageId}.${ext}`
}

/**
 * The secret Telegram sends back with every update, derived from the bot token
 * and the Org so nothing else has to be stored. Only someone holding the token
 * can make it, and a request without it is refused. Telegram allows
 * A-Z a-z 0-9 _ - and up to 256 characters; hex fits.
 */
export async function webhookSecret(botToken: string, orgId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(botToken),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`sala-telegram-webhook:${orgId}`))
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Compare without stopping at the first different character. */
export function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** The board's columns, as the team reads them in Thai. */
export const STATUS_TH: Record<string, string> = {
  received: 'รับแล้ว รอ Claude อ่าน',
  needs_chrome: 'รอเปิดใน Chrome',
  to_approve: 'รอคุณ Nut อนุมัติ',
  approved: 'อนุมัติแล้ว รอโพสต์',
  posted: 'ขึ้นเพจแล้ว',
  closed: 'ปิดแล้ว',
}

export interface StatusRow {
  status: string
  text: string
  post_url: string | null
  closed_reason: string | null
  created_at: string
}

/** The answer to "สถานะ": the sender's rooms from the last week, newest first. */
export function statusReply(rows: StatusRow[]): string {
  if (rows.length === 0) return 'ยังไม่มีห้องที่คุณส่งใน 7 วันที่ผ่านมา'
  const lines = rows.slice(0, 10).map((r, i) => {
    const first = r.text.split('\n').map(s => s.trim()).find(Boolean) ?? 'ห้องที่ส่งเป็นรูป'
    const label = STATUS_TH[r.status] ?? r.status
    const extra = r.status === 'posted' && r.post_url ? ` ${r.post_url}` : r.status === 'closed' && r.closed_reason ? ` (${r.closed_reason})` : ''
    return `${i + 1}. ${first.slice(0, 60)}: ${label}${extra}`
  })
  return ['ห้องที่คุณส่งใน 7 วันที่ผ่านมา', ...lines].join('\n')
}

export const LINK_ONLY_REPLY =
  'ได้ลิงก์แล้วครับ โพสต์นี้เปิดอ่านจากระบบไม่ได้ (น่าจะเป็นกลุ่มปิด) ต้องรอเปิดอ่านใน Chrome ถ้าส่งรายละเอียดกับรูปมาด้วย จะขึ้นบอร์ดได้เร็วกว่า'

/** A Facebook link anyone can open: Claude reads it and drafts the Page post without waiting (ADR 0024). */
export const PUBLIC_LINK_REPLY =
  'ได้ลิงก์แล้วครับ โพสต์นี้เปิดอ่านได้ ไม่ต้องรอ Chrome Claude จะอ่านแล้วส่งร่างโพสต์เพจมาที่กลุ่มนี้ให้ตรวจก่อนโพสต์'

// --- Reading a Facebook link from the server (ADR 0024) ------------------------
//
// A post in a public group opens without signing in, so it can be read from
// the cloud. One in a closed group shows Facebook's sign-in page instead. The
// bot asks Facebook once, when the link arrives, and only to tell the two
// apart: the room goes to "received" (Claude reads it now) or "needs_chrome".

/** How many redirects to follow from a share link to the post. */
export const FB_MAX_HOPS = 4

/** The content of one <meta property="..."> tag, or null. */
function metaContent(html: string, property: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${property.replace(/[:.]/g, '\\$&')}["'][^>]*>`, 'i')
  const tag = re.exec(html)?.[0]
  if (!tag) return null
  const m = /content="([^"]*)"|content='([^']*)'/i.exec(tag)
  return m ? (m[1] ?? m[2]) : null
}

/**
 * Whether a Facebook page, as the server got it without signing in, shows a
 * post: it names the post's own address and carries the post's text. The
 * sign-in page carries neither.
 */
export function fbPostIsPublic(html: string): boolean {
  const url = metaContent(html, 'og:url') ?? ''
  const text = metaContent(html, 'og:description') ?? ''
  if (!/^https:\/\/(?:www\.|m\.)?facebook\.com\//i.test(url)) return false
  if (/\/(?:login|checkpoint|recover)\b/i.test(url)) return false
  const isPost = /\/(?:posts|permalink)\/\d+|permalink\.php|story_fbid=|\/photo|\/videos?\//i.test(url)
  return isPost && text.trim().length >= 20
}

export function postedReply(postUrl: string): string {
  return `ห้องนี้ขึ้นเพจแล้วครับ ${postUrl}`
}

/** The answer to /start: the chat's id, and which secret it belongs in. */
export function startReply(chatId: number, privateChat: boolean): string {
  return privateChat
    ? `chat id ของแชทนี้คือ ${chatId}\nใส่เลขนี้เป็น TELEGRAM_REVIEW_CHAT_ID ใน Supabase แล้วบอทจะส่งร่างโพสต์เพจมาให้ตรวจที่แชทนี้`
    : `chat id ของห้องนี้คือ ${chatId}\nใส่เลขนี้เป็น TELEGRAM_GROUP_ID ใน Supabase แล้วบอทจะเริ่มรับห้องจากกลุ่มนี้`
}

// --- Draft review (ADR 0021) -------------------------------------------------
//
// A draft Page post goes to one chat, TELEGRAM_REVIEW_CHAT_ID: Nut's private
// chat with the bot, or the team group. It arrives as the photos, the Thai
// post, then the English comment with the buttons. "Post to the Page" asks once
// more, to post now or at a time chosen with buttons (ADR 0022), before
// anything is published. In a private chat only its owner can press; in a
// group, anyone in that group can, and the reply names who posted.

/** Telegram's limit for one message's text. */
const MAX_TEXT = 4096
/** Telegram's limit for one album, and the Page's for one post. */
export const MAX_REVIEW_PHOTOS = 10

export type ReviewAction = 'ask' | 'confirm' | 'cancel' | 'when' | 'unschedule' | 'edit' | 'editPost' | 'editComment'
export type ScheduleAction = 'day' | 'slot' | 'schedule'
const ACTION_CODE: Record<ReviewAction, string> = {
  ask: 'p', confirm: 'c', cancel: 'x', when: 't', unschedule: 'u', edit: 'e', editPost: 'm', editComment: 'n',
}
const SCHEDULE_CODE: Record<ScheduleAction, string> = { day: 'd', slot: 's', schedule: 'k' }
const CODE_ACTION: Record<string, ReviewAction | ScheduleAction> = {
  p: 'ask', c: 'confirm', x: 'cancel', t: 'when', u: 'unschedule', d: 'day', s: 'slot', k: 'schedule',
  e: 'edit', m: 'editPost', n: 'editComment',
}

/** A button's data: one letter and the job id, well inside Telegram's 64 bytes. */
export function reviewButtonData(action: ReviewAction, jobId: string): string {
  return `${ACTION_CODE[action]}:${jobId}`
}

/**
 * A scheduling button's data: one letter, a Bangkok day (yyyymmdd) or minute
 * (yyyymmddhhmm), and the job id. At most 2 + 12 + 1 + 36 = 51 bytes.
 */
export function scheduleButtonData(action: ScheduleAction, when: string, jobId: string): string {
  return `${SCHEDULE_CODE[action]}:${when}:${jobId}`
}

export type CallbackPlan =
  | { kind: 'ignore'; why: string }
  | { kind: 'refuse'; queryId: string }
  | {
      kind: 'review'
      queryId: string
      action: ReviewAction | ScheduleAction
      jobId: string
      /** For day: yyyymmdd. For slot and schedule: yyyymmddhhmm, Bangkok time. */
      when: string | null
      chatId: number
      messageId: number
      /** Who pressed, as Telegram names them, for the reply after posting. */
      pressedBy: string | null
    }

const PLAIN_BUTTON = /^([pcxtuemn]):([0-9a-f-]{36})$/i
const TIMED_BUTTON = /^([dsk]):(\d{8}|\d{12}):([0-9a-f-]{36})$/i

/**
 * What to do with a button press. A press counts only on a message in the
 * review chat: a button on a copy anywhere else (a forward, another group) is
 * refused, because Telegram sends the chat the button sits in. In a private
 * chat it must be its owner pressing; in a group (a negative id), any person in
 * that group may press, as Nut chose (ADR 0021). Bots never count.
 */
export function planCallback(update: TgUpdate, reviewChatId: number | null): CallbackPlan {
  const q = update.callback_query
  if (!q) return { kind: 'ignore', why: 'not a button press' }
  const data = q.data ?? ''
  const plain = PLAIN_BUTTON.exec(data)
  const timed = plain ? null : TIMED_BUTTON.exec(data)
  const code = (plain?.[1] ?? timed?.[1] ?? '').toLowerCase()
  const jobId = (plain?.[2] ?? timed?.[3] ?? '').toLowerCase()
  const when = timed?.[2] ?? null
  if (!code || !UUID_RE.test(jobId)) return { kind: 'ignore', why: 'not a review button' }
  if (code === 'd' && when?.length !== 8) return { kind: 'ignore', why: 'not a day' }
  if ((code === 's' || code === 'k') && when?.length !== 12) return { kind: 'ignore', why: 'not a time' }
  if (when !== null && bangkokToDate(when) === null) return { kind: 'ignore', why: 'not a real date' }

  const inReviewChat = reviewChatId !== null && q.message?.chat.id === reviewChatId
  const privateChat = reviewChatId !== null && reviewChatId > 0
  if (!inReviewChat || !q.message || q.from.is_bot || (privateChat && q.from.id !== reviewChatId)) {
    return { kind: 'refuse', queryId: q.id }
  }
  const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ').trim() || q.from.username || ''
  return {
    kind: 'review',
    queryId: q.id,
    action: CODE_ACTION[code],
    jobId,
    when,
    chatId: q.message.chat.id,
    messageId: q.message.message_id,
    pressedBy: name.slice(0, 100) || null,
  }
}

// --- Scheduling (ADR 0022) ---------------------------------------------------
//
// Telegram has no date picker for a bot, so the time is chosen with buttons:
// a day in the next week, then one of a few times in Bangkok. Meta's own
// limits (10 minutes to 30 days ahead) sit outside these. Bangkok has no
// daylight saving, so a Bangkok wall time is always UTC+7.

const BANGKOK_OFFSET_MS = 7 * 3600 * 1000
/** How far ahead a post can be scheduled. */
export const SCHEDULE_DAYS = 7
/** The times on offer, Bangkok hours. */
export const SCHEDULE_HOURS = [8, 10, 12, 15, 18, 20]
/** A slot closer than this to now is not offered: Meta takes a scheduled post only 10 minutes ahead or more. */
export const SCHEDULE_LEAD_MS = 15 * 60 * 1000

const TH_WEEKDAY = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.']
const TH_MONTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']

const pad = (n: number) => String(n).padStart(2, '0')

/** The Bangkok calendar day of an instant, as yyyymmdd. */
export function bangkokDay(at: Date): string {
  const b = new Date(at.getTime() + BANGKOK_OFFSET_MS)
  return `${b.getUTCFullYear()}${pad(b.getUTCMonth() + 1)}${pad(b.getUTCDate())}`
}

/** yyyymmdd or yyyymmddhhmm in Bangkok to the instant, or null when it is not a real date. */
export function bangkokToDate(when: string): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2}))?$/.exec(when)
  if (!m) return null
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4] ?? '00', m[5] ?? '00'].map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null
  const utc = Date.UTC(y, mo - 1, d, h, mi) - BANGKOK_OFFSET_MS
  const back = new Date(utc + BANGKOK_OFFSET_MS)
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null
  return new Date(utc)
}

/** "ศ. 25 ธ.ค." or with the time, "ศ. 25 ธ.ค. 18:00", in Bangkok. */
export function bangkokLabel(at: Date, withTime = true): string {
  const b = new Date(at.getTime() + BANGKOK_OFFSET_MS)
  const day = `${TH_WEEKDAY[b.getUTCDay()]} ${b.getUTCDate()} ${TH_MONTH[b.getUTCMonth()]}`
  return withTime ? `${day} ${pad(b.getUTCHours())}:${pad(b.getUTCMinutes())}` : day
}

/** The slots of one Bangkok day still far enough ahead, as yyyymmddhhmm. */
export function slotsFor(day: string, now: Date): string[] {
  return SCHEDULE_HOURS.map(h => `${day}${pad(h)}00`).filter(w => {
    const at = bangkokToDate(w)
    return at !== null && at.getTime() - now.getTime() >= SCHEDULE_LEAD_MS
  })
}

/** The days on offer: today (if it has a slot left) and the next week, as yyyymmdd. */
export function daysFor(now: Date): string[] {
  const out: string[] = []
  for (let i = 0; i < SCHEDULE_DAYS; i++) {
    const day = bangkokDay(new Date(now.getTime() + i * 86400000))
    if (slotsFor(day, now).length) out.push(day)
  }
  return out
}

/** Whether a chosen time may be scheduled: a slot on offer at the moment it is pressed. */
export function isSchedulable(when: string, now: Date): boolean {
  const day = when.slice(0, 8)
  return daysFor(now).includes(day) && slotsFor(day, now).includes(when)
}

function rows<T>(items: T[], perRow: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += perRow) out.push(items.slice(i, i + perRow))
  return out
}

export function dayButtons(jobId: string, now: Date): { inline_keyboard: InlineButton[][] } {
  const today = bangkokDay(now)
  const tomorrow = bangkokDay(new Date(now.getTime() + 86400000))
  const days = daysFor(now).map(d => ({
    text: d === today ? 'วันนี้' : d === tomorrow ? 'พรุ่งนี้' : bangkokLabel(bangkokToDate(d)!, false),
    callback_data: scheduleButtonData('day', d, jobId),
  }))
  return { inline_keyboard: [...rows(days, 3), [{ text: '« ย้อนกลับ', callback_data: reviewButtonData('ask', jobId) }]] }
}

export function slotButtons(jobId: string, day: string, now: Date): { inline_keyboard: InlineButton[][] } {
  const slots = slotsFor(day, now).map(w => ({ text: `${w.slice(8, 10)}:${w.slice(10, 12)}`, callback_data: scheduleButtonData('slot', w, jobId) }))
  return { inline_keyboard: [...rows(slots, 3), [{ text: '« เลือกวันใหม่', callback_data: reviewButtonData('when', jobId) }]] }
}

export function scheduleConfirmButtons(jobId: string, when: string): { inline_keyboard: InlineButton[][] } {
  const at = bangkokToDate(when)!
  return {
    inline_keyboard: [
      [{ text: `ยืนยัน ตั้งเวลา ${bangkokLabel(at)}`, callback_data: scheduleButtonData('schedule', when, jobId) }],
      [{ text: '« เลือกเวลาใหม่', callback_data: reviewButtonData('when', jobId) }],
    ],
  }
}

export function scheduledReply(at: Date, pressedBy: string | null): string {
  return `⏰ ตั้งเวลาโพสต์ลงเพจ ${bangkokLabel(at)} แล้ว${pressedBy ? ` โดย ${pressedBy}` : ''}\nโพสต์อยู่ในโพสต์ที่ตั้งเวลาไว้ของ Meta Business Suite แล้ว พอขึ้นเพจ Sala จะลงคอมเมนต์ภาษาอังกฤษให้ภายใน 5 นาที`
}

export function unscheduleButtons(jobId: string): { inline_keyboard: InlineButton[][] } {
  return { inline_keyboard: [[{ text: 'ยกเลิกการตั้งเวลา', callback_data: reviewButtonData('unschedule', jobId) }]] }
}

export function scheduledPostedReply(postUrl: string | null, scheduledBy: string | null): string {
  const who = scheduledBy ? ` (ตั้งเวลาโดย ${scheduledBy})` : ''
  return `✅ โพสต์ลงเพจตามเวลาแล้ว${who}${postUrl ? ` ${postUrl}` : ''}`
}

export const REVIEW_PAST_REPLY = 'เวลานั้นผ่านไปแล้ว หรือใกล้เกินไป ยังไม่ได้ตั้งเวลา กดโพสต์ลงเพจแล้วเลือกเวลาใหม่ได้'
export const REVIEW_UNSCHEDULED_REPLY = 'ยกเลิกการตั้งเวลาแล้ว ลบออกจาก Meta แล้ว ร่างกลับไปรอโพสต์ กดปุ่มใต้ร่างเพื่อโพสต์หรือตั้งเวลาใหม่ได้'
export const REVIEW_NOT_SCHEDULED_REPLY = 'โพสต์นี้ไม่ได้รอตั้งเวลาอยู่แล้ว (ขึ้นเพจไปแล้ว หรือยกเลิกไปแล้ว)'
export const REVIEW_SCHEDULE_FAILED_REPLY =
  'ยืนยันเวลาแล้ว แต่ Meta ยังไม่รับโพสต์ตั้งเวลานี้ งานนี้ถูกเก็บไว้ว่าไม่สำเร็จ ให้ Claude ดูก่อนลองใหม่ จะได้ไม่ซ้ำ'
export const REVIEW_UNSCHEDULE_FAILED_REPLY =
  'ยังยกเลิกไม่ได้ เพราะ Meta ไม่ตอบ โพสต์ยังรอขึ้นตามเวลาเดิม ลองกดใหม่อีกครั้ง หรือลบในหน้าโพสต์ที่ตั้งเวลาไว้ของ Meta Business Suite'
export const SCHEDULED_REMOVED_REPLY =
  'โพสต์ที่ตั้งเวลาไว้ถูกลบใน Meta Business Suite ก่อนขึ้นเพจ Sala จึงไม่ได้โพสต์ ถ้ายังอยากลง ส่งร่างใหม่จาก Sala ได้'
export const SCHEDULE_PICK_DAY_TOAST = 'เลือกวันที่จะโพสต์'
export const SCHEDULE_PICK_TIME_TOAST = 'เลือกเวลา (เวลาไทย)'

/** Fit a text into one message, saying where the rest is when it is cut. */
function fit(text: string): string {
  if (text.length <= MAX_TEXT) return text
  const more = '\n…(ยาวเกิน ดูฉบับเต็มใน Sala)'
  return text.slice(0, MAX_TEXT - more.length) + more
}

export function reviewPostText(title: string | null, message: string): string {
  const head = `📝 ร่างโพสต์เพจ${title ? `: ${title}` : ''}\nรอคุณตรวจ ยังไม่ได้โพสต์\n\n`
  return fit(head + message)
}

export function reviewCommentText(comment: string | null): string {
  return fit(comment?.trim() ? `💬 คอมเมนต์ภาษาอังกฤษ (ลงเป็นคอมเมนต์แรก)\n\n${comment.trim()}` : '💬 ร่างนี้ไม่มีคอมเมนต์ภาษาอังกฤษ')
}

/** The photos to show: the job's, in its order, that the Property still lists. The same rule fb-post uses. */
export function reviewPhotos(jobPaths: string[], propertyImages: string[]): string[] {
  const listed = new Set(propertyImages)
  return jobPaths.filter(p => listed.has(p)).slice(0, MAX_REVIEW_PHOTOS)
}

export interface InlineButton {
  text: string
  callback_data?: string
  url?: string
}

/** The buttons under the comment, at each step of a press. */
export function reviewButtons(
  step: 'start' | 'asking' | 'editing',
  jobId: string,
  roomUrl: string | null,
): { inline_keyboard: InlineButton[][] } {
  const inSala = roomUrl ? [[{ text: 'แก้ใน Sala', url: roomUrl }]] : []
  if (step === 'editing') {
    return {
      inline_keyboard: [
        [
          { text: 'แก้โพสต์ไทย', callback_data: reviewButtonData('editPost', jobId) },
          { text: 'แก้คอมเมนต์อังกฤษ', callback_data: reviewButtonData('editComment', jobId) },
        ],
        [{ text: '« ย้อนกลับ', callback_data: reviewButtonData('cancel', jobId) }],
      ],
    }
  }
  if (step === 'asking') {
    return {
      inline_keyboard: [
        [
          { text: 'ยืนยัน โพสต์เลย', callback_data: reviewButtonData('confirm', jobId) },
          { text: 'ตั้งเวลา', callback_data: reviewButtonData('when', jobId) },
        ],
        [{ text: 'ยกเลิก', callback_data: reviewButtonData('cancel', jobId) }],
      ],
    }
  }
  return {
    inline_keyboard: [
      [
        { text: 'โพสต์ลงเพจ', callback_data: reviewButtonData('ask', jobId) },
        { text: '✏️ แก้ไข', callback_data: reviewButtonData('edit', jobId) },
      ],
      ...inSala,
    ],
  }
}

export const REVIEW_ASK_TOAST = 'โพสต์เลย หรือตั้งเวลาโพสต์'
export const REVIEW_REFUSED_TOAST = 'ปุ่มนี้ใช้ได้เฉพาะในแชทที่บอทส่งร่างไป'
export const REVIEW_GONE_REPLY = 'ร่างนี้โพสต์ไปแล้ว หรือถูกลบไปแล้ว ไม่ได้โพสต์ซ้ำ'
export const REVIEW_CHANGED_REPLY =
  'ร่างนี้ถูกแก้ใน Sala หลังส่งมาให้ดู เลยยังไม่โพสต์ ให้โพสต์จาก Sala หรือกดส่งร่างมาที่ Telegram ใหม่'
export const REVIEW_FAILED_REPLY =
  'ยืนยันแล้ว แต่ Facebook ยังไม่รับโพสต์ งานนี้ถูกเก็บไว้ว่าไม่สำเร็จ ให้ Claude ดูก่อนลองใหม่ จะได้ไม่โพสต์ซ้ำ'

export function reviewPostedReply(postUrl: string | null, pressedBy: string | null = null): string {
  const who = pressedBy ? ` โดย ${pressedBy}` : ''
  return postUrl ? `✅ โพสต์ลงเพจแล้ว${who} ${postUrl}` : `✅ โพสต์ลงเพจแล้ว${who}`
}

/** Where to edit the draft in Sala, when the app's address is known. */
export function roomPageUrl(appUrl: string | null, slug: string | null, roomId: string | null): string | null {
  if (!appUrl || !slug || !roomId) return null
  try {
    const base = new URL(appUrl)
    if (base.protocol !== 'https:') return null
    return new URL(`/o/${encodeURIComponent(slug)}/incoming/${roomId}`, base).toString()
  } catch {
    return null
  }
}

// --- Editing a draft from Telegram (ADR 0023) ---------------------------------
//
// "แก้ไข" asks which part. The bot then sends the current text in a box that
// copies with a tap, and asks for a reply to that message with the whole new
// text. The reply replaces that part of the draft, the draft is sent again,
// and the old copy loses its buttons. Only a reply to the draft's newest
// prompt counts (0030), once.

export type EditField = 'message' | 'comment'

/** Escape for Telegram's HTML parse mode, which knows only these three. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * The prompt: what to do, then the current text in a <pre> box, which Telegram
 * copies with a tap. A text too long for one message is cut in the box, and the
 * prompt says to copy it from the draft above instead.
 */
export function editPromptText(field: EditField, current: string | null, pressedBy: string | null): string {
  const what = field === 'message' ? 'โพสต์ไทย' : 'คอมเมนต์ภาษาอังกฤษ'
  const who = pressedBy ? ` (${escapeHtml(pressedBy)})` : ''
  const head =
    `✏️ แก้${what}${who}\n` +
    `แตะกรอบด้านล่างเพื่อคัดลอก แก้ให้เรียบร้อย แล้วกด "ตอบกลับ" (Reply) ข้อความนี้ด้วย${what}ฉบับใหม่ทั้งข้อความ\n` +
    `บอทจะส่งร่างฉบับใหม่ให้ดูก่อน ยังไม่โพสต์จนกว่าจะกดโพสต์ลงเพจ\n\n`
  const body = (current ?? '').trim()
  if (!body) return head + '(ตอนนี้ยังไม่มีข้อความ)'
  const room = MAX_TEXT - head.length - '<pre></pre>'.length
  let escaped = escapeHtml(body)
  if (escaped.length > room) {
    const cut = '\n…(ยาวเกิน คัดลอกจากร่างด้านบนแทน)'
    // Cut the text, never an entity, so Telegram can still read the HTML.
    let keep = room - cut.length
    while (keep > 0 && escapeHtml(body.slice(0, keep)).length > room - cut.length) keep -= 50
    escaped = escapeHtml(body.slice(0, Math.max(0, keep))) + cut
  }
  return `${head}<pre>${escaped}</pre>`
}

export interface EditReplyPlan {
  chatId: number
  messageId: number
  /** The bot's prompt this message answers. */
  promptId: number
  text: string
  senderName: string | null
}

/**
 * A message that may be the new text for a draft: a reply, in the review chat,
 * by a person, to a message the bot sent, with text in it. Whether that bot
 * message really is an edit prompt is for the database to say; when it is not,
 * the message is handled as any other.
 */
export function planEditReply(update: TgUpdate, reviewChatId: number | null): EditReplyPlan | null {
  const m = update.message
  if (!m || reviewChatId === null || m.chat.id !== reviewChatId) return null
  if (!m.from || m.from.is_bot) return null
  if (reviewChatId > 0 && m.from.id !== reviewChatId) return null
  const to = m.reply_to_message
  if (!to || !to.from?.is_bot) return null
  const text = (m.text ?? m.caption ?? '').trim()
  if (!text) return null
  return { chatId: m.chat.id, messageId: m.message_id, promptId: to.message_id, text, senderName: senderName(m.from) }
}

export function editedReply(field: EditField, by: string | null): string {
  const what = field === 'message' ? 'โพสต์ไทย' : 'คอมเมนต์ภาษาอังกฤษ'
  return `✏️ แก้${what}แล้ว${by ? ` โดย ${by}` : ''} ส่งร่างฉบับใหม่ไว้ด้านล่าง ปุ่มใต้ฉบับเก่าใช้ไม่ได้แล้ว`
}

export const REVIEW_EDIT_TOAST = 'เลือกส่วนที่จะแก้'
export const REVIEW_EDIT_PROMPT_TOAST = 'ตอบกลับข้อความของบอทด้วยข้อความใหม่'
export const REVIEW_OLD_COPY_TOAST = 'ร่างนี้มีฉบับใหม่กว่าแล้ว ใช้ปุ่มใต้ฉบับล่าสุด'
export const EDIT_EMPTY_REPLY =
  'ยังไม่ได้แก้ เพราะข้อความว่าง หรือยาวเกินที่ Facebook รับ ตอบกลับข้อความของบอทด้านบนอีกครั้งได้'
export const EDIT_STALE_REPLY = 'คำขอแก้นี้เก่าเกิน 1 วันแล้ว ยังไม่ได้แก้ กด ✏️ แก้ไข ใต้ร่างอีกครั้ง'
export const EDIT_GONE_REPLY = 'ร่างนี้โพสต์ ตั้งเวลา หรือถูกลบไปแล้ว เลยแก้จากที่นี่ไม่ได้'
export const EDIT_RESEND_FAILED_REPLY =
  'แก้ร่างใน Sala แล้ว แต่ส่งฉบับใหม่เข้ามาไม่สำเร็จ กดส่งร่างมาที่ Telegram จาก Sala อีกครั้งได้'
