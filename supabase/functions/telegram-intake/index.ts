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
//   POST {"action":"run_due"}              looks at the posts waiting in Meta's schedule (ADR 0022):
//                                          adds the comment to those now live and tells the group. No
//                                          session: pg_cron calls it every five minutes, and it can
//                                          only finish what Meta has already published.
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
  EDIT_EMPTY_REPLY,
  EDIT_GONE_REPLY,
  EDIT_RESEND_FAILED_REPLY,
  EDIT_STALE_REPLY,
  type EditField,
  type EditReplyPlan,
  FB_MAX_HOPS,
  LINK_ONLY_REPLY,
  PUBLIC_LINK_REPLY,
  REVIEW_EDIT_PROMPT_TOAST,
  REVIEW_EDIT_TOAST,
  REVIEW_OLD_COPY_TOAST,
  REVIEW_ASK_TOAST,
  REVIEW_CHANGED_REPLY,
  REVIEW_FAILED_REPLY,
  REVIEW_GONE_REPLY,
  REVIEW_NOT_SCHEDULED_REPLY,
  REVIEW_PAST_REPLY,
  REVIEW_REFUSED_TOAST,
  REVIEW_SCHEDULE_FAILED_REPLY,
  REVIEW_UNSCHEDULED_REPLY,
  REVIEW_UNSCHEDULE_FAILED_REPLY,
  SCHEDULED_REMOVED_REPLY,
  SCHEDULE_PICK_DAY_TOAST,
  SCHEDULE_PICK_TIME_TOAST,
  type CallbackPlan,
  UUID_RE,
  bangkokToDate,
  dayButtons,
  daysFor,
  editPromptText,
  editedReply,
  fbPostIsPublic,
  isFacebookLink,
  isSchedulable,
  type PhotoToFetch,
  type StatusRow,
  type TgUpdate,
  photoPath,
  planCallback,
  planEditReply,
  planUpdate,
  postedReply,
  reviewButtons,
  reviewCommentText,
  reviewPhotos,
  reviewPostText,
  reviewPostedReply,
  roomPageUrl,
  sameSecret,
  scheduleConfirmButtons,
  scheduledPostedReply,
  scheduledReply,
  slotButtons,
  startReply,
  statusReply,
  unscheduleButtons,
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
    // The two actions without a session: a routine sends the draft it just wrote,
    // and pg_cron finishes what Meta has published.
    if (input.action === 'review') return await review(user, String(input.job_id ?? ''), input.resend === true)
    if (input.action === 'run_due') return await runDue()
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

  // A reply to the bot's "send the new text" prompt edits a draft (ADR 0023).
  // Any other message, including another reply to the bot, goes on as before.
  const edit = planEditReply(update, reviewChatId())
  if (edit) {
    try {
      if (await editFromReply(orgId, edit)) return json({ ok: true })
    } catch (e) {
      console.error('telegram-intake', update.update_id, (e as Error).message)
      return json({ ok: true })
    }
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

/**
 * Whether a Facebook link opens without signing in (ADR 0024). Asks Facebook
 * once, following share-link redirects only while they stay on Facebook, and
 * reads no more than the page's head. Any failure counts as "no": the room
 * then waits for Chrome, as before.
 */
async function readableWithoutSignIn(link: string): Promise<boolean> {
  let url = link
  for (let hop = 0; hop < FB_MAX_HOPS; hop++) {
    if (!isFacebookLink(url) || !url.startsWith('https://')) return false
    const res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: { 'Accept-Language': 'th,en;q=0.8' },
    })
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location')
      await res.body?.cancel()
      if (!next) return false
      url = new URL(next, url).toString()
      continue
    }
    if (!res.ok) {
      await res.body?.cancel()
      return false
    }
    return fbPostIsPublic((await res.text()).slice(0, 800_000))
  }
  return false
}

