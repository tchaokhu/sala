-- A draft Page post can be scheduled from Telegram instead of posted at once
-- (ADR 0022). The post goes into the Page's own scheduled posts, so it shows in
-- Meta Business Suite and Meta publishes it at the time. Sala keeps the job as
-- `scheduled` until then, and adds the English comment once the post is live.
--
--   draft -> pending (with scheduled_at) -> running -> scheduled -> running -> done
--   (the schedule press)                  (fb-post puts it in Meta's schedule)
--                                                     (fb-post "finish": live, comment added)

ALTER TABLE fb_post_jobs DROP CONSTRAINT fb_post_jobs_status_check;
ALTER TABLE fb_post_jobs ADD CONSTRAINT fb_post_jobs_status_check
  CHECK (status IN ('draft', 'scheduled', 'pending', 'running', 'done', 'error'));

ALTER TABLE fb_post_jobs
  -- When Meta is to publish it. Moved when someone moves it in Meta Business Suite.
  ADD COLUMN scheduled_at   timestamptz,
  -- Who scheduled it, as Telegram names them, and the draft message to answer under.
  ADD COLUMN scheduled_by   text,
  ADD COLUMN tg_reply_chat_id    bigint,
  ADD COLUMN tg_reply_message_id bigint,
  -- A scheduled job is one Meta holds: it has a time and Meta's post id.
  ADD CONSTRAINT fb_post_jobs_scheduled_in_meta
    CHECK (status <> 'scheduled' OR (scheduled_at IS NOT NULL AND fb_post_id IS NOT NULL));

-- A scheduled post is still the room's one open post.
DROP INDEX fb_post_jobs_one_open_per_property;
CREATE UNIQUE INDEX fb_post_jobs_one_open_per_property
  ON fb_post_jobs (property_id) WHERE status IN ('draft', 'scheduled', 'pending', 'running');

-- The run that finishes scheduled posts reads only those.
CREATE INDEX fb_post_jobs_scheduled_idx ON fb_post_jobs (scheduled_at) WHERE status = 'scheduled';

-- A press of "schedule" in Telegram: the same approval as posting now
-- (fb_post_job_confirm_reviewed, 0028), with a time. Allowed only while the
-- draft is exactly what was sent, and only for a time Meta takes: at least
-- ten minutes ahead. Answers 'gone', 'changed', 'past' or 'scheduled'; on
-- 'scheduled' the job is pending, for fb-post to hand to Meta.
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
  IF p_at IS NULL OR p_at < now() + interval '10 minutes' OR p_at > now() + interval '30 days' THEN
    RETURN QUERY SELECT 'past'::text, j.property_id;
    RETURN;
  END IF;
  UPDATE fb_post_jobs
     SET status = 'pending', scheduled_at = p_at, scheduled_by = left(p_by, 100),
         tg_reply_chat_id = p_chat, tg_reply_message_id = p_message
   WHERE fb_post_jobs.id = p_job;
  RETURN QUERY SELECT 'scheduled'::text, j.property_id;
END;
$$;

REVOKE ALL ON FUNCTION fb_post_job_schedule_reviewed(uuid, uuid, timestamptz, text, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fb_post_job_schedule_reviewed(uuid, uuid, timestamptz, text, bigint, bigint) TO service_role;

-- What finishes them: every five minutes, pg_cron asks telegram-intake to look
-- at the scheduled posts ({"action":"run_due"}). That needs pg_cron and
-- pg_net, which the local database does not have, so it is set up once on the
-- project by hand, as docs/agents/fb-post.md says, and not here.
