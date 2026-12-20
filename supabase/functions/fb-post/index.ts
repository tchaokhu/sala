// Publishes one approved row of public.fb_post_jobs to the Org's Facebook Page
// through the Graph API, adds the English version as the first comment, and
// records the post in public.postings. See ADR 0018.
//
//   POST {"job_id": "<uuid>"}  publishes a pending job. A job with scheduled_at goes into the
//                              Page's scheduled posts instead, for Meta to publish (ADR 0022).
//   POST {"action": "finish", "job_id"}     a scheduled job: once Meta has published it, adds
//                              the comment and records the Posting; before that, follows a time
//                              moved in Meta Business Suite.
//   POST {"action": "unschedule", "job_id", "org_id"}  deletes a scheduled post from Meta and
//                              takes the job back to its draft. Only with the service role key,
//                              which telegram-intake holds.
//   POST {"action": "check"}   verifies FB_PAGE_TOKEN; answers the Page's id and name only
//
// Secrets (Supabase → Edge Functions → Secrets):
//   FB_PAGE_TOKEN    long-lived Page access token. Never in the repo, never in a log.
//   FB_PAGE_ORG_ID   the Org whose Page that token belongs to. Jobs from any other Org are refused.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
//
// Deployed with verify_jwt off: the caller is pg_net inside the database, which
// holds no user session. A request can only name a job id, and only a Member of
// the Page's Org (or the database owner) can create a pending job, so the row
// is the approval and this function carries it out.

import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.95.0'
import {
  type JobRow,
  type PropertyRow,
  UUID_RE,
  fallbackPostUrl,
  feedParams,
  isMetaSchedulable,
  isMissing,
  pickImagePaths,
  readScheduledPost,
  refuseReason,
  scheduledFeedParams,
  todayBangkok,
} from './plan.ts'

