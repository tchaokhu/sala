import { describe, expect, it } from 'vitest'
import { isPropertyStatus, PAGE_SIZE } from './properties'

describe('isPropertyStatus', () => {
  // The status arrives in a query string, so it is attacker-controlled and goes
  // straight into a filter. Anything unrecognised is dropped rather than sent.
  it('accepts only the three the schema defines', () => {
    expect(isPropertyStatus('available')).toBe(true)
    expect(isPropertyStatus('reserved')).toBe(true)
    expect(isPropertyStatus('rented')).toBe(true)
    expect(isPropertyStatus('deleted')).toBe(false)
    expect(isPropertyStatus('')).toBe(false)
    expect(isPropertyStatus(null)).toBe(false)
    expect(isPropertyStatus(['rented'])).toBe(false)
  })
})

describe('PAGE_SIZE', () => {
  it('is bounded', () => {
    expect(PAGE_SIZE).toBeGreaterThan(0)
    expect(PAGE_SIZE).toBeLessThanOrEqual(100)
  })
})
