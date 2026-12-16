-- Incoming Rooms: rooms the team sends into the Telegram group, waiting for a
-- person to say whether each one becomes a Property. See
-- docs/adr/0020-team-rooms-come-in-through-a-telegram-bot.md.
--
-- The `telegram-intake` Edge Function writes a row for each room a teammate
-- sends (text, links and photos, grouped when they arrive together). A routine
-- reads what came in, fills `parsed` and the match against existing Properties,
-- and moves the row to `to_approve`. A Member then approves it as a new
-- Property, merges it into one that is already here, or closes it. Nothing in
-- this table posts anything by itself: a Page post still goes out only when a
-- Member confirms a draft (below, and ADR 0018).

-- On the live project `properties.source_url` was added by hand and is used by
-- the fb-intake skill (two rows have it). Said here so a fresh database matches
-- the live one; IF NOT EXISTS makes it a no-op there.
ALTER TABLE properties ADD COLUMN IF NOT EXISTS source_url text;

CREATE TABLE incoming_rooms (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  -- received:     the bot has it, nobody has read it yet
  -- needs_chrome: only a Facebook link came, which needs Nut's Chrome to read
  -- to_approve:   read and matched, waiting for a Member
  -- approved:     a Property exists for it, waiting for its Page post
  -- posted:       its Page post is up
  -- closed:       skipped, a duplicate, or merged into a room already posted
  status              text NOT NULL DEFAULT 'received'
                      CHECK (status IN ('received', 'needs_chrome', 'to_approve', 'approved', 'posted', 'closed')),

  -- Where it came from. Telegram ids are 64-bit; a group's is negative.
  tg_chat_id          bigint NOT NULL,
  tg_sender_id        bigint,
  tg_sender_name      text,
  -- The first message of the room, which the bot replies under when it posts.
  tg_first_message_id bigint NOT NULL,
  -- Every message folded into this room. Telegram resends an update it did
  -- not get a 200 for, so a message already here is not added twice.
  tg_message_ids      bigint[] NOT NULL DEFAULT '{}',
  -- Photos sent as one album share this id, and land in one room.
  tg_media_group_id   text,

  text                text NOT NULL DEFAULT '',
  links               text[] NOT NULL DEFAULT '{}',
  -- Storage paths in sala-images, under {org_id}/incoming/{id}/.
  image_paths         text[] NOT NULL DEFAULT '{}',
  last_message_at     timestamptz NOT NULL DEFAULT now(),

  -- What the routine read out of the text (building, room, price, owner...).
  -- Free-form on purpose: it is a suggestion that fills the approve form, not
  -- a record anything else reads.
  parsed              jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The routine's view of whether this room is already a Property.
  match_kind          text CHECK (match_kind IN ('new', 'duplicate', 'maybe')),
  match_property_id   uuid,
  match_note          text,

  -- The Property it became or was merged into.
  property_id         uuid,
  closed_reason       text,
  decided_at          timestamptz,
  -- The Member who decided. Not a foreign key: auth.users is not ours to
  -- reference, and a Member who leaves does not undo what they decided.
  decided_by          uuid,

  post_url            text,
  -- When the bot replied in the group with the post link, so it replies once.
  notified_at         timestamptz,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT incoming_rooms_closed_has_reason
    CHECK (status <> 'closed' OR closed_reason IS NOT NULL),
  CONSTRAINT incoming_rooms_approved_has_property
    CHECK (status NOT IN ('approved', 'posted') OR property_id IS NOT NULL),
  -- Carry org_id (ADR 0013): a room can only point at its own Org's Property.
  -- SET NULL on the id column alone, so deleting the Property keeps the record
  -- of what was sent.
  CONSTRAINT incoming_rooms_match_property_fkey
    FOREIGN KEY (match_property_id, org_id) REFERENCES properties (id, org_id)
    ON DELETE SET NULL (match_property_id),
  CONSTRAINT incoming_rooms_property_fkey
    FOREIGN KEY (property_id, org_id) REFERENCES properties (id, org_id)
    ON DELETE SET NULL (property_id)
);

