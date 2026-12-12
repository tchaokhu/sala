# Make contract fills a pack from the Rental, and may save what was typed

ADR 0017 made one template fillable at a time, from `/templates/[id]/fill`.
Making a contract for a Rental is more than one file — the lease, often the
agency agreement, sometimes a reservation — and the same details were typed
into each, and again next time: an Owner's ID number, address and bank
account had no column, so ADR 0017 had them "typed each time until a field
earns a column". They have earned it.

Decided with the user, 2026-12-12 (design doc and mockup, then "go ahead"):

- **One button on the Rental: Make contract.** Three steps, two in the URL so
  Back works: Choose documents (no `t`), Check details (`?t=` names the
  templates), and Download. It replaces the Rental page's "Create from
  template"; the single-template fill page stays for anything else.
- **Default templates per kind.** `document_templates.contract_kind` marks the
  Org's default Thai lease, bilingual lease, agency agreement and reservation —
  at most one per kind (a partial unique index). Choose ticks the lease that
  fits the Tenant: bilingual when the record says passport or a nationality
  that is not Thai, Thai otherwise, and it says which it guessed. Nothing is
  marked by a migration: the Org sets "Default for" on Document Templates.
- **The fields come from the files and the records.** Check details shows every
  tag in the chosen files, grouped Tenant / Owner / Room and terms / Other, plus
  the record fields a contract needs even when the files do not use them yet.
  An empty field a file uses is marked and counted; it still downloads, as a
  dotted line (ADR 0017).
- **New columns, all optional.** Tenants: `id_type` (thai_id, passport, other),
  `nationality`. Owners: `id_card`, `address`, `bank_name`, `bank_account_no`,
  `bank_account_name`. Rentals: `rent_due_day` (1–31). They are identity data
  under the same rule as a Tenant's `id_card` (CLAUDE.md): read for a contract
  and on the record's own page, never by a list, never logged.
- **What was typed may be saved back — this amends ADR 0017.** Each section has
  a "Save changes to the tenant / owner" box, ticked by default; the rent due
  day saves to the Rental. Saving happens once the download has been made, so a
  failed fill saves nothing. An empty field clears the column: what the person
  saw is what is kept. Which Tenant and Owner are written is read off the
  Rental under the Org, never off the form.
- **A Contract Draft records that documents were made.** `contract_drafts`
  holds the Rental, the template (SET NULL if deleted, title kept), a SHA-256 of
  the file that was filled, who and when — no values. The Rental's Contract
  panel reads it: Signed once a contract Rental Document exists, else Drafted,
  awaiting signature, else Not drafted. The unsigned file is still not stored
  (ADR 0017): signed copies are uploaded as before.
- **Several files download as one .zip**, named after the templates and the
  room, never the Tenant. PDF needs `GOTENBERG_URL`, as before.
- **Everyone signs by hand.** No e-signature, no TM30 filing; those stay with
  the agent.

The download is a Route Handler, `/o/[slug]/rentals/[id]/contract/file`, for
the reason ADR 0017 gives. The save is a Server Action, `finishContract`,
called after the file is in hand: Membership first, the Rental read under the
Org, the templates re-read so the draft records the bytes that were filled.

Rejected: an `agency_agreements` record per Property and Owner (phase 2, once
the agency contract's own terms are clear); storing the filled DOCX (an
unsigned draft would read as the contract); e-signature (not asked for);
an inventory table in the lease (docxtemplater loops — later); saving back
without asking (a one-off spelling for one contract would overwrite the
record — hence the box, ticked by default because that is the usual wish).
