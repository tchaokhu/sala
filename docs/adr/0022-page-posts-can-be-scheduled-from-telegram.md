# Page posts can be scheduled from Telegram

ADR 0021 lets the team post a draft from the group with two presses, at once.
On 2026-12-20 Nut asked to pick a day and time instead, so a room goes up when
people are reading the Page, not when someone happens to press.

## Decision

The asking step gets a third button: "ยืนยัน โพสต์เลย" / "ตั้งเวลา" / "ยกเลิก".
"ตั้งเวลา" swaps the buttons on the same message for a day picker (today, if a
slot is left, and the next six days), then a time picker, then one confirm
button that names the day and time. Every step has a way back. Times are
Bangkok wall time (Bangkok keeps UTC+7 all year) at fixed slots:
08:00, 10:00, 12:00, 15:00, 18:00 and 20:00. A slot less than 15 minutes ahead
is not offered.

Confirming the time is the approval, held to the same rules as posting now
(ADR 0021): only in the review chat, only what was sent (the review hash),
once, for its own Org. `fb_post_job_schedule_reviewed` moves the job from
`draft` to `pending` with `scheduled_at`, who pressed, and the draft message to
answer under. telegram-intake then calls `fb-post`, which puts the post in the
Page's own scheduled posts and leaves the job `scheduled` with Meta's post id.
The bot answers "⏰ ตั้งเวลาโพสต์ลงเพจ … แล้ว โดย <name>" with a
"ยกเลิกการตั้งเวลา" button.

## Meta holds the schedule

On 2026-12-20 Nut chose Meta's schedule over one kept in Sala, so the post can
be seen, moved or deleted in Meta Business Suite like any other. `fb-post`
uploads the photos as temporary unpublished photos and creates the feed post
with `published=false`, `scheduled_publish_time` and
`unpublished_content_type=SCHEDULED`. Meta takes a time 10 minutes to 30 days
ahead; the picker offers slots at least 15 minutes ahead and a week at most.

Meta cannot take a comment on a post that is not live, so the English comment
waits. pg_cron runs every five minutes and calls telegram-intake
`{"action":"run_due"}`, which asks `fb-post` `{"action":"finish"}` about each
scheduled job. `finish` claims it (`scheduled` to `running`, so two runs never
comment twice) and reads the post from Graph:

- **Live**: adds the comment, records the Posting, marks the job `done`; the
  bot says "✅ โพสต์ลงเพจตามเวลาแล้ว (ตั้งเวลาโดย <name>)" with the link and tells
  the room's sender, as posting now does. The comment comes within five
  minutes of the post.
- **Still waiting**: back to `scheduled`, with `scheduled_at` moved if someone
  moved it in Meta Business Suite.
- **Gone** (deleted in Meta Business Suite): the job is `error` and the group
  hears the post was deleted before it went up.

A scheduled job is approved, so Sala no longer offers to edit it: the room's
page shows when it will go up and the board shows "Post scheduled". To change
it, the team presses "ยกเลิกการตั้งเวลา": `fb-post` `{"action":"unschedule"}`
deletes the post from Meta and takes the job back to the same `draft`, and the
draft's own buttons come back, so it can be posted now or scheduled again
without sending it again. An edit to the text in Meta Business Suite is Meta's
to keep; Sala's draft does not follow it.

## Calls without a session

`run_due` needs no session, like `review`: pg_cron has none. It can only
finish posts Meta has already published, and reveals nothing. `finish` is the
same. `unschedule` deletes a post, so `fb-post` takes it only with the service
role key, which telegram-intake sends and a stranger does not have.

## Limits

- pg_cron is not on the project yet. Deploying this needs the extension
  turned on and the job created once by hand (docs/agents/fb-post.md). Without
  it, scheduled posts still go up on time, but without the English comment,
  and the group is not told.
- A post moved earlier in Meta Business Suite gets its comment within five
  minutes of going up, as any other; one moved past 30 days ahead is Meta's
  business.
- The slots are fixed in plan.ts (`SCHEDULE_HOURS`). Other times are a code
  change.
