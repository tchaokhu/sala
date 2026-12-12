-- Making a Rental's contracts from its page (ADR 0019, which builds on 0017).
--
-- 1. The facts a contract names that Sala had nowhere to keep: the Tenant's
--    nationality and kind of identity document, the Owner's ID number,
--    address and the account the rent goes to, and the day of the month the
--    rent is due. All optional — a contract with one missing prints a dotted
--    line there (ADR 0017), and an Org that never makes contracts never
--    fills them.
-- 2. Which template is the Org's default for each kind of contract, so Make
--    contract can tick the right ones.
-- 3. contract_drafts: one row each time a contract is made from a Rental —
--    which template, and a hash of the file it was made from. Never the values
--    typed: a draft row is the fact that a contract went out for signing, not
--    a copy of it.
--
-- Owners and Tenants carry identity numbers from here on. Same rule as
-- tenants.id_card (CLAUDE.md): never in a log, an error message or a list
-- query. Only the Owner's own page and Make contract select them.

-- ─── Tenants ─────────────────────────────────────────────────────────────────

-- What `id_card` holds. NULL is "not said", which for the ETL's rows means a
-- Thai ID card in practice — Make contract treats it so.
ALTER TABLE tenants
  ADD COLUMN id_type text CHECK (id_type IN ('thai_id', 'passport', 'other')),
  ADD COLUMN nationality text CHECK (length(nationality) <= 100);

-- ─── Owners ──────────────────────────────────────────────────────────────────

ALTER TABLE owners
  ADD COLUMN id_card text CHECK (length(id_card) <= 40),
  ADD COLUMN address text CHECK (length(address) <= 500),
  ADD COLUMN bank_name text CHECK (length(bank_name) <= 100),
  ADD COLUMN bank_account_no text CHECK (length(bank_account_no) <= 40),
  ADD COLUMN bank_account_name text CHECK (length(bank_account_name) <= 200);

-- ─── Rentals ─────────────────────────────────────────────────────────────────

-- The day of the month the rent is due, as the contract states it. Not used by
-- the Payment schedule, which keeps following the start date.
ALTER TABLE rentals
  ADD COLUMN rent_due_day smallint CHECK (rent_due_day BETWEEN 1 AND 31);

-- ─── Document Templates ──────────────────────────────────────────────────────

-- ADR 0013: contract_drafts names a template, so the template carries the
-- (id, org_id) key a child can reference.
ALTER TABLE document_templates
  ADD CONSTRAINT document_templates_id_org_key UNIQUE (id, org_id);

-- The Org's default template for one kind of contract. At most one per kind
-- per Org; NULL for every other template.
ALTER TABLE document_templates
  ADD COLUMN contract_kind text
    CHECK (contract_kind IN ('lease_th', 'lease_bilingual', 'agency', 'reservation'));

CREATE UNIQUE INDEX document_templates_one_default_per_kind
  ON document_templates (org_id, contract_kind) WHERE contract_kind IS NOT NULL;

-- ─── Contract drafts ─────────────────────────────────────────────────────────

CREATE TABLE contract_drafts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  rental_id        uuid NOT NULL,
  -- SET NULL when the template is deleted; the title and hash stay, so the
  -- row still says what the contract was made from.
  template_id      uuid,
  template_title   text NOT NULL CHECK (length(btrim(template_title)) > 0),
  template_sha256  text NOT NULL CHECK (template_sha256 ~ '^[0-9a-f]{64}$'),
  made_by          uuid,
  made_at          timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contract_drafts_rental_id_fkey
    FOREIGN KEY (rental_id, org_id) REFERENCES rentals (id, org_id) ON DELETE CASCADE,
  CONSTRAINT contract_drafts_template_id_fkey
    FOREIGN KEY (template_id, org_id) REFERENCES document_templates (id, org_id)
    ON DELETE SET NULL (template_id)
);

CREATE INDEX contract_drafts_org_idx      ON contract_drafts (org_id);
-- The Rental page reads a Rental's drafts, newest first.
CREATE INDEX contract_drafts_rental_idx   ON contract_drafts (rental_id, made_at DESC);
CREATE INDEX contract_drafts_template_idx ON contract_drafts (template_id);

CREATE TRIGGER touch_contract_drafts BEFORE UPDATE ON contract_drafts
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- The same four policies as every org-scoped table (0001).
ALTER TABLE contract_drafts ENABLE ROW LEVEL SECURITY;

CREATE POLICY contract_drafts_member_select ON contract_drafts FOR SELECT TO authenticated
  USING ((SELECT is_member(org_id)));
CREATE POLICY contract_drafts_member_insert ON contract_drafts FOR INSERT TO authenticated
  WITH CHECK ((SELECT is_member(org_id)));
CREATE POLICY contract_drafts_member_update ON contract_drafts FOR UPDATE TO authenticated
  USING ((SELECT is_member(org_id)))
  WITH CHECK ((SELECT is_member(org_id)));
CREATE POLICY contract_drafts_member_delete ON contract_drafts FOR DELETE TO authenticated
  USING ((SELECT is_member(org_id)));

-- 0004 changed the default privileges, but only for the role that ran it. Said
-- again here so the table is closed to anon whoever applies this file.
REVOKE ALL ON contract_drafts FROM anon;
