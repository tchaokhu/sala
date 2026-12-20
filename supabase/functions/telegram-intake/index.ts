// Takes rooms the team sends into the Telegram group and files them as
// Incoming Rooms for a Member to decide (ADR 0020). It never creates a
// Property and never posts anything.
//
//   POST from Telegram (webhook)           ?org=<uuid>, header X-Telegram-Bot-Api-Secret-Token
//   POST {"action":"connect","org_id"}     an Org admin's session; points the bot at this function
//   POST {"action":"notify","room_id"}     a Member's session; replies in the group with the post link
//   POST {"action":"review","job_id"}      sends a draft Page post to the review chat, once (ADR 0021).
//                                          No session needed: it can only send an existing draft, once,
//                                          to the one chat the secret names. With a Member's session and
//                                          "resend": true it sends the draft again.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   TELEGRAM_BOT_TOKEN  from BotFather. Never in the repo, never in a log, never in chat.
//   TELEGRAM_GROUP_ID   the team group's chat id. Until it is set the bot only answers /start
//                       with the chat id, so Nut can read it and set it.
//   TELEGRAM_REVIEW_CHAT_ID  where draft Page posts go to be read: Nut's private chat with the
//                       bot, or the team group. Until it is set no draft is sent. In a group,
//                       anyone in it can post a draft with the buttons (ADR 0021).
//   SALA_APP_URL        optional, e.g. https://sala-weld.vercel.app: adds an "edit in Sala" button.
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
//
// Deployed with verify_jwt off: Telegram holds no Supabase session. A webhook
// call is accepted only with the secret derived from the bot token and the Org
// in its URL (plan.ts webhookSecret), and the two actions check the caller's
// own session and Membership before doing anything.

import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.95.0'
import {
  LINK_ONLY_REPLY,
  REVIEW_ASK_TOAST,
  REVIEW_CHANGED_REPLY,
  REVIEW_FAILED_REPLY,
  REVIEW_GONE_REPLY,
  REVIEW_REFUSED_TOAST,
  type CallbackPlan,
  UUID_RE,
  type PhotoToFetch,
  type StatusRow,
  type TgUpdate,
  photoPath,
  planCallback,
  planUpdate,
  postedReply,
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
} from './plan.ts'

const BUCKET = 'sala-images'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function botToken(): string {
  const token = Deno.env.get('TELEGRAM_BOT_TOKEN')
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN secret is not set')
  return token
}

async function telegram(method: string, params: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${botToken()}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
  const data = await res.json().catch(() => ({}))
  // Telegram's description names the problem and never echoes the token.
  if (!data.ok) throw new Error(`telegram ${method}: ${data.description ?? res.status}`)
  return data.result
}

function admin(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  })
}

function chatIdSecret(name: string): number | null {
  const raw = Deno.env.get(name)?.trim()
  return raw && /^-?\d+$/.test(raw) ? Number(raw) : null
}
const groupId = () => chatIdSecret('TELEGRAM_GROUP_ID')
const reviewChatId = () => chatIdSecret('TELEGRAM_REVIEW_CHAT_ID')

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  const url = new URL(req.url)
  const tgSecret = req.headers.get('X-Telegram-Bot-Api-Secret-Token')
  if (tgSecret !== null) return webhook(url, tgSecret, req)

  let input: { action?: unknown; org_id?: unknown; room_id?: unknown; job_id?: unknown; resend?: unknown } = {}
  try {
    input = await req.json()
  } catch {
    // Falls through to "unknown action".
  }
  const user = await caller(req)
  try {
    // The one action without a session: a routine sends the draft it just wrote.
    if (input.action === 'review') return await review(user, String(input.job_id ?? ''), input.resend === true)
    if (!user) return json({ error: 'sign in first' }, 401)
    if (input.action === 'connect') return await connect(user, String(input.org_id ?? ''))
    if (input.action === 'notify') return await notify(user, String(input.room_id ?? ''))
  } catch (e) {
    return json({ ok: false, error: (e as Error).message }, 400)
  }
  return json({ error: 'unknown action' }, 400)
})

/** The signed-in user behind an action call, checked with Supabase Auth. */
async function caller(req: Request): Promise<string | null> {
  const jwt = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  if (!jwt) return null
  const { data } = await admin().auth.getUser(jwt)
  return data.user?.id ?? null
}

async function roleIn(userId: string, orgId: string): Promise<string | null> {
  const { data } = await admin()
    .from('memberships')
    .select('role, orgs!inner(deleted_at)')
    .eq('org_id', orgId)
    .eq('user_id', userId)
    .is('orgs.deleted_at', null)
    .maybeSingle()
  return (data as { role: string } | null)?.role ?? null
}

