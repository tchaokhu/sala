# Draft Page posts are read, and may be posted, in Telegram

ADR 0020 left a draft Page post on the room's page in Sala, to read and
confirm there. Nut reads rooms in Telegram, where the team sends them, and
expected the draft to come back there: a draft that waits in Sala waits for
him to open his laptop.

## Decision

When a draft is written, the bot sends it to one review chat,
`TELEGRAM_REVIEW_CHAT_ID`: the photos that go with the post (cover first, at
most ten), the Thai post, then the English comment with two buttons, "โพสต์ลงเพจ"
(post to the Page) and "แก้ใน Sala" (a link to the room's page, when
`SALA_APP_URL` is set). The routine that writes the draft sends it
(docs/agents/incoming-rooms.md), and a Member can send it again from the room's
page with "Send to Telegram".

The review chat was first Nut's private chat with the bot. On 2026-12-20 he
moved it to the team group, so the team sees each draft, and chose that anyone
in the group may post it from there. A draft holds no owner details; the "แก้ใน
Sala" link opens only for someone signed in to Sala.

Pressing "โพสต์ลงเพจ" asks once more ("ยืนยัน โพสต์เลย" / "ยกเลิก"). Confirming
is the same approval as Confirm in Sala: it moves the job from `draft` to
`pending` (ADR 0018), calls `fb-post`, replies in the chat with the link, and
tells the team in the group as Sala does.

## What keeps a press honest

- **Only in the review chat.** A press counts only on a message in the chat
  `TELEGRAM_REVIEW_CHAT_ID` names; Telegram sends the chat the button sits in,
  so a forwarded copy or another group cannot post. In a private chat it must
  also be its owner pressing. In a group, anyone in the group may press (Nut's
  choice), bots never, and the reply after posting names who pressed.
- **Only what was read.** Sending keeps a hash of the post, the comment and the
  photos (`fb_post_job_claim_review`). Confirming moves the job only while the
  draft still matches it (`fb_post_job_confirm_reviewed`). A draft edited in
  Sala after it was sent is refused in Telegram; it is posted from Sala, or
  sent again.
- **Once.** The confirm locks the row and needs `draft`, and the buttons are
  removed before anything is posted, so a double press posts once.
- **Its own Org.** The press carries the job id; the confirm checks the job
  belongs to the Org in the webhook's URL, and `fb-post` still refuses any Org
  but the Page's.

## The action without a session

`review` is the bot's third action and the only one a caller without a
session may use: the routine writes drafts from SQL and has none. It can only
send a draft that exists, to the chat the secret names, once
(`tg_review_sent_at`). Sending it again needs a Member's session. It reveals
nothing to the caller.

## Limits

- The bot must be connected again from Sala after this is deployed:
  `setWebhook` now asks Telegram for button presses (`callback_query`).
- Until `TELEGRAM_REVIEW_CHAT_ID` is set nothing is sent and the draft waits in
  Sala as before.
- Telegram fetches the photos from short-lived signed URLs (15 minutes).
- A post or comment longer than one Telegram message (4096 characters) is cut
  in the message and posted whole.

## Alternatives rejected

- **Only Nut may press in the group.** Offered; Nut chose that the whole team
  may post, since they are the ones who brought the room in.
- **Edit the text in Telegram.** A reply-to-edit flow is easy to get wrong in a
  way that posts the wrong text. Edits stay in Sala, where the form is.
- **A database trigger that sends every new draft.** It would need the
  function's address and pg_net inside a migration that also runs on the local
  database, which has neither. The routine already writes the draft and can
  send it in the next statement.

ADR 0022 adds a third choice at the asking step: schedule the post for a day and time.
