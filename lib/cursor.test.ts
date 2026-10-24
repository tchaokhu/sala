import { describe, expect, it } from 'vitest'
import { decodeCursor, encodeCursor, keysetAfter, NEWEST_FIRST, pageCursor, resolveSort } from './cursor'

const ID = '0a000000-0000-0000-0000-0000000000a1'
const KEY = { sort: 'created', value: '2026-07-28T10:15:00.123456+00:00', id: ID }
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')

describe('cursor', () => {
  it('round-trips, microseconds and all', () => {
    expect(decodeCursor(encodeCursor(KEY), 'created')).toEqual(KEY)
    const nullKey = { sort: 'room', value: null, id: ID }
    expect(decodeCursor(encodeCursor(nullKey), 'room')).toEqual(nullKey)
  })

  it('is URL-safe as it stands', () => {
    expect(encodeURIComponent(encodeCursor(KEY))).toBe(encodeCursor(KEY))
  })

  // A cursor from another sort would seek to a meaningless place.
  it('refuses a cursor read in another order', () => {
    expect(decodeCursor(encodeCursor(KEY), '-rent')).toBeNull()
  })

  it('falls back on anything it did not write', () => {
    expect(decodeCursor('', 'created')).toBeNull()
    expect(decodeCursor('not-base64!!', 'created')).toBeNull()
    expect(decodeCursor(b64(['created', 'x']), 'created')).toBeNull()
    expect(decodeCursor(b64(['created', 'x', 'not-a-uuid']), 'created')).toBeNull()
    expect(decodeCursor(b64(['created', 5, ID]), 'created')).toBeNull()
    expect(decodeCursor(b64(['created', '', ID]), 'created')).toBeNull()
  })
})

describe('resolveSort', () => {
  const cols = { rent: 'price_monthly' }
  it('maps a header to its column, or keeps the list order', () => {
    expect(resolveSort(cols, { key: 'rent', dir: 'desc' })).toEqual({
      token: '-rent',
      column: 'price_monthly',
      ascending: false,
    })
    expect(resolveSort(cols, { key: 'owner', dir: 'asc' })).toBe(NEWEST_FIRST)
    expect(resolveSort(cols, null)).toBe(NEWEST_FIRST)
  })
})

describe('keysetAfter', () => {
  // "Strictly after the last row" in a two-part order, nulls last. Getting the
  // `=` branch wrong is what makes a page repeat its first row forever.
  it('seeks past the last row, newest first', () => {
    expect(keysetAfter(NEWEST_FIRST, KEY)).toBe(
      'created_at.lt."2026-07-28T10:15:00.123456+00:00",' +
        `and(created_at.eq."2026-07-28T10:15:00.123456+00:00",id.lt.${ID}),created_at.is.null`,
    )
  })

  it('keeps the nulls that sort after a value, and only nulls after a null', () => {
    const by = { token: 'room', column: 'room_number', ascending: true }
    expect(keysetAfter(by, { sort: 'room', value: '1102', id: ID })).toBe(
      `room_number.gt."1102",and(room_number.eq."1102",id.gt.${ID}),room_number.is.null`,
    )
    expect(keysetAfter(by, { sort: 'room', value: null, id: ID })).toBe(`and(room_number.is.null,id.gt.${ID})`)
  })

  // A title is free text; its commas and parens are PostgREST's grammar.
  it('quotes the value so a title cannot break out of the filter', () => {
    const by = { token: 'title', column: 'title', ascending: true }
    const value = 'A, "B" (C)' + String.fromCharCode(92)
    expect(keysetAfter(by, { sort: 'title', value, id: ID })).toContain(
      String.raw`title.gt."A, \"B\" (C)\\"`,
    )
  })
})

describe('pageCursor', () => {
  const by = { token: 'rent', column: 'price_monthly', ascending: true }
  it('is the last row on the page when one more came back', () => {
    const rows = [
      { id: ID, price_monthly: 9000 },
      { id: '0a000000-0000-0000-0000-0000000000a2', price_monthly: 12000 },
    ]
    expect(pageCursor(rows, 2, by)).toBeNull()
    expect(decodeCursor(pageCursor(rows, 1, by), 'rent')).toEqual({ sort: 'rent', value: '9000', id: ID })
  })
})
