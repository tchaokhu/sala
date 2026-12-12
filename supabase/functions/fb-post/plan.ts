// The decisions the fb-post function makes, kept free of Deno and of the
// network so vitest can check them (tests/fb-post-plan.test.ts). index.ts is
// the thin part that carries them to Supabase and the Graph API.

/** The most photos one Page post carries. */
export const MAX_PHOTOS = 10

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface JobRow {
  id: string
  org_id: string
  property_id: string
  message: string
  comment: string | null
  image_paths: string[] | null
}

export interface PropertyRow {
  id: string
  org_id: string
  status: string
  images: string[] | null
}

/**
 * The photos to upload, in the order the job asked for them.
 *
 * Only paths the Property itself lists are kept, so a job cannot point the
 * function at another room's files, or another Org's. Duplicates go, and so
 * does everything past `MAX_PHOTOS`.
 */
export function pickImagePaths(requested: string[] | null, allowed: string[] | null): string[] {
  const listed = new Set(allowed ?? [])
  const out: string[] = []
  for (const p of requested ?? []) {
    if (!listed.has(p) || out.includes(p)) continue
    out.push(p)
    if (out.length === MAX_PHOTOS) break
  }
  return out
}

/**
 * Why this job must not be posted, or null when it may.
 *
 * `pageOrgId` is the Org whose Page the token belongs to. A job from any other
 * Org is refused: there is one token, and posting another agency's room on it
 * would be publishing in the wrong name.
 */
export function refuseReason(
  job: JobRow,
  property: PropertyRow | null,
  pageOrgId: string,
): string | null {
  if (job.org_id !== pageOrgId) return 'job belongs to an Org this Page is not connected to'
  if (!property || property.org_id !== job.org_id) return 'property not found'
  if (property.status !== 'available') return `property status is ${property.status}`
  if (job.message.trim() === '') return 'empty message'
  if (pickImagePaths(job.image_paths, property.images).length === 0) return 'no photos the property lists'
  return null
}

/** The `/feed` parameters that attach already-uploaded photos, in order. */
export function feedParams(message: string, mediaIds: string[]): Record<string, string> {
  const params: Record<string, string> = { message }
  mediaIds.forEach((id, i) => {
    params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })
  })
  return params
}

/** Today in Bangkok, as `posted_on` wants it (CLAUDE.md: never toISOString). */
export function todayBangkok(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(now)
}

/** A link to the post when Graph does not return its permalink. Graph post ids
 *  are `{page-id}_{post-id}`, which facebook.com resolves directly. */
export function fallbackPostUrl(postId: string): string {
  return `https://www.facebook.com/${postId}`
}