const GRAPH = 'https://graph.facebook.com/v25.0'
/** How long Facebook has to fetch each photo from Storage. */
const SIGNED_URL_SECONDS = 900

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function graph(path: string, params: Record<string, string>, method: 'GET' | 'POST' | 'DELETE' = 'POST') {
  const token = Deno.env.get('FB_PAGE_TOKEN')
  if (!token) throw new Error('FB_PAGE_TOKEN secret is not set')
  const body = new URLSearchParams({ ...params, access_token: token })
  const res = method === 'POST'
    ? await fetch(`${GRAPH}/${path}`, { method: 'POST', body })
    : await fetch(`${GRAPH}/${path}?${body}`, { method })
  const data = await res.json().catch(() => ({}))
  // Graph's error text names the problem (expired token, missing permission)
  // and never echoes the token, so it is safe to keep on the job row.
  if (!res.ok || data.error) throw new Error(`graph ${path.split('?')[0]}: ${data.error?.message ?? res.status}`)
  return data
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  let input: { job_id?: unknown; action?: unknown; org_id?: unknown } = {}
  try {
    input = await req.json()
  } catch {
    // An empty or malformed body falls through to "bad job_id".
  }

  if (input.action === 'check') {
    try {
      const me = await graph('me', { fields: 'id,name' }, 'GET')
      return json({ ok: true, page_id: me.id, page_name: me.name })
    } catch (e) {
      return json({ ok: false, error: (e as Error).message }, 400)
    }
  }

  const jobId = typeof input.job_id === 'string' ? input.job_id : ''
  if (!UUID_RE.test(jobId)) return json({ error: 'bad job_id' }, 400)

  const pageOrgId = Deno.env.get('FB_PAGE_ORG_ID') ?? ''
  if (!UUID_RE.test(pageOrgId)) return json({ error: 'FB_PAGE_ORG_ID secret is not set' }, 500)
  if (!Deno.env.get('FB_PAGE_TOKEN')) return json({ error: 'FB_PAGE_TOKEN secret is not set' }, 500)

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  })

  if (input.action === 'finish') return finishScheduled(sb, jobId)
  if (input.action === 'unschedule') {
    if (!fromService(req)) return json({ error: 'not allowed' }, 403)
    return unschedule(sb, jobId, typeof input.org_id === 'string' ? input.org_id : '')
  }

  // Claim the job: one UPDATE from pending to running, so a second call for the
  // same id finds nothing to do.
  const { data: claimed, error: claimError } = await sb
    .from('fb_post_jobs')
    .update({ status: 'running', error: null })
    .eq('id', jobId)
    .eq('status', 'pending')
    .select('id, org_id, property_id, message, comment, image_paths, scheduled_at')
    .maybeSingle()
  if (claimError) return json({ error: 'could not read the job' }, 500)
  if (!claimed) return json({ error: 'job not found or not pending' }, 404)
  const job = claimed as JobRow & { scheduled_at: string | null }
  const scheduleAt = job.scheduled_at ? new Date(job.scheduled_at) : null

  const fail = (message: string, status = 500) => failJob(sb, jobId, message, status)

  const { data: property } = await sb
    .from('properties')
    .select('id, org_id, status, images')
    .eq('id', job.property_id)
    .eq('org_id', job.org_id)
    .maybeSingle()
  const refused = refuseReason(job, property as PropertyRow | null, pageOrgId)
  if (refused) return fail(refused, 422)
  if (scheduleAt && !isMetaSchedulable(scheduleAt)) {
    return fail('Meta schedules a post only 10 minutes to 30 days ahead', 422)
  }

  const platformId = await facebookPlatform(sb, job.org_id)
  if (!platformId) return fail('the Org has no Platform named "Facebook Page"', 422)

  const paths = pickImagePaths(job.image_paths, (property as PropertyRow).images)

  let postId: string
  try {
    const me = await graph('me', { fields: 'id' }, 'GET')

    // 1. Upload each photo unpublished, cover first. Facebook fetches the bytes
    //    from a short-lived signed URL; the bucket stays private. A scheduled
    //    post needs its photos marked temporary.
    const mediaIds: string[] = []
    for (const path of paths) {
      const { data: signed, error } = await sb.storage
        .from('sala-images')
        .createSignedUrl(path, SIGNED_URL_SECONDS)
      if (error || !signed) throw new Error(`could not sign photo ${mediaIds.length + 1}`)
      const photo = await graph(`${me.id}/photos`, {
        url: signed.signedUrl,
        published: 'false',
        ...(scheduleAt ? { temporary: 'true' } : {}),
      })
      mediaIds.push(photo.id)
    }

    // 2. Publish the post with every photo attached, or hand it to Meta's schedule.
    const params = scheduleAt
      ? scheduledFeedParams(job.message, mediaIds, scheduleAt)
      : feedParams(job.message, mediaIds)
    const post = await graph(`${me.id}/feed`, params)
    postId = post.id
  } catch (e) {
    // Nothing is live yet: an unpublished photo is not a post.
    return fail((e as Error).message, 502)
  }

  if (scheduleAt) {
    // In Meta's schedule now. The comment and the Posting wait until it is live
    // (action "finish", called every five minutes).
    await sb.from('fb_post_jobs').update({ fb_post_id: postId, status: 'scheduled' }).eq('id', jobId)
    return json({ ok: true, scheduled: true, post_id: postId })
  }

  // The post is live from here on. Record that first, so any later failure
  // leaves a row that says "posted" rather than one that invites a second try.
  await sb.from('fb_post_jobs').update({ fb_post_id: postId }).eq('id', jobId)
  const { postUrl, problems } = await afterLive(sb, job, postId, platformId, null)
  return json({ ok: true, post_id: postId, post_url: postUrl, problems })
})

/** Whether the caller holds the service role key: telegram-intake does, a stranger does not. */
function fromService(req: Request): boolean {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const given = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!key || given.length !== key.length) return false
  let diff = 0
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ given.charCodeAt(i)
  return diff === 0
}

async function failJob(sb: SupabaseClient, jobId: string, message: string, status = 500) {
  await sb
    .from('fb_post_jobs')
    .update({ status: 'error', error: message, done_at: new Date().toISOString() })
    .eq('id', jobId)
  return json({ error: message }, status)
}

async function facebookPlatform(sb: SupabaseClient, orgId: string): Promise<string | null> {
  const { data } = await sb
    .from('platforms')
    .select('id')
    .eq('org_id', orgId)
    .ilike('name', 'facebook page')
    .maybeSingle()
  return (data as { id: string } | null)?.id ?? null
}

/** A post that is live: the English comment, the permalink, the Posting, and the job done. */
async function afterLive(
  sb: SupabaseClient,
  job: JobRow,
  postId: string,
  platformId: string,
  permalink: string | null,
): Promise<{ postUrl: string; problems: string[] }> {
  const problems: string[] = []

  // 3. The English version as the first comment. A failure here does not undo
  //    the post; it is reported on the job.
  if (job.comment && job.comment.trim() !== '') {
    try {
      await graph(`${postId}/comments`, { message: job.comment })
    } catch (e) {
      problems.push(`comment failed: ${(e as Error).message}`)
    }
  }

  // 4. The permalink, and the Posting that tells Sala the room is advertised.
  let postUrl = permalink ?? fallbackPostUrl(postId)
  if (!permalink) {
    try {
      const got = await graph(postId, { fields: 'permalink_url' }, 'GET')
      if (typeof got.permalink_url === 'string') postUrl = got.permalink_url
    } catch {
      // Keep the fallback; it opens the same post.
    }
  }

  const { error: postingError } = await sb.from('postings').upsert(
    {
      org_id: job.org_id,
      property_id: job.property_id,
      platform_id: platformId,
      post_url: postUrl,
      posted_on: todayBangkok(),
    },
    { onConflict: 'property_id,platform_id' },
  )
  if (postingError) problems.push('posted, but the Posting was not saved in Sala')

  await sb
    .from('fb_post_jobs')
    .update({
      status: 'done',
      post_url: postUrl,
      error: problems.length ? problems.join('; ') : null,
      done_at: new Date().toISOString(),
    })
    .eq('id', job.id)
  return { postUrl, problems }
}

