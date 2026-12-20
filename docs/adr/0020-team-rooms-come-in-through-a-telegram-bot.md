# Team rooms come in through a Telegram bot, and a Member decides each one

The Cozy Keys finds most rooms through people on the team who see them in
groups, from owners, or walking past. Until now each one reached Nut as a
chat message, and he typed it into Sala himself, or ran the fb-intake skill in
his own Chrome. Rooms waited for his laptop, and nobody on the team could see
what had become of the room they sent.

## Decision

The team sends rooms into one Telegram group. A bot there passes every message
to the `telegram-intake` Edge Function (`supabase/functions/telegram-intake/`),
which files it as an **Incoming Room** (0027): the text, any links, and the
photos, stored under `{org_id}/incoming/{room}/` in `sala-images`. Messages
from one sender within ten minutes, or one album, fold into one room; a
different link starts another.

Nothing about an Incoming Room is a Property until a Member says so on the
"Incoming rooms" page in Sala: approve it as a new Property, merge it into one
already here, or close it with a reason. A routine reads what came in, fills in
what it can (building, room, price, owner) and says whether it matches a
Property, so the Member mostly checks rather than types
(docs/agents/incoming-rooms.md).

A Page post still needs a Member's yes. The routine writes the post as a
`draft` row in `fb_post_jobs`, which nothing publishes. Pressing Confirm in Sala
moves it to `pending`, which is the approval ADR 0018 already describes, and
calls `fb-post`. When the post is up a trigger marks the room `posted`, and the
bot replies under the first message of the room with the link.

## Why the bot holds the service role key

Telegram holds no Supabase session, so filing a room and writing its photos
under the Org's prefix cannot borrow one. This is the fifth write outside a
Server Action (CLAUDE.md), bounded like the others: named by exact path in
`tests/no-service-role-leak.test.ts`, Deno code the Next app cannot import, and
limited by rule to Incoming Rooms, their photos and replies in the group.

A webhook call is accepted only with Telegram's secret header, set to an HMAC
of the Org id keyed with the bot token. Nothing else has to be stored, nobody
without the token can make it, and the Org in the URL cannot be swapped for
another. Two writes the function exposes, `incoming_room_take_message` and
`incoming_room_add_photo`, are executable by the service role only.

The function's two actions, "connect" (point the bot at Sala) and "notify"
(reply with the post link), are called from Server Actions with the Member's
own session, and check the Membership again on that session: connect needs
an Org admin.

## Limits

- The bot acts in one group, `TELEGRAM_GROUP_ID`. Until that secret is set it
  only answers `/start` with the chat's id, so the group can be found.
  Draft Page posts go to a second chat, Nut's own (ADR 0021).
- Privacy mode must be off in BotFather, or the bot sees only commands.
- Telegram lets a bot download files up to 20 MB; Storage takes 5 MB. A larger
  photo is skipped, and the room is still filed.
- A bare Facebook link cannot be read from the cloud (ADR 0018: the Groups API
  is closed). Such a room waits for Chrome, and the bot asks the sender for the
  details and photos instead.

## Alternatives rejected

- **LINE Official Account.** Nut picked Telegram: groups with bots are free,
  the bot sees every message, and replies under a message are native.
- **A Route Handler in the Next app.** It would put the bot token in Vercel
  next to every other request, and Vercel's functions are what ADR 0018 already
  chose not to hand a third-party credential to.
- **Create the Property straight from the message.** A room typed by a
  teammate is a claim, not a record; half of them are already in Sala. A Member
  deciding is the point.
