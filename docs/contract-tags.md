# Tagging the contract templates

Make contract (ADR 0019) fills a Word template's `{tags}`. None of the Org's
contract files carries tags yet (ADR 0017): until someone puts them in, a
template downloads as it is. This is the guide for doing that, in Word, one
file at a time.

## How

1. Open the DOCX in Word. Keep the original; save the tagged copy as a new
   file.
2. Replace each dotted line with its tag, braces included, e.g. `{tenant_name}`.
   Type the tag in one go — Word's AutoCorrect can split a tag that is edited
   letter by letter. Tags are English on purpose (ADR 0017).
3. Upload it on Document Templates. Upload refuses a broken tag and says where.
4. Edit the template and set **Default for Make contract** to its kind.

A tag Sala does not know is still fine: it becomes a field to type on Check
details (`{witness_name}`, `{late_fee}`). Every known tag, with an example,
is listed under "Tags you can use" on Add Template.

## Which tags, by contract

Dates come as `{x_date}` (Thai, B.E.), `{x_date_en}`, and `{x_day}` /
`{x_month}` / `{x_year}` for a contract that splits them. Money comes as
`{x}`, `{x_words}` and `{x_words_en}`.

**Lease, Thai tenant** (`lease_th`):
`{contract_date}`, `{org_name}`, `{owner_name}`, `{owner_id_card}`,
`{owner_address}`, `{tenant_name}`, `{tenant_id_card}`, `{tenant_address}`,
`{tenant_phone}`, `{building_name}`, `{room_number}`, `{floor}`,
`{building_subdistrict}`, `{building_district}`, `{building_province}`,
`{start_date}`, `{end_date}`, `{lease_months}`, `{monthly_rent}`,
`{monthly_rent_words}`, `{rent_due_day}`, `{deposit}`, `{deposit_words}`,
`{emergency_contact}`.

**Lease TH/EN, foreign tenant** (`lease_bilingual`): the Thai lease's tags, plus
`{tenant_nationality}`, `{tenant_id_type}` / `{tenant_id_type_en}` (prints
"หนังสือเดินทาง" / "Passport"), `{building_name_en}`, `{start_date_en}`,
`{end_date_en}`, `{monthly_rent_words_en}`, `{deposit_words_en}`.

**Agency agreement** (`agency`): `{contract_date}`, `{org_name}`, `{owner_name}`,
`{owner_id_card}`, `{owner_address}`, `{owner_phone}`, `{owner_bank_name}`,
`{owner_bank_account}`, `{owner_bank_account_name}`, `{building_name}`,
`{room_number}`, `{property_type}`, `{area_sqm}`, `{bedrooms}`, `{bathrooms}`,
`{monthly_rent}`, `{commission}`, `{commission_words}`.

**Reservation** (`reservation`): `{contract_date}`, `{tenant_name}`,
`{tenant_phone}`, `{building_name}`, `{room_number}`, `{start_date}`,
`{monthly_rent}`, `{deposit}`, `{deposit_words}`.

`{commission}` is filled only on a Rental the Org let itself.