async function takeRoom(orgId: string, plan: Extract<ReturnType<typeof planUpdate>, { kind: 'room' }>) {
  const sb = admin()
  // A bare Facebook link waits for Chrome only when the post is closed to the
  // public. One anyone can open is read in the cloud, so it goes to Claude now.
  let linkOnly = plan.linkOnly
  let publicLink = false
  if (linkOnly && plan.links[0]) {
    publicLink = await readableWithoutSignIn(plan.links[0]).catch(e => {
      console.error('telegram-intake fb check', (e as Error).message)
      return false
    })
    if (publicLink) linkOnly = false
  }
  const { data, error } = await sb.rpc('incoming_room_take_message', {
    p_org: orgId,
    p_chat: plan.chatId,
    p_sender: plan.senderId,
    p_sender_name: plan.senderName,
    p_message_id: plan.messageId,
    p_media_group: plan.mediaGroup,
    p_text: plan.text,
    p_links: plan.links,
    p_link_only: linkOnly,
  })
  if (error) throw new Error(`take_message: ${error.message}`)
  const row = (data as { room_id: string; created: boolean; repeated: boolean }[])[0]
  if (!row || row.repeated) return

  if (plan.photo) await storePhoto(sb, orgId, row.room_id, plan.messageId, plan.photo)

  if (row.created) {
    if (plan.linkOnly) {
      await telegram('sendMessage', {
        chat_id: plan.chatId,
        text: publicLink ? PUBLIC_LINK_REPLY : LINK_ONLY_REPLY,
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

  const sent = await claimAndSend(sb, chatId, jobId, resend)
  if (!sent) return json({ ok: true, already: true })
  return json({ ok: true })
}

/** Claim a draft and send it; false when there was nothing to claim. */
async function claimAndSend(sb: SupabaseClient, chatId: number, jobId: string, resend: boolean): Promise<boolean> {
  const { data, error } = await sb.rpc('fb_post_job_claim_review', { p_job: jobId, p_resend: resend })
  if (error) throw new Error(`claim_review: ${error.message}`)
  const job = (data as ReviewJob[] | null)?.[0]
  if (!job) return false
  try {
    await sendReview(sb, chatId, job)
  } catch (e) {
    // Nothing reached the chat, or only part of it: let the next call send it whole.
    await sb.rpc('fb_post_job_release_review', { p_job: jobId })
    throw e
  }
  return true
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
  const sent = await telegram('sendMessage', {
    chat_id: chatId,
    text: reviewCommentText(job.comment),
    reply_markup: reviewButtons('start', job.id, url),
  })

  // This copy is now the one whose buttons count (ADR 0023). The one before it,
  // if any, loses its buttons, so nobody posts from a copy that no longer
  // shows what will go up.
  const { data: before } = await sb
    .from('fb_post_jobs')
    .select('tg_review_chat_id, tg_review_message_id')
    .eq('id', job.id)
    .maybeSingle()
  await sb
    .from('fb_post_jobs')
    .update({ tg_review_chat_id: chatId, tg_review_message_id: sent?.message_id ?? null })
    .eq('id', job.id)
  if (before?.tg_review_chat_id && before?.tg_review_message_id) {
    await telegram('editMessageReplyMarkup', {
      chat_id: before.tg_review_chat_id,
      message_id: before.tg_review_message_id,
      reply_markup: { inline_keyboard: [] },
    }).catch(() => {})
  }
}

/**
 * A reply to an edit prompt: change that part of the draft, then send the
 * draft again. False when the message it answers is not a prompt, so the
 * message is handled as any other.
 */
async function editFromReply(orgId: string, plan: EditReplyPlan): Promise<boolean> {
  const sb = admin()
  const { data, error } = await sb.rpc('fb_post_job_edit_from_review', {
    p_org: orgId,
    p_chat: plan.chatId,
    p_prompt: plan.promptId,
    p_text: plan.text,
  })
  if (error) throw new Error(`edit_from_review: ${error.message}`)
  const row = (data as { outcome: string; job_id: string | null; field: EditField | null }[] | null)?.[0]
  if (!row || !row.job_id) return false

  const answer = (text: string) =>
    telegram('sendMessage', {
      chat_id: plan.chatId,
      text,
      reply_parameters: { message_id: plan.messageId, allow_sending_without_reply: true },
    })
  if (row.outcome !== 'edited') {
    await answer(row.outcome === 'empty' ? EDIT_EMPTY_REPLY : row.outcome === 'stale' ? EDIT_STALE_REPLY : EDIT_GONE_REPLY)
    return true
  }

  await answer(editedReply(row.field ?? 'message', plan.senderName))
  try {
    await claimAndSend(sb, plan.chatId, row.job_id, true)
  } catch (e) {
    console.error('telegram-intake edit resend', (e as Error).message)
    await answer(EDIT_RESEND_FAILED_REPLY)
  }
  return true
}

/** Send the "reply with the new text" prompt for one part of a draft. */
async function askForEdit(
  sb: SupabaseClient,
  orgId: string,
  jobId: string,
  field: EditField,
  chatId: number,
  messageId: number,
  pressedBy: string | null,
): Promise<boolean> {
  const { data: job } = await sb
    .from('fb_post_jobs')
    .select('status, message, comment')
    .eq('id', jobId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!job || job.status !== 'draft') return false
  const prompt = await telegram('sendMessage', {
    chat_id: chatId,
    text: editPromptText(field, field === 'message' ? job.message : job.comment, pressedBy),
    parse_mode: 'HTML',
    reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
    reply_markup: { force_reply: true, input_field_placeholder: 'วางข้อความใหม่ทั้งข้อความ' },
  })
  // The newest prompt is the one a reply counts to; an older one is forgotten.
  const { error } = await sb
    .from('fb_post_jobs')
    .update({ tg_edit_chat_id: chatId, tg_edit_message_id: prompt.message_id, tg_edit_field: field, tg_edit_asked_at: new Date().toISOString() })
    .eq('id', jobId)
    .eq('org_id', orgId)
    .eq('status', 'draft')
  if (error) throw new Error(`edit prompt: ${error.message}`)
  return true
}

/** A press of one of the review buttons. */
async function pressed(orgId: string, plan: CallbackPlan) {
  if (plan.kind === 'ignore') return
  if (plan.kind === 'refuse') {
    await telegram('answerCallbackQuery', { callback_query_id: plan.queryId, text: REVIEW_REFUSED_TOAST })
    return
  }
  const { queryId, action, jobId, when, chatId, messageId, pressedBy } = plan
  const now = new Date()
  const buttons = (reply_markup: unknown, text?: string) =>
    Promise.all([
      telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup }).catch(() => {}),
      telegram('answerCallbackQuery', { callback_query_id: queryId, text }),
    ])
  const say = (text: string, reply_markup?: unknown) =>
    telegram('sendMessage', {
      chat_id: chatId,
      text,
      reply_markup,
      reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
    })

  // Only the newest copy of a draft takes presses (ADR 0023). A copy sent
  // before the draft was edited or sent again says what no longer goes up.
  // The unschedule button sits on its own reply, not on a copy.
  if (action !== 'unschedule') {
    const { data: current } = await admin()
      .from('fb_post_jobs')
      .select('tg_review_chat_id, tg_review_message_id')
      .eq('id', jobId)
      .eq('org_id', orgId)
      .maybeSingle()
    if (current?.tg_review_message_id && (current.tg_review_chat_id !== chatId || current.tg_review_message_id !== messageId)) {
      return void (await buttons({ inline_keyboard: [] }, REVIEW_OLD_COPY_TOAST))
    }
  }

  // Moving between the buttons changes nothing in Sala.
  if (action === 'edit') return void (await buttons(reviewButtons('editing', jobId, null), REVIEW_EDIT_TOAST))
  if (action === 'editPost' || action === 'editComment') {
    const field: EditField = action === 'editPost' ? 'message' : 'comment'
    const asked = await askForEdit(admin(), orgId, jobId, field, chatId, messageId, pressedBy)
    if (!asked) return void (await buttons({ inline_keyboard: [] }, EDIT_GONE_REPLY))
    return void (await buttons(reviewButtons('start', jobId, await editUrl(orgId, jobId)), REVIEW_EDIT_PROMPT_TOAST))
  }
  if (action === 'ask') return void (await buttons(reviewButtons('asking', jobId, null), REVIEW_ASK_TOAST))
  if (action === 'cancel') return void (await buttons(reviewButtons('start', jobId, await editUrl(orgId, jobId))))
  if (action === 'when') return void (await buttons(dayButtons(jobId, now), SCHEDULE_PICK_DAY_TOAST))
  if (action === 'day') {
    if (!daysFor(now).includes(when!)) return void (await buttons(dayButtons(jobId, now), REVIEW_PAST_REPLY))
    return void (await buttons(slotButtons(jobId, when!, now), SCHEDULE_PICK_TIME_TOAST))
  }
  if (action === 'slot') {
    if (!isSchedulable(when!, now)) return void (await buttons(dayButtons(jobId, now), REVIEW_PAST_REPLY))
    return void (await buttons(scheduleConfirmButtons(jobId, when!)))
  }

  const sb = admin()
  if (action === 'unschedule') {
    await telegram('answerCallbackQuery', { callback_query_id: queryId, text: 'กำลังยกเลิก…' })
    const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/fb-post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}` },
      body: JSON.stringify({ action: 'unschedule', job_id: jobId, org_id: orgId }),
    })
    const body = await res.json().catch(() => ({}))
    if (res.status === 404) {
      await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {})
      return void (await say(REVIEW_NOT_SCHEDULED_REPLY))
    }
    if (!res.ok || !body.ok) {
      console.error('telegram-intake unschedule: fb-post', res.status, body.error ?? '')
      return void (await say(REVIEW_UNSCHEDULE_FAILED_REPLY))
    }
    await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {})
    // The draft is as it was sent, so its own buttons work again.
    if (body.tg_reply_chat_id && body.tg_reply_message_id) {
      await telegram('editMessageReplyMarkup', {
        chat_id: body.tg_reply_chat_id,
        message_id: body.tg_reply_message_id,
        reply_markup: reviewButtons('start', jobId, await editUrl(orgId, jobId)),
      }).catch(() => {})
    }
    await say(`${REVIEW_UNSCHEDULED_REPLY}${pressedBy ? ` (โดย ${pressedBy})` : ''}`)
    return
  }

  // confirm and schedule are the approval. The buttons go first, so a second press finds nothing.
  await buttons({ inline_keyboard: [] }, action === 'confirm' ? 'กำลังโพสต์…' : 'กำลังตั้งเวลา…')

  if (action === 'schedule') {
    const at = bangkokToDate(when!)
    // Meta takes a time at least ten minutes ahead; the slot was further ahead when it was offered.
    if (!at || at.getTime() - now.getTime() < 11 * 60_000) {
      await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: reviewButtons('asking', jobId, null) }).catch(() => {})
      return void (await say(REVIEW_PAST_REPLY))
    }
    const { data, error } = await sb.rpc('fb_post_job_schedule_reviewed', {
      p_job: jobId,
      p_org: orgId,
      p_at: at.toISOString(),
      p_by: pressedBy,
      p_chat: chatId,
      p_message: messageId,
    })
    if (error) throw new Error(`schedule_reviewed: ${error.message}`)
    const outcome = (data as { outcome: string }[] | null)?.[0]?.outcome
    if (!outcome || outcome === 'gone') return void (await say(REVIEW_GONE_REPLY))
    if (outcome === 'changed') return void (await say(REVIEW_CHANGED_REPLY))
    if (outcome === 'past') {
      await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: reviewButtons('asking', jobId, null) }).catch(() => {})
      return void (await say(REVIEW_PAST_REPLY))
    }
    // Approved with a time: fb-post puts it in the Page's scheduled posts.
    const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/fb-post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job_id: jobId }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || !body.scheduled) {
      console.error('telegram-intake schedule: fb-post', res.status, body.error ?? '')
      return void (await say(REVIEW_SCHEDULE_FAILED_REPLY))
    }
    await say(scheduledReply(at, pressedBy), unscheduleButtons(jobId))
    return
  }

  const { data, error } = await sb.rpc('fb_post_job_confirm_reviewed', { p_job: jobId, p_org: orgId })
  if (error) throw new Error(`confirm_reviewed: ${error.message}`)
  const outcome = (data as { outcome: string; property_id: string | null }[] | null)?.[0]
  if (!outcome || outcome.outcome === 'gone') return void (await say(REVIEW_GONE_REPLY))
  if (outcome.outcome === 'changed') return void (await say(REVIEW_CHANGED_REPLY))
  await postNow(sb, orgId, jobId, outcome.property_id, url => say(reviewPostedReply(url, pressedBy)), () => say(REVIEW_FAILED_REPLY))
}

/**
 * Carry out an approved post: fb-post publishes it and adds the comment, then
 * the room's sender hears in the group, as Confirm in Sala does.
 */
async function postNow(
  sb: SupabaseClient,
  orgId: string,
  jobId: string,
  propertyId: string | null,
  posted: (url: string | null) => Promise<unknown>,
  failed: () => Promise<unknown>,
) {
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/fb-post`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job_id: jobId }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.ok) {
    console.error('telegram-intake: fb-post', res.status, body.error ?? '')
    await failed()
    return
  }
  await posted(body.post_url ?? null)

  // The trigger in 0027 marked the room posted; tell the team.
  const { data: room } = await sb
    .from('incoming_rooms')
    .select('id, post_url, tg_chat_id, tg_first_message_id')
    .eq('org_id', orgId)
    .eq('property_id', propertyId)
    .eq('status', 'posted')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (room) await replyPosted(sb, room as PostedRoom).catch(e => console.error('telegram-intake notify', (e as Error).message))
}

