-- Facebook Page posts, queued as rows and published by the `fb-post` Edge
-- Function through the Graph API. See docs/adr/0018-page-posts-go-out-through-an-edge-function.md.
--
-- A row is an approved post: the Thai text, the English text that goes up as
-- the first comment, and the photos in the order they should appear. Inserting
-- one is the decision to publish; the function only carries it out. It claims a
-- row by moving it from `pending` to `running` in one UPDATE, so two calls for
-- the same row cannot post twice.
--
-- On the live project a table of this name was created by hand on 2026-10-25,
-- outside this sequence and without org_id, so it failed every rule in 0001.
-- It never held a row. The block below drops that table only while it still
-- has that hand-made shape and is empty, and refuses otherwise, so re-running
-- this file can never discard a real job.

DO $$
BEGIN
  IF to_regclass('public.fb_post_jobs') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'fb_post_jobs' AND column_name = 'org_id'
    ) THEN
      RAISE EXCEPTION 'fb_post_jobs already has org_id; 0025 has been applied';
    END IF;
    IF EXISTS (SELECT 1 FROM public.fb_post_jobs) THEN
      RAISE EXCEPTION 'the hand-made fb_post_jobs has rows; move them before applying 0025';
    END IF;
    DROP TABLE public.fb_post_jobs;
  END IF;
END $$;

CREATE TABLE fb_post_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  -- Carries org_id (ADR 0013): a job can only name a Property in its own Org.
  property_id  uuid NOT NULL,
  -- The post body, already approved. The function sends it as written.
  message      text NOT NULL CHECK (length(btrim(message)) > 0),
  -- The English version, added as the post's first comment. Optional.
  comment      text,
  -- Storage paths from properties.images, cover first. The function drops any
  -- path the Property does not list and keeps the first ten (the Page limit
  -- for one post).
  image_paths  text[] NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'running', 'done', 'error')),
  -- Set the moment the Page accepts the post, before anything after it can
  -- fail. A row in `error` with this set is a post that is live on Facebook:
  -- queueing it again would post it twice.
  fb_post_id   text,
  post_url     text,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  done_at      timestamptz,
  CONSTRAINT fb_post_jobs_property_id_fkey
    FOREIGN KEY (property_id, org_id) REFERENCES properties (id, org_id) ON DELETE CASCADE
);

CREATE INDEX fb_post_jobs_org_idx      ON fb_post_jobs (org_id, created_at DESC);
CREATE INDEX fb_post_jobs_property_idx ON fb_post_jobs (property_id);
-- One post in flight per Property. A second approval while the first is still
-- waiting is a double click, not a second post.
CREATE UNIQUE INDEX fb_post_jobs_one_open_per_property
  ON fb_post_jobs (property_id) WHERE status IN ('pending', 'running');

CREATE TRIGGER touch_fb_post_jobs BEFORE UPDATE ON fb_post_jobs
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- The same four policies as every org-scoped table (0001). A Member queueing a
-- post for their own Org's room is the approval; the function then checks the
-- Org against the one its Page token belongs to (ADR 0018), so a job from any
-- other Org is refused rather than posted to someone else's Page.
ALTER TABLE fb_post_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY fb_post_jobs_member_select ON fb_post_jobs FOR SELECT TO authenticated
  USING ((SELECT is_member(org_id)));
CREATE POLICY fb_post_jobs_member_insert ON fb_post_jobs FOR INSERT TO authenticated
  WITH CHECK ((SELECT is_member(org_id)));
CREATE POLICY fb_post_jobs_member_update ON fb_post_jobs FOR UPDATE TO authenticated
  USING ((SELECT is_member(org_id)))
  WITH CHECK ((SELECT is_member(org_id)));
CREATE POLICY fb_post_jobs_member_delete ON fb_post_jobs FOR DELETE TO authenticated
  USING ((SELECT is_member(org_id)));

-- 0004 changed the default privileges, but only for the role that ran it. Said
-- again here so the table is closed to anon whoever applies this file.
REVOKE ALL ON fb_post_jobs FROM anon;
