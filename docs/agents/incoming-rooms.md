# Reading Incoming Rooms

How a routine prepares the rooms the team sends in (ADR 0020). Since ADR 0024
it takes a clear new room all the way to a draft Page post without waiting for
a Member: it adds the Property, makes the cover, writes the post and sends it to
the team group. It never closes a room and never publishes a post: the post
goes up only when someone presses its button in the group.

## Each run

1. Read the rooms waiting to be read. A room whose only content is a Facebook
   link is here too when the bot found the post open to the public (ADR 0024);
   read that post in the cloud browser, without signing in, and take its text
   and photos as if the team had sent them. Import the photos with
   `photo_jobs` and `import-photos` (the fb-intake skill, step 4.3). If the
   page asks to sign in after all, put the room back in `needs_chrome`.

   ```sql
   select id, text, links, image_paths, tg_sender_name, created_at
     from incoming_rooms
    where org_id = '<org id>' and status = 'received'
    order by created_at
    limit 20;
   ```

2. For each, fill `parsed` with what the text says, and only that. Keys the
   approve form reads (all optional): `building_name`, `room_number`, `floor`,
   `area_sqm`, `bedrooms`, `bathrooms`, `price_monthly`, `property_type`
   (`condo`, `house`, `townhome`), `owner_name`, `owner_phone`,
   `owner_line`, `description` (a clean Thai description of the room).

3. Look for the same room among the Org's Properties: same Building and room
   number, or the same owner phone and a close price, or the same link in
   `properties.source_url`. Set `match_kind`:
   - `new`: nothing like it;
   - `duplicate`: it is that Property (`match_property_id`);
   - `maybe`: close enough that a person should look (`match_property_id`,
     and `match_note` saying what matched).

4. Decide who takes it from here.

   Claude adds it itself (ADR 0024) only when all of these hold:
   - `match_kind = 'new'`;
   - the Building is in Sala, or its name is clear enough to add one (with no
     invented facilities or nearby places);
   - the price, the size and the bedrooms are in what was sent;
   - there are at least three photos of the room.

   Then add the Property with the same fields the approve form fills (title,
   Building, price, size, bed and bath, floor, owner, photos copied from the
   room, `source_url` the first link), and mark the room decided by nobody,
   which the board shows as "Added by Claude":

   ```sql
   update incoming_rooms
      set parsed = '<json>'::jsonb, match_kind = 'new', status = 'approved',
          property_id = '<property id>', decided_at = now(), decided_by = null
    where id = '<room id>' and status in ('received', 'to_approve');
   ```

   Go straight on to the cover (cozy-keys-room-cover, steps 2 to 5, without
   waiting for a "ยืนยัน") and the draft below.

   Otherwise it waits for a Member: `status = 'to_approve'`.

   ```sql
   update incoming_rooms
      set parsed = '<json>'::jsonb, match_kind = 'new',
          match_property_id = null, match_note = null, status = 'to_approve'
    where id = '<room id>' and status = 'received';
   ```

Rooms in `needs_chrome` are only a Facebook link to a post that does not open
without signing in, usually a closed group. A scheduled routine cannot use
Chrome, so they wait for the fb-intake skill in a session where Nut's Chrome is
on, or for the team to send the details and photos.

## Drafting the Page post

For each room in `status = 'approved'`, approved by a Member or added by
Claude, whose Property has no open job, write the post as a draft. `image_paths` are entries of the
Property's `images`, cover first, at most ten.

```sql
insert into fb_post_jobs (org_id, property_id, message, comment, image_paths, status)
values ('<org id>', '<property id>', '<Thai post>', '<English comment>',
        array[...], 'draft');
```

A draft is never published by the routine. It shows on the room's page in
Sala, where a Member can edit the text and press Confirm, which publishes it
through `fb-post` (docs/agents/fb-post.md). The bot then replies in the group
with the link.

Then send the draft to Telegram to be read (ADR 0021), with the id the insert
returned. It goes to the review chat only (`TELEGRAM_REVIEW_CHAT_ID`), and a
second call for the same draft sends nothing:

```sql
select net.http_post(
  url     := 'https://<project-ref>.supabase.co/functions/v1/telegram-intake',
  body    := jsonb_build_object('action', 'review', 'job_id', '<job id>'),
  headers := '{"Content-Type":"application/json"}'::jsonb
);
```

The review chat is the team group: anyone there can post it with the buttons
under it, now or at a time they pick (ADR 0022), or a Member can edit it in Sala. A 409 answer means no review chat is set yet: the draft is still on the
room's page.