/** Point the bot at this function for one Org. An Org admin only. */
async function connect(userId: string, orgId: string) {
  if (!UUID_RE.test(orgId)) return json({ ok: false, error: 'bad org_id' }, 400)
  if ((await roleIn(userId, orgId)) !== 'admin') return json({ ok: false, error: 'only an Org admin can connect the bot' }, 403)

  const token = botToken()
  const me = await telegram('getMe', {})
  const hook = new URL(`${Deno.env.get('SUPABASE_URL')}/functions/v1/telegram-intake`)
  hook.searchParams.set('org', orgId)
  await telegram('setWebhook', {
    url: hook.toString(),
    secret_token: await webhookSecret(token, orgId),
    // Button presses come as callback queries: the draft review's buttons (ADR 0021).
    allowed_updates: ['message', 'callback_query'],
    // One update at a time, so an album's photos fold into one room in order.
    max_connections: 1,
  })
  return json({ ok: true, bot_username: me.username, group_set: groupId() !== null, review_set: reviewChatId() !== null })
}

/** Reply under the sender's first message with the post link, once. */
async function notify(userId: string, roomId: string) {
  if (!UUID_RE.test(roomId)) return json({ ok: false, error: 'bad room_id' }, 400)
  const sb = admin()
  const { data: room } = await sb
    .from('incoming_rooms')
    .select('id, org_id, status, post_url, tg_chat_id, tg_first_message_id')
    .eq('id', roomId)
    .maybeSingle()
  if (!room || !(await roleIn(userId, room.org_id))) return json({ ok: false, error: 'no such room' }, 404)
  if (room.status !== 'posted' || !room.post_url) return json({ ok: false, error: 'the room is not posted yet' }, 409)
  const already = !(await replyPosted(sb, room))
  return json(already ? { ok: true, already: true } : { ok: true })
}

interface PostedRoom {
  id: string
  post_url: string | null
  tg_chat_id: number
  tg_first_message_id: number
}

/** Reply under the room's first message with the post link. False when it had been done already. */
async function replyPosted(sb: SupabaseClient, room: PostedRoom): Promise<boolean> {
  const roomId = room.id
  if (!room.post_url) return false
  // Claim first, so two presses reply once.
  const { data: claimed } = await sb
    .from('incoming_rooms')
    .update({ notified_at: new Date().toISOString() })
    .eq('id', roomId)
    .is('notified_at', null)
    .select('id')
  if (!claimed?.length) return false

  try {
    await telegram('sendMessage', {
      chat_id: room.tg_chat_id,
      text: postedReply(room.post_url),
      reply_parameters: { message_id: room.tg_first_message_id, allow_sending_without_reply: true },
    })
  } catch (e) {
    await sb.from('incoming_rooms').update({ notified_at: null }).eq('id', roomId)
    throw e
  }
  return true
}

async function webhook(url: URL, given: string, req: Request) {
  const orgId = url.searchParams.get('org') ?? ''
  let token: string
  try {
    token = botToken()
  } catch {
    return json({ error: 'not configured' }, 500)
  }
  if (!UUID_RE.test(orgId) || !sameSecret(given, await webhookSecret(token, orgId))) {
    return json({ error: 'forbidden' }, 403)
  }

  let update: TgUpdate
  try {
    update = await req.json()
  } catch {
    return json({ ok: true })
  }

  if (update.callback_query) {
    try {
      await pressed(orgId, planCallback(update, reviewChatId()))
    } catch (e) {
      console.error('telegram-intake', update.update_id, (e as Error).message)
    }
    return json({ ok: true })
  }

  const plan = planUpdate(update, groupId())
  try {
    if (plan.kind === 'command' && plan.command === 'start') {
      await telegram('sendMessage', { chat_id: plan.chatId, text: startReply(plan.chatId, plan.privateChat) })
    } else if (plan.kind === 'command') {
      await status(orgId, plan.chatId, plan.senderId, plan.messageId)
    } else if (plan.kind === 'room') {
      await takeRoom(orgId, plan)
    }
  } catch (e) {
    // Answer 200 anyway: a non-200 makes Telegram resend the same update
    // forever, and the room function is safe to call twice for one message.
    console.error('telegram-intake', update.update_id, (e as Error).message)
  }
  return json({ ok: true })
}

async function status(orgId: string, chatId: number, senderId: number | null, messageId: number) {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
  const { data } = await admin()
    .from('incoming_rooms')
    .select('status, text, post_url, closed_reason, created_at')
    .eq('org_id', orgId)
    .eq('tg_chat_id', chatId)
    .eq('tg_sender_id', senderId ?? 0)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(10)
  await telegram('sendMessage', {
    chat_id: chatId,
    text: statusReply((data ?? []) as StatusRow[]),
    reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
  })
}

