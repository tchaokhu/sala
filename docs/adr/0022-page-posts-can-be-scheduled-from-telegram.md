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
`draft` to a new status, `scheduled`, with `scheduled_at`, who pressed, and the
draft message to answer under. The bot answers "⏰ ตั้งเวลาโพสต์ลงเพจ … แล้ว โดย
<name>" with a "ยกเลิกการตั้งเวลา" button.

A scheduled job is approved, so Sala no longer offers to edit it: the room's
page shows when it will go up and the board shows "Post scheduled". To change
it, the team cancels the schedule in Telegram (`fb_post_job_unschedule`): the
job goes back to `draft`, unchanged, and the draft's own buttons come back, so
it can be posted now or scheduled again without sending it again.

## Sala keeps the schedule, not Facebook

The Graph API can schedule a Page post (`published=false` with
`scheduled_publish_time`), but the English comment can only be added once the
post is live, and Sala would not learn when it went up to mark the room posted
and tell the team. So Sala holds the time and posts through `fb-post` as for
any approved job.

pg_cron runs every five minutes and calls telegram-intake
`{"action":"run_due"}`. `fb_post_jobs_take_due` moves due jobs to `pending` in
one statement (`FOR UPDATE SKIP LOCKED`), so two runs never take the same job;
`fb-post` then claims and posts each as always, and the bot says in the group
"✅ โพสต์ลงเพจตามเวลาแล้ว (ตั้งเวลาโดย <name>)" with the link, and tells the
room's sender as Sala does. A post goes up within five minutes after its time.

`run_due` needs no session, like `review`: pg_cron has none. It can only post
jobs a person scheduled whose time has come, and reveals nothing.

## Limits

- pg_cron is not on the project yet. Deploying this needs the extension
  turned on and the job created once by hand (docs/agents/fb-post.md); without
  it, scheduled posts wait and nothing goes up.
- A job `run_due` moved to `pending` whose post then fails is left `error`,
  like a failed post from Sala, and the group hears it failed. A run that dies
  between the two leaves it `pending`; it is posted from Sala's Retry or by
  calling `fb-post` with its id.
- The slots are fixed in plan.ts (`SCHEDULE_HOURS`). Other times are a code
  change.
