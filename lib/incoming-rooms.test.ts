import { describe, expect, it } from 'vitest'
import { isOverdue, readParsed, roomHeadline } from './incoming-rooms'

describe('readParsed', () => {
  it('keeps the fields with the right shape and drops the rest', () => {
    expect(
      readParsed({
        building_name: ' Cape Town ',
        price_monthly: '9,500',
        bedrooms: 1,
        floor: -3,
        property_type: 'villa',
        owner_phone: '0812345678',
        surprise: 'x',
      }),
    ).toEqual({ building_name: 'Cape Town', price_monthly: 9500, bedrooms: 1, owner_phone: '0812345678' })
  })

  it('reads anything that is not an object as nothing', () => {
    expect(readParsed(null)).toEqual({})
    expect(readParsed(['x'])).toEqual({})
    expect(readParsed('x')).toEqual({})
  })
})

describe('roomHeadline', () => {
  it('prefers the Building and room the routine read', () => {
    expect(roomHeadline({ text: 'ห้องว่าง', parsed: { building_name: 'Cape Town', room_number: '12/3' } })).toBe('Cape Town 12/3')
  })

  it('falls back to the first line without its link', () => {
    expect(roomHeadline({ text: '\nห้องว่าง 9,000 https://fb.com/x\nโทร', parsed: {} })).toBe('ห้องว่าง 9,000')
    expect(roomHeadline({ text: 'https://fb.com/x', parsed: {} })).toBe('Facebook link')
    expect(roomHeadline({ text: 'ห้องว่าง โทร 081-234-5678', parsed: {} })).toBe('ห้องว่าง โทร')
    expect(roomHeadline({ text: '', parsed: {} })).toBe('Photos only')
  })
})

describe('isOverdue', () => {
  const now = new Date('2026-12-16T12:00:00Z')
  it('flags a room waiting on a Member for more than a day', () => {
    expect(isOverdue({ status: 'to_approve', last_message_at: '2026-12-15T11:00:00Z' }, now)).toBe(true)
    expect(isOverdue({ status: 'to_approve', last_message_at: '2026-12-15T13:00:00Z' }, now)).toBe(false)
  })

  it('never flags a room that is done', () => {
    expect(isOverdue({ status: 'posted', last_message_at: '2026-01-01T00:00:00Z' }, now)).toBe(false)
    expect(isOverdue({ status: 'closed', last_message_at: '2026-01-01T00:00:00Z' }, now)).toBe(false)
  })
})