async function takeRoom(orgId: string, plan: Extract<ReturnType<typeof planUpdate>, { kind: 'room' }>) {
  const sb = admin()
  const { data, error } = await sb.rpc('incoming_room_take_message', {
    p_org: orgId,
    p_chat: plan.chatId,
    p_sender: plan.senderId,
    p_sender_name: plan.senderName,
    p_message_id: plan.messageId,
    p_media_group: plan.mediaGroup,
    p_text: plan.text,
    p_links: plan.links,
    p_link_only: plan.linkOnly,
  })
  if (error) throw new Error(`take_message: ${error.message}`)
  const row = (data as { room_id: string; created: boolean; repeated: boolean }[])[0]
  if (!row || row.repeated) return

  if (plan.photo) await storePhoto(sb, orgId, row.room_id, plan.messageId, plan.photo)

  if (row.created) {
    if (plan.linkOnly) {
      await telegram('sendMessage', {
        chat_id: plan.chatId,
        text: LINK_ONLY_REPLY,
        reply_parameters: { message_id: plan.messageId, allow_sending_without_reply: true },
      })
    } else {
      // A thumbs-up says "got it" without adding a message to the group.
      await telegram('setMessageReaction', {
        chat_id: plan.chatId,
        message_id: plan.messageId,
        reaction: [{ type: 'emoji', emoji: '👍' }],
      }).catch(() => {})
    }
  }
}

async function storePhoto(sb: SupabaseClient, orgId: string, roomId: string, messageId: number, photo: PhotoToFetch) {
  const file = await telegram('getFile', { file_id: photo.fileId })
  if (!file.file_path) return
  const res = await fetch(`https://api.telegram.org/file/bot${botToken()}/${file.file_path}`)
  if (!res.ok) throw new Error(`download: ${res.status}`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.byteLength > 5 * 1024 * 1024) return

  const path = photoPath(orgId, roomId, messageId, photo.ext)
  const { error } = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: photo.contentType, upsert: true })
  if (error) throw new Error(`upload: ${error.message}`)

  const { data: kept, error: addError } = await sb.rpc('incoming_room_add_photo', { p_room: roomId, p_path: path })
  if (addError || kept === false) {
    // A room already holding 20 photos, or a resend of one it has: the file
    // just written is either a duplicate path or not wanted. Only remove it
    // when the room does not list it.
    const { data: room } = await sb.from('incoming_rooms').select('image_paths').eq('id', roomId).maybeSingle()
    if (!room?.image_paths?.includes(path)) await sb.storage.from(BUCKET).remove([path])
    if (addError) throw new Error(`add_photo: ${addError.message}`)
  }
}

// --- Draft review (ADR 0021) -------------------------------------------------

interface ReviewJob {
  id: string
  org_id: string
  property_id: string
  message: string
  comment: string | null
  image_paths: string[] | null
}

/**
 * Send one draft to the review chat: the photos, the Thai post, then the
 * English comment with the buttons. Without a session it sends a draft once;
 * with a Member's session and resend it sends it again.
 */
async function review(userId: string | null, jobId: string, resend: boolean) {
  if (!UUID_RE.test(jobId)) return json({ ok: false, error: 'bad job_id' }, 400)
  const chatId = reviewChatId()
  if (chatId === null) return json({ ok: false, error: 'TELEGRAM_REVIEW_CHAT_ID is not set' }, 409)
  const sb = admin()

  if (resend) {
    if (!userId) return json({ error: 'sign in first' }, 401)
    const { data: job } = await sb.from('fb_post_jobs').select('org_id').eq('id', jobId).maybeSingle()
    if (!job || !(await roleIn(userId, job.org_id))) return json({ ok: false, error: 'no such draft' }, 404)
  }

  const { data, error } = await sb.rpc('fb_post_job_claim_review', { p_job: jobId, p_resend: resend })
  if (error) throw new Error(`claim_review: ${error.message}`)
  const job = (data as ReviewJob[] | null)?.[0]
  if (!job) return json({ ok: true, already: true })

  try {
    await sendReview(sb, chatId, job)
  } catch (e) {
    // Nothing reached Nut, or only part of it: let the next call send it whole.
    await sb.rpc('fb_post_job_release_review', { p_job: jobId })
    throw e
  }
  return json({ ok: true })
}

