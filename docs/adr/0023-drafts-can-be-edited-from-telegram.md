# Drafts can be edited from Telegram

ADR 0021 sends a draft Page post to the team group with its buttons, and a
draft edited in Sala afterwards can no longer be posted from that copy. Fixing a
typo meant opening Sala. On 2026-12-22 Nut asked for an edit button in the
group itself.

## Decision

The first row under the draft becomes "โพสต์ลงเพจ" / "✏️ แก้ไข". "แก้ไข" swaps
the buttons for "แก้โพสต์ไทย" / "แก้คอมเมนต์อังกฤษ" / "« ย้อนกลับ". Choosing a
part makes the bot answer under the draft with that part's current text in a
`<pre>` box, which Telegram copies with a tap, and a force-reply asking for the
whole new text as a reply to that message. Anyone who may press the draft's
buttons (ADR 0021) may edit it.

A reply counts only when it answers the draft's newest prompt, in the review
chat, from a person. The prompt is kept on the job (`tg_edit_*`, 0030), one at a
time: a newer press replaces it, and a reply uses it up.
`fb_post_job_edit_from_review` changes that part while the job is still a
`draft` and the prompt is under a day old; an empty reply, or one longer than
Facebook takes, leaves the prompt open to try again. Any other reply to a bot
message is handled as before, so a room sent as a reply still reaches the
board.

After an edit the bot says who changed what and sends the draft again (photos,
post, comment with buttons), with a fresh review hash.

## Only the newest copy posts

Each send of a draft records its comment message (`tg_review_chat_id`,
`tg_review_message_id`). The send that follows takes the buttons off the copy
before it, and a press on any copy that is not the newest is refused with
"ร่างนี้มีฉบับใหม่กว่าแล้ว". This covers a resend from Sala too. The hash
check from 0028 still holds underneath: between the edit and the new copy,
every copy reads as changed. Whatever is posted is the job as it stands, so a
stale text is never what goes up.

Drafts sent before 0030 have no recorded copy, so their buttons work as they
did until they are sent again.

## Not done

Photos are not edited from Telegram: changing which photos go up, or their
order, stays in Sala. A scheduled post is not edited here either; it is
unscheduled first (ADR 0022), which returns it to a draft.
