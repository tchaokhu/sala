-- Every list table sorts by a header (lib/list-sort.ts), paged by a keyset on
-- (column, id) under the Org (lib/cursor.ts). One index per sortable column of
-- each paged list, in that shape, so a page seeks rather than sorts the Org's
-- whole table. Read backwards for descending; nulls last either way is what
-- a btree gives ascending and what the query asks for descending.
--
-- Already covered: payments by due date (payments_org_due_idx), and every list
-- by created_at (the *_org_created_idx). The bounded tables — a Building's or
-- Owner's Properties, a Rental's Payments and Documents, Templates — read at
-- most a few hundred rows under one parent and sort them in one go.
--
-- The search is `ilike '%term%'`, which no btree serves.
-- ponytail: sequential scan per Org; pg_trgm GIN indexes if a list grows past
-- a few thousand rows.

CREATE INDEX properties_org_title_idx  ON properties (org_id, title, id);
CREATE INDEX properties_org_type_idx   ON properties (org_id, property_type, id);
CREATE INDEX properties_org_area_idx   ON properties (org_id, area_sqm, id);
CREATE INDEX properties_org_price_idx  ON properties (org_id, price_monthly, id);
CREATE INDEX properties_org_status_id_idx ON properties (org_id, status, id);

CREATE INDEX buildings_org_name_sort_idx ON buildings (org_id, name, id);
CREATE INDEX buildings_org_district_idx  ON buildings (org_id, district, id);

CREATE INDEX owners_org_name_id_idx ON owners (org_id, name, id);
CREATE INDEX owners_org_phone_idx   ON owners (org_id, phone, id);

CREATE INDEX rentals_org_tenant_idx ON rentals (org_id, tenant_name_snapshot, id);
CREATE INDEX rentals_org_end_idx    ON rentals (org_id, end_date, id);
CREATE INDEX rentals_org_rent_idx   ON rentals (org_id, monthly_rent, id);

CREATE INDEX payments_org_type_idx        ON payments (org_id, type, id);
CREATE INDEX payments_org_amount_idx      ON payments (org_id, amount, id);
CREATE INDEX payments_org_outstanding_idx ON payments (org_id, outstanding, id);
