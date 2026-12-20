-- A draft Page post can be scheduled from Telegram instead of posted at once
-- (ADR 0022). Sala keeps the schedule, not Facebook: a post Facebook schedules
-- cannot take its English comment until it is live, and Sala would not learn
-- when it went up. A scheduled job is an approved post with a time; at that
-- time it becomes `pending` and goes out through fb-post as any other.

ALTER TABLE fb_post_jobs DROP CONSTRAINT fb_post_jobs_status_check;
ALTER TABLE fb_post_jobs ADD CONSTRAINT fb_post_jobs_status_check
  CHECK (status IN ('draft', 'scheduled', 'pending', 'running', 'done', 'error'));

ALTER TABLE fb_post_jobs
  ADD COLUMN scheduled_at   timestamptz,
  -- Who scheduled it, as Telegram names them, and where to say it went up.
  ADD COLUMN scheduled_by   text,
  ADD COLUMN tg_reply_chat_id    bigint,
  ADD COLUMN tg_reply_message_id bigint,
  ADD CONSTRAINT fb_post_jobs_scheduled_has_time
    CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL);

-- A scheduled post is still the room's one open post.
DROP INDEX fb_post_jobs_one_open_per_property;
CREATE UNIQUE INDEX fb_post_jobs_one_open_per_property
  ON fb_post_jobs (property_id) WHERE status IN ('draft', 'scheduled', 'pending', 'running');

-- The run that posts what is due reads only scheduled rows, by time.
CREATE INDEX fb_post_jobs_due_idx ON fb_post_jobs (scheduled_at) WHERE status = 'scheduled';

-- A press of "schedule" in Telegram: the same approval as posting now
-- (fb_post_job_confirm_reviewed, 0028), with a time. Allowed only while the
-- draft is exactly what was sent, and only for a time ahead.
CREATE FUNCTION fb_post_job_schedule_reviewed(
  p_job uuid, p_org uuid, p_at timestamptz, p_by text, p_chat bigint, p_message bigint
)
RETURNS TABLE (outcome text, property_id uuid)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  j fb_post_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM fb_post_jobs WHERE fb_post_jobs.id = p_job AND fb_post_jobs.org_id = p_org FOR UPDATE;
  IF NOT FOUND OR j.status <> 'draft' THEN
    RETURN QUERY SELECT 'gone'::text, j.property_id;
    RETURN;
  END IF;
  IF j.tg_review_hash IS NULL
     OR j.tg_review_hash <> fb_post_job_review_hash(j.message, j.comment, j.image_paths) THEN
    RETURN QUERY SELECT 'changed'::text, j.property_id;
    RETURN;
  END IF;
  IF p_at IS NULL OR p_at <= now() THEN
    RETURN QUERY SELECT 'past'::text, j.property_id;
    RETURN;
  END IF;
  UPDATE fb_post_jobs
     SET status = 'scheduled', scheduled_at = p_at, scheduled_by = left(p_by, 100),
         tg_reply_chat_id = p_chat, tg_reply_message_id = p_message
   WHERE fb_post_jobs.id = p_job;
  RETURN QUERY SELECT 'scheduled'::text, j.property_id;
END;
$$;

-- Take a scheduled post back to a draft, unchanged, so the buttons under the
-- draft in Telegram work again. Answers where that draft message is, and no
-- row when the post was not scheduled (already posted, or taken back).
CREATE FUNCTION fb_post_job_unschedule(p_job uuid, p_org uuid)
RETURNS TABLE (tg_reply_chat_id bigint, tg_reply_message_id bigint)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  j fb_post_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM fb_post_jobs
   WHERE fb_post_jobs.id = p_job AND fb_post_jobs.org_id = p_org AND fb_post_jobs.status = 'scheduled'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE fb_post_jobs
     SET status = 'draft', scheduled_at = NULL, scheduled_by = NULL,
         tg_reply_chat_id = NULL, tg_reply_message_id = NULL
   WHERE fb_post_jobs.id = p_job;
  RETURN QUERY SELECT j.tg_reply_chat_id, j.tg_reply_message_id;
END;
$$;

-- The posts whose time has come, moved to pending in one statement so two
-- runs never take the same one. fb-post then claims each as it always does.
CREATE FUNCTION fb_post_jobs_take_due(p_limit integer DEFAULT 10)
RETURNS TABLE (id uuid, org_id uuid, property_id uuid, scheduled_by text,
               tg_reply_chat_id bigint, tg_reply_message_id bigint)
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE fb_post_jobs j
     SET status = 'pending'
   WHERE j.id IN (
     SELECT d.id FROM fb_post_jobs d
      WHERE d.status = 'scheduled' AND d.scheduled_at <= now()
      ORDER BY d.scheduled_at
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
  RETURNING j.id, j.org_id, j.property_id, j.scheduled_by, j.tg_reply_chat_id, j.tg_reply_message_id;
END;
$$;

REVOKE ALL ON FUNCTION fb_post_job_schedule_reviewed(uuid, uuid, timestamptz, text, bigint, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fb_post_job_unschedule(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fb_post_jobs_take_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fb_post_job_schedule_reviewed(uuid, uuid, timestamptz, text, bigint, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION fb_post_job_unschedule(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION fb_post_jobs_take_due(integer) TO service_role;

-- What runs it: every five minutes, pg_cron asks telegram-intake to post what
-- is due ({"action":"run_due"}). That needs pg_cron and pg_net, which the
-- local database does not have, so it is set up once on the project by hand,
-- as docs/agents/fb-post.md says, and not here.
