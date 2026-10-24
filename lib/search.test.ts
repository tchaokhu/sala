import { describe, expect, it } from 'vitest'
import { ilikeAny, searchTerm } from './search'

describe('searchTerm', () => {
  // The term goes into a PostgREST `or`; its grammar characters must not.
  it('strips what would break out of the filter, and trims', () => {
    expect(searchTerm(String.raw`  Lumpini, (Rama 9)* "x"\ `)).toBe('Lumpini   Rama 9    x')
    expect(searchTerm('ไนท์บริดจ์ 1102')).toBe('ไนท์บริดจ์ 1102')
    expect(searchTerm(undefined)).toBe('')
    expect(searchTerm(['a'])).toBe('')
  })

  it('caps the length', () => {
    expect(searchTerm('a'.repeat(200))).toHaveLength(80)
  })
})

describe('ilikeAny', () => {
  it('matches anywhere in any column', () => {
    expect(ilikeAny(['name', 'phone'], '081')).toBe('name.ilike.*081*,phone.ilike.*081*')
  })
})