-- The board reads one Org's rooms, newest first.
CREATE INDEX incoming_rooms_org_idx ON incoming_rooms (org_id, status, last_message_at DESC);
-- The bot looks for the sender's open room in the last few minutes.
CREATE INDEX incoming_rooms_sender_idx ON incoming_rooms (org_id, tg_chat_id, tg_sender_id, last_message_at DESC);
CREATE INDEX incoming_rooms_property_idx ON incoming_rooms (property_id) WHERE property_id IS NOT NULL;
CREATE INDEX incoming_rooms_match_property_idx ON incoming_rooms (match_property_id) WHERE match_property_id IS NOT NULL;

CREATE TRIGGER touch_incoming_rooms BEFORE UPDATE ON incoming_rooms
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

ALTER TABLE incoming_rooms ENABLE ROW LEVEL SECURITY;

CREATE POLICY incoming_rooms_member_select ON incoming_rooms FOR SELECT TO authenticated
  USING ((SELECT is_member(org_id)));
CREATE POLICY incoming_rooms_member_insert ON incoming_rooms FOR INSERT TO authenticated
  WITH CHECK ((SELECT is_member(org_id)));
CREATE POLICY incoming_rooms_member_update ON incoming_rooms FOR UPDATE TO authenticated
  USING ((SELECT is_member(org_id)))
  WITH CHECK ((SELECT is_member(org_id)));
CREATE POLICY incoming_rooms_member_delete ON incoming_rooms FOR DELETE TO authenticated
  USING ((SELECT is_member(org_id)));

REVOKE ALL ON incoming_rooms FROM anon;

-- Fold one Telegram message into the room it belongs to, or start a room.
--
-- One call, under a lock per sender, so two messages that arrive together
-- cannot both decide they are the first of a new room. A message lands in:
--   1. the room that already holds it (Telegram resent it): nothing changes;
--   2. the room of the album it is part of;
--   3. the same sender's open room from the last 10 minutes, unless this
--      message carries a link and that room already has a different one, which
--      means a second room;
--   4. otherwise a new room.
-- p_link_only marks a message that is a Facebook link and nothing else: a room
-- that is only that waits for Chrome; anything more and it can be read here.
--
-- Called only by the Edge Function with the service role (ADR 0020).
CREATE FUNCTION incoming_room_take_message(
  p_org         uuid,
  p_chat        bigint,
  p_sender      bigint,
  p_sender_name text,
  p_message_id  bigint,
  p_media_group text,
  p_text        text,
  p_links       text[],
  p_link_only   boolean
) RETURNS TABLE (room_id uuid, created boolean, repeated boolean)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_room incoming_rooms%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_chat || ':' || coalesce(p_sender, 0), 0));

  SELECT * INTO v_room FROM incoming_rooms
   WHERE org_id = p_org AND tg_chat_id = p_chat AND p_message_id = ANY (tg_message_ids)
   LIMIT 1;
  IF FOUND THEN
    RETURN QUERY SELECT v_room.id, false, true;
    RETURN;
  END IF;

  v_room := NULL;
  IF p_media_group IS NOT NULL THEN
    SELECT * INTO v_room FROM incoming_rooms
     WHERE org_id = p_org AND tg_chat_id = p_chat AND tg_media_group_id = p_media_group
     ORDER BY created_at DESC LIMIT 1;
  END IF;

  IF v_room.id IS NULL THEN
    SELECT * INTO v_room FROM incoming_rooms
     WHERE org_id = p_org AND tg_chat_id = p_chat
       AND tg_sender_id IS NOT DISTINCT FROM p_sender
       AND status IN ('received', 'needs_chrome')
       AND last_message_at > now() - interval '10 minutes'
     ORDER BY last_message_at DESC LIMIT 1;
    IF v_room.id IS NOT NULL
       AND cardinality(coalesce(p_links, '{}')) > 0
       AND cardinality(v_room.links) > 0
       AND NOT (p_links && v_room.links) THEN
      v_room := NULL;
    END IF;
  END IF;

  IF v_room.id IS NULL THEN
    INSERT INTO incoming_rooms (
      org_id, status, tg_chat_id, tg_sender_id, tg_sender_name,
      tg_first_message_id, tg_message_ids, tg_media_group_id, text, links
    ) VALUES (
      p_org, CASE WHEN p_link_only THEN 'needs_chrome' ELSE 'received' END,
      p_chat, p_sender, p_sender_name,
      p_message_id, ARRAY[p_message_id], p_media_group,
      coalesce(btrim(p_text), ''), coalesce(p_links, '{}')
    )
    RETURNING id INTO v_room.id;
    RETURN QUERY SELECT v_room.id, true, false;
    RETURN;
  END IF;

  UPDATE incoming_rooms r
     SET tg_message_ids   = r.tg_message_ids || p_message_id,
         tg_media_group_id = coalesce(r.tg_media_group_id, p_media_group),
         text = CASE
                  WHEN coalesce(btrim(p_text), '') = '' THEN r.text
                  WHEN r.text = '' THEN btrim(p_text)
                  ELSE r.text || E'\n\n' || btrim(p_text)
                END,
         links = ARRAY(SELECT DISTINCT unnest(r.links || coalesce(p_links, '{}'))),
         status = CASE WHEN r.status = 'needs_chrome' AND NOT p_link_only THEN 'received' ELSE r.status END,
         last_message_at = now()
   WHERE r.id = v_room.id;
  RETURN QUERY SELECT v_room.id, false, false;
