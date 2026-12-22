-- A draft Page post can be edited from Telegram (ADR 0023). "แก้ไข" under the
-- draft asks which part, the bot answers with the current text to copy, and a
-- reply to that message with the new text replaces it. The draft is then sent
-- again, and the buttons under the old copy are taken off.
--
-- What is posted is still what the group last read: the old copy's buttons
-- are removed when the new one is sent, a press on a copy that is not the
-- newest is refused (index.ts, by tg_review_message_id), and the hash check
-- from 0028 still holds.

ALTER TABLE fb_post_jobs
  -- The newest copy of the draft in Telegram: the comment message, which
  -- carries the buttons. Set each time the bot sends the draft.
  ADD COLUMN tg_review_chat_id      bigint,
  ADD COLUMN tg_review_message_id   bigint,
  -- The bot's open "reply to this with the new text" message, and which part
  -- it is for. One at a time per draft: a newer press replaces it, and a reply
  -- uses it up.
  ADD COLUMN tg_edit_chat_id        bigint,
  ADD COLUMN tg_edit_message_id     bigint,
  ADD COLUMN tg_edit_field          text CHECK (tg_edit_field IN ('message', 'comment')),
  ADD COLUMN tg_edit_asked_at       timestamptz,
  ADD CONSTRAINT fb_post_jobs_edit_prompt_whole
    CHECK ((tg_edit_message_id IS NULL) = (tg_edit_chat_id IS NULL)
       AND (tg_edit_message_id IS NULL) = (tg_edit_field IS NULL)
       AND (tg_edit_message_id IS NULL) = (tg_edit_asked_at IS NULL));

-- A reply is matched to its prompt by the message it answers.
CREATE UNIQUE INDEX fb_post_jobs_edit_prompt_idx
  ON fb_post_jobs (tg_edit_chat_id, tg_edit_message_id) WHERE tg_edit_message_id IS NOT NULL;

-- A reply to a prompt: use the prompt up and change that part of the draft,
-- while it is still a draft. Answers
--   'edited'  the draft now says the new text
--   'gone'    the draft is posted, scheduled or removed (job_id set), or the
--             message answered is no prompt of this Org's (job_id null)
--   'stale'   the prompt is older than a day
--   'empty'   no text, or more than Facebook takes; the prompt stays, to reply again
CREATE FUNCTION fb_post_job_edit_from_review(p_org uuid, p_chat bigint, p_prompt bigint, p_text text)
RETURNS TABLE (outcome text, job_id uuid, field text)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  j fb_post_jobs%ROWTYPE;
  t text := btrim(coalesce(p_text, ''));
BEGIN
  SELECT * INTO j FROM fb_post_jobs
   WHERE tg_edit_chat_id = p_chat AND tg_edit_message_id = p_prompt AND org_id = p_org
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  IF t = '' OR (j.tg_edit_field = 'message' AND length(t) > 60000) OR (j.tg_edit_field = 'comment' AND length(t) > 8000) THEN
    RETURN QUERY SELECT 'empty'::text, j.id, j.tg_edit_field;
    RETURN;
  END IF;

  UPDATE fb_post_jobs
     SET tg_edit_chat_id = NULL, tg_edit_message_id = NULL, tg_edit_field = NULL, tg_edit_asked_at = NULL
   WHERE id = j.id;

  IF j.status <> 'draft' THEN
    RETURN QUERY SELECT 'gone'::text, j.id, j.tg_edit_field;
    RETURN;
  END IF;
  IF j.tg_edit_asked_at < now() - interval '1 day' THEN
    RETURN QUERY SELECT 'stale'::text, j.id, j.tg_edit_field;
    RETURN;
  END IF;

  IF j.tg_edit_field = 'message' THEN
    UPDATE fb_post_jobs SET message = t WHERE id = j.id;
  ELSE
    UPDATE fb_post_jobs SET comment = t WHERE id = j.id;
  END IF;
  RETURN QUERY SELECT 'edited'::text, j.id, j.tg_edit_field;
END;
$$;

REVOKE ALL ON FUNCTION fb_post_job_edit_from_review(uuid, bigint, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fb_post_job_edit_from_review(uuid, bigint, bigint, text) TO service_role;
