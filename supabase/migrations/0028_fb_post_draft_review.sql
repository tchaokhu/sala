-- A draft Page post can be sent to Nut in Telegram to read, and posted from
-- there with a button (ADR 0021). Two columns remember what was sent, and two
-- functions, for the bot only, send and confirm it.
--
-- What Nut reads in Telegram is what goes up. The bot keeps a hash of the
-- post, the comment and the photos it sent, and confirming checks the draft
-- still matches it. A draft edited in Sala after it was sent can no longer be
-- posted from the old Telegram message; it is posted from Sala, or sent again.

ALTER TABLE fb_post_jobs
  ADD COLUMN tg_review_sent_at timestamptz,
  ADD COLUMN tg_review_hash    text;

-- The hash of what a draft says now. Kept in one place so the send and the
-- confirm can never disagree on it.
CREATE FUNCTION fb_post_job_review_hash(p_message text, p_comment text, p_paths text[])
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT md5(coalesce(p_message, '') || E'\x1f' || coalesce(p_comment, '') || E'\x1f' ||
             array_to_string(coalesce(p_paths, '{}'::text[]), E'\x1e'))
$$;

-- Claim a draft for sending. Without p_resend a draft is claimed once, so a
-- routine calling twice sends once; p_resend (a Member's press in Sala, the
-- function checks the Membership) sends it again. Answers the draft only when
-- it was claimed.
CREATE FUNCTION fb_post_job_claim_review(p_job uuid, p_resend boolean)
RETURNS TABLE (id uuid, org_id uuid, property_id uuid, message text, comment text, image_paths text[])
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE fb_post_jobs j
     SET tg_review_sent_at = now(),
         tg_review_hash = fb_post_job_review_hash(j.message, j.comment, j.image_paths)
   WHERE j.id = p_job
     AND j.status = 'draft'
     AND (p_resend OR j.tg_review_sent_at IS NULL)
  RETURNING j.id, j.org_id, j.property_id, j.message, j.comment, j.image_paths;
END;
$$;

-- Undo a claim whose message never reached Telegram, so the next call sends it.
CREATE FUNCTION fb_post_job_release_review(p_job uuid)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  UPDATE fb_post_jobs SET tg_review_sent_at = NULL, tg_review_hash = NULL
   WHERE id = p_job AND status = 'draft'
$$;

-- Nut's press of "post" in Telegram: the same move from draft to pending as
-- Confirm in Sala (0027, ADR 0018), allowed only while the draft is exactly
-- what was sent. Answers the job when it moved, and why not when it did not:
-- 'gone' (posted, removed or another Org's) or 'changed' (edited since).
CREATE FUNCTION fb_post_job_confirm_reviewed(p_job uuid, p_org uuid)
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
  UPDATE fb_post_jobs SET status = 'pending' WHERE fb_post_jobs.id = p_job;
  RETURN QUERY SELECT 'confirmed'::text, j.property_id;
END;
$$;

-- The bot's, and nobody else's: a Member confirms in Sala through RLS (0025).
REVOKE ALL ON FUNCTION fb_post_job_review_hash(text, text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fb_post_job_claim_review(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fb_post_job_release_review(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fb_post_job_confirm_reviewed(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fb_post_job_review_hash(text, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION fb_post_job_claim_review(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION fb_post_job_release_review(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION fb_post_job_confirm_reviewed(uuid, uuid) TO service_role;