interface ScheduledJob {
  id: string
  org_id: string
  property_id: string
  scheduled_by: string | null
  tg_reply_chat_id: number | null
  tg_reply_message_id: number | null
}

/**
 * Look at every post waiting in Meta's schedule (ADR 0022). fb-post adds the
 * comment to each one Meta has published; the group hears it went up, or that
 * someone deleted it in Meta Business Suite. Called by pg_cron.
 */
async function runDue() {
  const sb = admin()
  const { data, error } = await sb
    .from('fb_post_jobs')
    .select('id, org_id, property_id, scheduled_by, tg_reply_chat_id, tg_reply_message_id')
    .eq('status', 'scheduled')
    .order('scheduled_at')
    .limit(20)
  if (error) throw new Error(`scheduled jobs: ${error.message}`)
  const jobs = (data as ScheduledJob[] | null) ?? []
  let posted = 0
  for (const job of jobs) {
    const say = (text: string) =>
      job.tg_reply_chat_id
        ? telegram('sendMessage', {
            chat_id: job.tg_reply_chat_id,
            text,
            reply_parameters: job.tg_reply_message_id
              ? { message_id: job.tg_reply_message_id, allow_sending_without_reply: true }
              : undefined,
          }).catch(e => console.error('telegram-intake run_due: say', (e as Error).message))
        : Promise.resolve()
    try {
      const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/fb-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'finish', job_id: job.id }),
      })
      const body = await res.json().catch(() => ({}))
      if (body.removed) {
        await say(SCHEDULED_REMOVED_REPLY)
        continue
      }
      if (!body.posted) continue
      posted++
      await say(scheduledPostedReply(body.post_url ?? null, job.scheduled_by))
      const { data: room } = await sb
        .from('incoming_rooms')
        .select('id, post_url, tg_chat_id, tg_first_message_id')
        .eq('org_id', job.org_id)
        .eq('property_id', job.property_id)
        .eq('status', 'posted')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (room) await replyPosted(sb, room as PostedRoom).catch(e => console.error('telegram-intake notify', (e as Error).message))
    } catch (e) {
      console.error('telegram-intake run_due', job.id, (e as Error).message)
    }
  }
  return json({ ok: true, scheduled: jobs.length, posted })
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