async function sendReview(sb: SupabaseClient, chatId: number, job: ReviewJob) {
  const [{ data: property }, { data: room }, { data: org }] = await Promise.all([
    sb.from('properties').select('title, images').eq('id', job.property_id).eq('org_id', job.org_id).maybeSingle(),
    sb
      .from('incoming_rooms')
      .select('id')
      .eq('org_id', job.org_id)
      .eq('property_id', job.property_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    sb.from('orgs').select('slug').eq('id', job.org_id).maybeSingle(),
  ])

  const paths = reviewPhotos(job.image_paths ?? [], (property?.images as string[] | null) ?? [])
  if (paths.length) {
    const { data: signed } = await sb.storage.from(BUCKET).createSignedUrls(paths, 900)
    const media = (signed ?? [])
      .filter(s => s.signedUrl)
      .map(s => ({ type: 'photo', media: s.signedUrl }))
    // An album needs two; one photo goes on its own.
    if (media.length >= 2) await telegram('sendMediaGroup', { chat_id: chatId, media })
    else if (media.length === 1) await telegram('sendPhoto', { chat_id: chatId, photo: media[0].media })
  }

  await telegram('sendMessage', { chat_id: chatId, text: reviewPostText(property?.title ?? null, job.message) })
  const url = roomPageUrl(Deno.env.get('SALA_APP_URL') ?? null, org?.slug ?? null, room?.id ?? null)
  await telegram('sendMessage', {
    chat_id: chatId,
    text: reviewCommentText(job.comment),
    reply_markup: reviewButtons('start', job.id, url),
  })
}

/** A press of one of the review buttons. */
async function pressed(orgId: string, plan: CallbackPlan) {
  if (plan.kind === 'ignore') return
  if (plan.kind === 'refuse') {
    await telegram('answerCallbackQuery', { callback_query_id: plan.queryId, text: REVIEW_REFUSED_TOAST })
    return
  }
  const { queryId, action, jobId, chatId, messageId, pressedBy } = plan

  if (action === 'ask' || action === 'cancel') {
    const url = action === 'cancel' ? await editUrl(orgId, jobId) : null
    await telegram('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: reviewButtons(action === 'ask' ? 'asking' : 'start', jobId, url),
    }).catch(() => {})
    await telegram('answerCallbackQuery', {
      callback_query_id: queryId,
      text: action === 'ask' ? REVIEW_ASK_TOAST : undefined,
    })
    return
  }

  // confirm: the approval. The buttons go first, so a second press finds nothing.
  await telegram('answerCallbackQuery', { callback_query_id: queryId, text: 'กำลังโพสต์…' })
  await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {})
  const say = (text: string) =>
    telegram('sendMessage', { chat_id: chatId, text, reply_parameters: { message_id: messageId, allow_sending_without_reply: true } })

  const sb = admin()
  const { data, error } = await sb.rpc('fb_post_job_confirm_reviewed', { p_job: jobId, p_org: orgId })
  if (error) throw new Error(`confirm_reviewed: ${error.message}`)
  const outcome = (data as { outcome: string; property_id: string | null }[] | null)?.[0]
  if (!outcome || outcome.outcome === 'gone') return void (await say(REVIEW_GONE_REPLY))
  if (outcome.outcome === 'changed') return void (await say(REVIEW_CHANGED_REPLY))

  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/fb-post`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job_id: jobId }),
  })
  const posted = await res.json().catch(() => ({}))
  if (!res.ok || !posted.ok) {
    console.error('telegram-intake review: fb-post', res.status, posted.error ?? '')
    return void (await say(REVIEW_FAILED_REPLY))
  }
  await say(reviewPostedReply(posted.post_url ?? null, pressedBy))

  // The trigger in 0027 marked the room posted; tell the team, as Confirm in Sala does.
  const { data: room } = await sb
    .from('incoming_rooms')
    .select('id, post_url, tg_chat_id, tg_first_message_id')
    .eq('org_id', orgId)
    .eq('property_id', outcome.property_id)
    .eq('status', 'posted')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (room) await replyPosted(sb, room as PostedRoom).catch(e => console.error('telegram-intake notify', (e as Error).message))
}

/** The "edit in Sala" link for a draft, rebuilt when its buttons come back. */
async function editUrl(orgId: string, jobId: string): Promise<string | null> {
  const appUrl = Deno.env.get('SALA_APP_URL') ?? null
  if (!appUrl) return null
  const sb = admin()
  const { data: job } = await sb.from('fb_post_jobs').select('property_id').eq('id', jobId).eq('org_id', orgId).maybeSingle()
  if (!job) return null
  const [{ data: room }, { data: org }] = await Promise.all([
    sb
      .from('incoming_rooms')
      .select('id')
      .eq('org_id', orgId)
      .eq('property_id', job.property_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    sb.from('orgs').select('slug').eq('id', orgId).maybeSingle(),
  ])
  return roomPageUrl(appUrl, org?.slug ?? null, room?.id ?? null)
}
