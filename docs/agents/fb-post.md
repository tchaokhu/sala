# Posting a Property to the Facebook Page

How an agent publishes an approved room post through the `fb-post` Edge
Function (ADR 0018). Nothing here runs until a person has approved the exact
text, comment and photo order.

## One-time setup (done by a person, not an agent)

Supabase → Edge Functions → Secrets:

| Secret | What it is |
| --- | --- |
| `FB_PAGE_TOKEN` | Long-lived Page access token for the Org's Page. Never pasted into a chat, an issue or a commit. |
| `FB_PAGE_ORG_ID` | The `orgs.id` that Page belongs to. |

The Org needs an active Platform named `Facebook Page`.

Check the token without posting anything:

```sql
select net.http_post(
  url     := 'https://<project-ref>.supabase.co/functions/v1/fb-post',
  body    := '{"action":"check"}'::jsonb,
  headers := '{"Content-Type":"application/json"}'::jsonb
);
-- then, a few seconds later, with the id that returned:
select status_code, content from net._http_response where id = <request id>;
```

A good answer names the Page. An error names what is wrong (expired token,
missing permission) and never contains the token.

## Drafts

A job inserted with `status = 'draft'` is a proposal and is never published.
A Member confirms it in Sala, on the Incoming Room's page, which moves it to
`pending` and runs it (docs/agents/incoming-rooms.md, ADR 0020). A Property can
have one draft, scheduled, pending or running job at a time.

## Drafts edited from Telegram (ADR 0023)

Anyone in the team group can edit a draft's Thai post or English comment with
"✏️ แก้ไข" under it: the bot asks for the new text as a reply, changes the job
and sends the draft again. Only the newest copy's buttons work. Photos are
changed in Sala only.

When an agent changes a draft that is already in the group, it sends the draft
again (`{"action":"review","job_id":…,"resend":true}` with a Member's session,
or the Send to Telegram button in Sala), so the group reads what will go up.
`image_paths` are full Storage paths (`<org_id>/<property_id>/<n>.jpg`), the
same strings as `properties.images`; a bare file name shows no photos.

## Scheduled posts (ADR 0022)

The team can schedule a draft from the Telegram group. The post then sits in
the Page's scheduled posts in Meta Business Suite and the job in
`status = 'scheduled'` with `scheduled_at` and Meta's post id. Meta publishes
it; telegram-intake `run_due`, which pg_cron calls every five minutes, adds the
English comment once it is live and tells the group. An agent never schedules
or unschedules a job itself, and never moves a `scheduled` job by hand.

One-time setup, by a person, after migration 0029 is on the project:

1. Supabase → Database → Extensions: turn on `pg_cron` (`pg_net` is already on).
2. Run once in the SQL editor:

```sql
select cron.schedule(
  'fb-post-run-due',
  '*/5 * * * *',
  $$select net.http_post(
      url     := 'https://<project-ref>.supabase.co/functions/v1/telegram-intake',
      body    := '{"action":"run_due"}'::jsonb,
      headers := '{"Content-Type":"application/json"}'::jsonb
    )$$
);
```

Check it ran: `select * from cron.job_run_details order by start_time desc limit 5;`
Stop it: `select cron.unschedule('fb-post-run-due');`

## Publishing one approved post

1. Queue it. `image_paths` are entries of `properties.images`, cover first, at
   most ten; anything the Property does not list is dropped.

   ```sql
   insert into fb_post_jobs (org_id, property_id, message, comment, image_paths)
   values ('<org id>', '<property id>', '<Thai post>', '<English comment>',
           array['<org>/<property>/8.png', '<org>/<property>/0.jpg'])
   returning id;
   ```

2. Run it:

   ```sql
   select net.http_post(
     url     := 'https://<project-ref>.supabase.co/functions/v1/fb-post',
     body    := jsonb_build_object('job_id', '<job id>'),
     headers := '{"Content-Type":"application/json"}'::jsonb,
     timeout_milliseconds := 60000
   );
   ```

3. Read the result from the job, not from `net._http_response` alone:

   ```sql
   select status, fb_post_id, post_url, error from fb_post_jobs where id = '<job id>';
   ```

   - `done`: posted. `post_url` is saved on the Property's Posting. `error`, if
     set, says the comment or the Posting did not go through.
   - `error` with `fb_post_id` set: **the post is live.** Do not queue it again.
   - `error` without `fb_post_id`: nothing was posted. Fix the cause and queue
     a new job.
   - `running` for more than a couple of minutes: the call timed out; check the
     Page before doing anything else.

## The Meta app must be Live

A Meta app in Development mode publishes Page posts that only people with a
role on the app can see. The app (TheCozyKeys) has to be switched to Live in
the Meta developer dashboard, and Meta asks for a public Privacy Policy URL
first. That page is `/privacy` on Sala (`app/privacy/page.tsx`), the one path
besides sign-in that a signed-out visitor may open.