END;
$$;

REVOKE ALL ON FUNCTION incoming_room_take_message(uuid, bigint, bigint, text, bigint, text, text, text[], boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION incoming_room_take_message(uuid, bigint, bigint, text, bigint, text, text, text[], boolean)
  TO service_role;

-- Add a stored photo to a room, once, up to the 20 a Property can hold. A
-- photo means the room can be read without Chrome. Returns false when the room
-- is already full, so the function can delete the file it just stored.
CREATE FUNCTION incoming_room_add_photo(p_room uuid, p_path text) RETURNS boolean
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE incoming_rooms
     SET image_paths = image_paths || p_path,
         status = CASE WHEN status = 'needs_chrome' THEN 'received' ELSE status END,
         last_message_at = now()
   WHERE id = p_room
     AND NOT (p_path = ANY (image_paths))
     AND cardinality(image_paths) < 20;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION incoming_room_add_photo(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION incoming_room_add_photo(uuid, text) TO service_role;

-- Drafts. A routine writes the post as a `draft` job; nothing publishes a
-- draft. A Member reading it in Sala and pressing Confirm moves it to
-- `pending`, which is the approval ADR 0018 describes. The one-open-per-room
-- index now counts a draft too, so a room never has two drafts or a draft
-- beside a post in flight.
ALTER TABLE fb_post_jobs DROP CONSTRAINT fb_post_jobs_status_check;
ALTER TABLE fb_post_jobs ADD CONSTRAINT fb_post_jobs_status_check
  CHECK (status IN ('draft', 'pending', 'running', 'done', 'error'));
ALTER TABLE fb_post_jobs ALTER COLUMN status SET DEFAULT 'pending';

DROP INDEX fb_post_jobs_one_open_per_property;
CREATE UNIQUE INDEX fb_post_jobs_one_open_per_property
  ON fb_post_jobs (property_id) WHERE status IN ('draft', 'pending', 'running');

-- When a Property's post goes up, the room it came from is posted too, with
-- the link the bot will reply with. Written here rather than in the Edge
-- Function so it holds whoever finishes the job.
CREATE FUNCTION incoming_rooms_mark_posted() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE incoming_rooms
     SET status = 'posted', post_url = NEW.post_url
   WHERE org_id = NEW.org_id
     AND property_id = NEW.property_id
     AND status = 'approved';
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION incoming_rooms_mark_posted() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER fb_post_jobs_mark_incoming_posted
  AFTER UPDATE OF status ON fb_post_jobs
  FOR EACH ROW
  WHEN (NEW.status = 'done' AND OLD.status IS DISTINCT FROM 'done')
  EXECUTE FUNCTION incoming_rooms_mark_posted();
