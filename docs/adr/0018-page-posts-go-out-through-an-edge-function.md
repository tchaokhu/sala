# Page posts go out through an Edge Function, and a job row is the approval

The Cozy Keys advertises each available Property on its Facebook Page: a Thai
post with the cover and room photos, and the English version as the first
comment. Until now that ran in a browser on the agent's laptop, driving Meta
Business Suite. It stops whenever the laptop is off, and it breaks whenever the
composer's markup moves.

The Graph API publishes the same post without a browser. Two things it needs do
not fit anywhere Sala already has: a Page access token, which is a credential
for an account outside Sala, and something that runs with no signed-in Member,
because the caller is an agent working from the database.

## Decision

A post is a row in `fb_post_jobs` (0025): the approved text, the comment and
the photo paths in order. Inserting the row is the decision to publish. The
`fb-post` Edge Function (`supabase/functions/fb-post/`) claims a pending row,
uploads the photos to the Page unpublished, publishes the post with them
attached, adds the comment, and upserts the Property's Posting for the Org's
"Facebook Page" Platform with the permalink and today's date.

The function is called by `pg_net` from inside the database, right after the
insert, with the job id as its only input.

## Why the row is the approval

`fb_post_jobs` is an ordinary org-scoped table: `org_id NOT NULL`, a
`(property_id, org_id)` key into `properties`, and the four member policies
(0001, ADR 0013). Only a Member of an Org, or the database owner, can put a
pending row there, and only about that Org's own Property. The function cannot
be talked into anything else: a request names a job id and nothing more, and
the function acts on it only while it is `pending`.

That is why the function runs with `verify_jwt` off. There is no user session
to verify — `pg_net` has none — and the thing a JWT would prove, that the caller
may publish, is already proved by the row existing.

## Why the Org is checked again

There is one Page token, and it belongs to one Org's Page. RLS stops a Member
of another Org from queueing a job for Cozy Keys' rooms, but nothing in RLS
stops them queueing one for their own — which this function would then publish
on Cozy Keys' Page. So the function holds `FB_PAGE_ORG_ID`, the Org the token
belongs to, and refuses every job from any other. When a second agency wants
this, the token moves into a per-Org place and this check reads it from there;
until then, one secret answers it.

## The fourth service-role exception

CLAUDE.md scopes the service role key to the cron job and `app/admin/`, and ADR
0002 names the writes that skip a Server Action. This is the fourth, for the
same reason as the purge script: there is no session to borrow. The function
has to sign Storage URLs so Facebook can fetch photos from a private bucket, and
write the Posting once the Page has accepted the post.

It is bounded the way the others are: named by exact path in
`tests/no-service-role-leak.test.ts`, never importable from the Next app (it is
Deno code that the app's `tsconfig` and lint config exclude), and limited by
rule to the job, its Property, the Org's Platforms and Postings.

## What a failure leaves behind

The job records `fb_post_id` the moment the Page accepts the post, before the
comment, the permalink or the Posting. A job in `error` with `fb_post_id` set is
a post that is live on Facebook; queueing it again would post twice. A job in
`error` without it posted nothing. A failed comment or Posting does not undo
the post: the job ends `done` with the problem in `error`.

One open job per Property (a partial unique index) makes a double approval post
once.

## Alternatives rejected

- **Keep the browser.** It is what this replaces.
- **A Server Action that posts.** It would need a signed-in Member at the
  moment of posting, which is exactly what the agent does not have, and it would
  put the Page token in the Next app's environment next to every other request.
- **A Route Handler with a shared secret.** It works, but it adds a second
  credential to keep and rotate, and the database would still have to hold it to
  call the route. The row already carries the authority.
- **A trigger that calls the function on insert.** It would publish the moment a
  row appears, including from a hand-typed `INSERT` meant as a draft. Calling it
  is a separate, deliberate statement.

## Limits that are Meta's, not ours

Graph covers the Page only. Meta closed the Groups API in v19, so sharing a
post into rental groups, or reading posts from them, still needs a browser.
