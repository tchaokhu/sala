# Claude drafts clear new rooms without waiting for approval

Until now a room the team sent waited twice before its Page post could be
written: a bare Facebook link waited for Nut's Chrome to read it, and every
room waited for a Member to approve it in Sala. On 2026-12-22 Nut asked for a
Facebook link to be read straight away and the post drafted without his
approval. Posting itself still waits for a press in the team group (ADR 0021,
0022).

## A public Facebook post is read from the cloud

When a message is only a Facebook link, telegram-intake asks Facebook for the
link once, without signing in, following share-link redirects only while they
stay on Facebook. A post in a public group comes back with its own address and
text in the page's `og:` tags; a closed group's post comes back as the sign-in
page. A public post becomes a `received` room, which Claude reads at once in the
cloud browser (also without signing in; on 2026-12-22 that showed the whole
text and all 14 photos of a public group post). A closed one stays
`needs_chrome`, as before. The bot says which in the group. Any failure of the
check counts as closed, so nothing gets worse than today.

## Claude adds a clear new room itself

The routine that reads rooms now adds the Property itself when the room is
plainly new and complete: no match in Sala, a known or clearly named Building,
a price, a size, bedrooms, and three or more photos. It marks the room
`approved` with `decided_by` empty, which the board shows as "Added by Claude",
then makes the cover and the draft and sends it to the group. Anything less
clear (a possible duplicate, a missing price, few photos) goes to `to_approve`
for a Member, as before.

## Not changed

- Nothing reaches the Page without a person pressing the button in the group.
- A scheduled routine never uses Nut's Chrome and never signs in anywhere, so a
  closed group's post still waits for Chrome or for the team's details.
- The routine still never closes a room.

## What it needs

A routine that runs often enough to feel immediate, for example every 30
minutes in the day. It is set up by Claude in the channel, not in this repo.