/**
 * A scheduled job, looked at again. Claimed from `scheduled` to `running` so
 * two runs never comment twice; anything short of "live" or "gone" puts it back.
 */
async function finishScheduled(sb: SupabaseClient, jobId: string) {
  const { data: claimed } = await sb
    .from('fb_post_jobs')
    .update({ status: 'running' })
    .eq('id', jobId)
    .eq('status', 'scheduled')
    .select('id, org_id, property_id, message, comment, image_paths, fb_post_id, scheduled_at')
    .maybeSingle()
  if (!claimed) return json({ error: 'job not found or not scheduled' }, 404)
  const job = claimed as JobRow & { fb_post_id: string; scheduled_at: string }
  const back = (patch: Record<string, unknown> = {}) =>
    sb.from('fb_post_jobs').update({ status: 'scheduled', ...patch }).eq('id', jobId)

  let got: Record<string, unknown> | null = null
  let errorText: string | null = null
  try {
    got = await graph(job.fb_post_id, { fields: 'is_published,scheduled_publish_time,permalink_url' }, 'GET')
  } catch (e) {
    errorText = (e as Error).message
  }
  const state = readScheduledPost(got, errorText)
  if (!state) {
    await back()
    return json({ error: errorText ?? 'no answer from Graph' }, 502)
  }
  if (state.kind === 'gone') {
    await failJob(sb, jobId, 'the scheduled post was deleted in Meta Business Suite before it went up', 410)
    return json({ ok: false, removed: true })
  }
  if (state.kind === 'waiting') {
    const moved = state.at && state.at.toISOString() !== new Date(job.scheduled_at).toISOString()
    await back(moved ? { scheduled_at: state.at!.toISOString() } : {})
    return json({ ok: true, waiting: true, scheduled_at: (moved ? state.at! : new Date(job.scheduled_at)).toISOString() })
  }

  const platformId = await facebookPlatform(sb, job.org_id)
  if (!platformId) {
    await failJob(sb, jobId, 'posted by Meta, but the Org has no Platform named "Facebook Page"', 422)
    return json({ ok: false, error: 'no Facebook Page platform' }, 422)
  }
  const { postUrl, problems } = await afterLive(sb, job, job.fb_post_id, platformId, state.permalink)
  return json({ ok: true, posted: true, post_id: job.fb_post_id, post_url: postUrl, problems })
}

/** Delete a scheduled post from Meta and take the job back to the same draft. */
async function unschedule(sb: SupabaseClient, jobId: string, orgId: string) {
  if (!UUID_RE.test(orgId)) return json({ error: 'bad org_id' }, 400)
  const { data: claimed } = await sb
    .from('fb_post_jobs')
    .update({ status: 'running' })
    .eq('id', jobId)
    .eq('org_id', orgId)
    .eq('status', 'scheduled')
    .select('id, fb_post_id, tg_reply_chat_id, tg_reply_message_id')
    .maybeSingle()
  if (!claimed) return json({ error: 'job not found or not scheduled' }, 404)
  const job = claimed as { fb_post_id: string; tg_reply_chat_id: number | null; tg_reply_message_id: number | null }

  try {
    await graph(job.fb_post_id, {}, 'DELETE')
  } catch (e) {
    const message = (e as Error).message
    if (!isMissing(message)) {
      await sb.from('fb_post_jobs').update({ status: 'scheduled' }).eq('id', jobId)
      return json({ error: message }, 502)
    }
    // Already gone from Meta: nothing left to delete.
  }
  await sb
    .from('fb_post_jobs')
    .update({
      status: 'draft',
      fb_post_id: null,
      scheduled_at: null,
      scheduled_by: null,
      tg_reply_chat_id: null,
      tg_reply_message_id: null,
      error: null,
    })
    .eq('id', jobId)
  return json({ ok: true, tg_reply_chat_id: job.tg_reply_chat_id, tg_reply_message_id: job.tg_reply_message_id })
}
