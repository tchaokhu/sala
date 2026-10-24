import { describe, expect, it } from 'vitest'
import { listHref, nextSort, parseSort } from './list-sort'

describe('parseSort', () => {
  it('reads a known key, minus for descending, and drops anything else', () => {
    expect(parseSort('rent', ['rent'])).toEqual({ key: 'rent', dir: 'asc' })
    expect(parseSort('-rent', ['rent'])).toEqual({ key: 'rent', dir: 'desc' })
    expect(parseSort('owner', ['rent'])).toBeNull()
    expect(parseSort(['rent'], ['rent'])).toBeNull()
    expect(parseSort(undefined, ['rent'])).toBeNull()
  })
})

describe('nextSort', () => {
  it('flips the sorted column and starts any other ascending', () => {
    expect(nextSort({ key: 'rent', dir: 'asc' }, 'rent')).toBe('-rent')
    expect(nextSort({ key: 'rent', dir: 'desc' }, 'rent')).toBe('rent')
    expect(nextSort({ key: 'rent', dir: 'desc' }, 'title')).toBe('title')
    expect(nextSort(null, 'title')).toBe('title')
  })
})

describe('listHref', () => {
  it('keeps the other parameters and always drops the cursor', () => {
    expect(listHref('/p', { q: 'lumpini', cursor: 'abc', status: 'available' }, { sort: '-rent' })).toBe(
      '/p?q=lumpini&status=available&sort=-rent',
    )
    expect(listHref('/p', { q: '', cursor: 'abc' })).toBe('/p')
  })

  it('takes a cursor when one is the change', () => {
    expect(listHref('/p', { q: 'x' }, { cursor: 'next' })).toBe('/p?q=x&cursor=next')
  })
})
