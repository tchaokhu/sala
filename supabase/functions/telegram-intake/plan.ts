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
  'ได้ลิงก์แล้วครับ ห้องนี้ต้องรอเปิดอ่านใน Chrome ถ้าส่งรายละเอียดกับรูปมาด้วย จะขึ้นบอร์ดได้เร็วกว่า'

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
// more before anything is published. In a private chat only its owner can
// press; in a group, anyone in that group can, and the reply names who posted.

/** Telegram's limit for one message's text. */
const MAX_TEXT = 4096
/** Telegram's limit for one album, and the Page's for one post. */
export const MAX_REVIEW_PHOTOS = 10

export type ReviewAction = 'ask' | 'confirm' | 'cancel'
const ACTION_CODE: Record<ReviewAction, string> = { ask: 'p', confirm: 'c', cancel: 'x' }

/** A button's data: one letter and the job id, well inside Telegram's 64 bytes. */
export function reviewButtonData(action: ReviewAction, jobId: string): string {
  return `${ACTION_CODE[action]}:${jobId}`
}

export type CallbackPlan =
  | { kind: 'ignore'; why: string }
  | { kind: 'refuse'; queryId: string }
  | {
      kind: 'review'
      queryId: string
      action: ReviewAction
      jobId: string
      chatId: number
      messageId: number
      /** Who pressed, as Telegram names them, for the reply after posting. */
      pressedBy: string | null
    }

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
  const match = /^([pcx]):([0-9a-f-]{36})$/i.exec(q.data ?? '')
  if (!match || !UUID_RE.test(match[2])) return { kind: 'ignore', why: 'not a review button' }
  const inReviewChat = reviewChatId !== null && q.message?.chat.id === reviewChatId
  const privateChat = reviewChatId !== null && reviewChatId > 0
  if (!inReviewChat || !q.message || q.from.is_bot || (privateChat && q.from.id !== reviewChatId)) {
    return { kind: 'refuse', queryId: q.id }
  }
  const action = ({ p: 'ask', c: 'confirm', x: 'cancel' } as const)[match[1].toLowerCase() as 'p' | 'c' | 'x']
  const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ').trim() || q.from.username || ''
  return {
    kind: 'review',
    queryId: q.id,
    action,
    jobId: match[2].toLowerCase(),
    chatId: q.message.chat.id,
    messageId: q.message.message_id,
    pressedBy: name.slice(0, 100) || null,
  }
}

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
  step: 'start' | 'asking',
  jobId: string,
  roomUrl: string | null,
): { inline_keyboard: InlineButton[][] } {
  const edit = roomUrl ? [{ text: 'แก้ใน Sala', url: roomUrl }] : []
  if (step === 'asking') {
    return {
      inline_keyboard: [
        [
          { text: 'ยืนยัน โพสต์เลย', callback_data: reviewButtonData('confirm', jobId) },
          { text: 'ยกเลิก', callback_data: reviewButtonData('cancel', jobId) },
        ],
      ],
    }
  }
  return { inline_keyboard: [[{ text: 'โพสต์ลงเพจ', callback_data: reviewButtonData('ask', jobId) }, ...edit]] }
}

export const REVIEW_ASK_TOAST = 'กดยืนยันอีกครั้งเพื่อโพสต์ลงเพจ'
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
