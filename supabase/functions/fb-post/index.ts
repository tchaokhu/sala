// Publishes one approved row of public.fb_post_jobs to the Org's Facebook Page
// through the Graph API, adds the English version as the first comment, and
// records the post in public.postings. See ADR 0018.
//
//   POST {"job_id": "<uuid>"}  publishes a pending job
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
import { createClient } from 'npm:@supabase/supabase-js@2.95.0'
import {
  type JobRow,
  type PropertyRow,
  UUID_RE,
  fallbackPostUrl,
  feedParams,
  pickImagePaths,
  refuseReason,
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

async function graph(path: string, params: Record<string, string>, method: 'GET' | 'POST' = 'POST') {
  const token = Deno.env.get('FB_PAGE_TOKEN')
  if (!token) throw new Error('FB_PAGE_TOKEN secret is not set')
  const body = new URLSearchParams({ ...params, access_token: token })
  const res = method === 'GET'
    ? await fetch(`${GRAPH}/${path}?${body}`)
    : await fetch(`${GRAPH}/${path}`, { method: 'POST', body })
  const data = await res.json().catch(() => ({}))
  // Graph's error text names the problem (expired token, missing permission)
  // and never echoes the token, so it is safe to keep on the job row.
  if (!res.ok || data.error) throw new Error(`graph ${path.split('?')[0]}: ${data.error?.message ?? res.status}`)
  return data
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  let input: { job_id?: unknown; action?: unknown } = {}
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

  // Claim the job: one UPDATE from pending to running, so a second call for the
  // same id finds nothing to do.
  const { data: claimed, error: claimError } = await sb
    .from('fb_post_jobs')
    .update({ status: 'running', error: null })
    .eq('id', jobId)
    .eq('status', 'pending')
    .select('id, org_id, property_id, message, comment, image_paths')
    .maybeSingle()
  if (claimError) return json({ error: 'could not read the job' }, 500)
  if (!claimed) return json({ error: 'job not found or not pending' }, 404)
  const job = claimed as JobRow

  const finish = async (patch: Record<string, unknown>) => {
    await sb
      .from('fb_post_jobs')
      .update({ ...patch, done_at: new Date().toISOString() })
      .eq('id', jobId)
  }
  const fail = async (message: string, status = 500) => {
    await finish({ status: 'error', error: message })
    return json({ error: message }, status)
  }

  const { data: property } = await sb
    .from('properties')
    .select('id, org_id, status, images')
    .eq('id', job.property_id)
    .eq('org_id', job.org_id)
    .maybeSingle()
  const refused = refuseReason(job, property as PropertyRow | null, pageOrgId)
  if (refused) return fail(refused, 422)

  const { data: platform } = await sb
    .from('platforms')
    .select('id')
    .eq('org_id', job.org_id)
    .ilike('name', 'facebook page')
    .maybeSingle()
  if (!platform) return fail('the Org has no Platform named "Facebook Page"', 422)

  const paths = pickImagePaths(job.image_paths, (property as PropertyRow).images)

  let postId: string
  try {
    const me = await graph('me', { fields: 'id' }, 'GET')

    // 1. Upload each photo unpublished, cover first. Facebook fetches the bytes
    //    from a short-lived signed URL; the bucket stays private.
    const mediaIds: string[] = []
    for (const path of paths) {
      const { data: signed, error } = await sb.storage
        .from('sala-images')
        .createSignedUrl(path, SIGNED_URL_SECONDS)
      if (error || !signed) throw new Error(`could not sign photo ${mediaIds.length + 1}`)
      const photo = await graph(`${me.id}/photos`, { url: signed.signedUrl, published: 'false' })
      mediaIds.push(photo.id)
    }

    // 2. Publish the post with every photo attached.
    const post = await graph(`${me.id}/feed`, feedParams(job.message, mediaIds))
    postId = post.id
  } catch (e) {
    // Nothing is live yet: an unpublished photo is not a post.
    return fail((e as Error).message, 502)
  }

  // The post is live from here on. Record that first, so any later failure
  // leaves a row that says "posted" rather than one that invites a second try.
  await sb.from('fb_post_jobs').update({ fb_post_id: postId }).eq('id', jobId)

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
  let postUrl = fallbackPostUrl(postId)
  try {
    const got = await graph(postId, { fields: 'permalink_url' }, 'GET')
    if (typeof got.permalink_url === 'string') postUrl = got.permalink_url
  } catch {
    // Keep the fallback; it opens the same post.
  }

  const { error: postingError } = await sb.from('postings').upsert(
    {
      org_id: job.org_id,
      property_id: job.property_id,
      platform_id: (platform as { id: string }).id,
      post_url: postUrl,
      posted_on: todayBangkok(),
    },
    { onConflict: 'property_id,platform_id' },
  )
  if (postingError) problems.push('posted, but the Posting was not saved in Sala')

  await finish({
    status: 'done',
    post_url: postUrl,
    error: problems.length ? problems.join('; ') : null,
  })
  return json({ ok: true, post_id: postId, post_url: postUrl, problems })
})
