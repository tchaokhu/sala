/**
 * The decisions the fb-post Edge Function makes before it touches Facebook
 * (ADR 0018). The function itself runs on Deno; its judgement lives in
 * plan.ts so it can be checked here without a network or a Page.
 */

import { describe, expect, it } from 'vitest'
import {
  MAX_PHOTOS,
  fallbackPostUrl,
  feedParams,
  pickImagePaths,
  refuseReason,
  todayBangkok,
  type JobRow,
  type PropertyRow,
} from '../supabase/functions/fb-post/plan'

const ORG = '0985fdc8-9938-4a4c-83a2-7ad860ab5179'
const OTHER_ORG = '0b000000-0000-0000-0000-000000000001'
const PROP = '11000000-0000-0000-0000-000000000001'
const img = (n: number, ext = 'jpg') => `${ORG}/${PROP}/${n}.${ext}`

const job = (over: Partial<JobRow> = {}): JobRow => ({
  id: '99000000-0000-0000-0000-000000000001',
  org_id: ORG,
  property_id: PROP,
  message: 'ให้เช่า',
  comment: 'For rent',
  image_paths: [img(8, 'png'), img(0)],
  ...over,
})

const property = (over: Partial<PropertyRow> = {}): PropertyRow => ({
  id: PROP,
  org_id: ORG,
  status: 'available',
  images: [img(0), img(1), img(8, 'png')],
  ...over,
})

describe('pickImagePaths', () => {
  it('keeps the order the job asked for, cover first', () => {
    expect(pickImagePaths([img(8, 'png'), img(1), img(0)], property().images)).toEqual([
      img(8, 'png'),
      img(1),
      img(0),
    ])
  })

  it('drops paths the Property does not list, so a job cannot reach another room', () => {
    const foreign = `${OTHER_ORG}/${PROP}/0.jpg`
    expect(pickImagePaths([foreign, img(0)], property().images)).toEqual([img(0)])
  })

  it('drops duplicates and stops at the Page limit', () => {
    const many = Array.from({ length: 15 }, (_, i) => img(i))
    expect(pickImagePaths([img(0), img(0), ...many], many)).toHaveLength(MAX_PHOTOS)
    expect(pickImagePaths([img(0), img(0)], many)).toEqual([img(0)])
  })

  it('treats missing lists as empty', () => {
    expect(pickImagePaths(null, null)).toEqual([])
  })
})

describe('refuseReason', () => {
  it('lets an approved job for an available room through', () => {
    expect(refuseReason(job(), property(), ORG)).toBeNull()
  })

  it('refuses a job from an Org the Page token does not belong to', () => {
    expect(refuseReason(job({ org_id: OTHER_ORG }), property({ org_id: OTHER_ORG }), ORG)).toMatch(/Org/)
  })

  it('refuses a room that is no longer available', () => {
    expect(refuseReason(job(), property({ status: 'rented' }), ORG)).toBe('property status is rented')
  })

  it('refuses when the Property is missing or in another Org', () => {
    expect(refuseReason(job(), null, ORG)).toBe('property not found')
    expect(refuseReason(job(), property({ org_id: OTHER_ORG }), ORG)).toBe('property not found')
  })

  it('refuses a post with no photo the Property lists', () => {
    expect(refuseReason(job({ image_paths: [] }), property(), ORG)).toMatch(/photos/)
  })

  it('refuses an empty message', () => {
    expect(refuseReason(job({ message: '  ' }), property(), ORG)).toBe('empty message')
  })
})

describe('feedParams', () => {
  it('attaches each uploaded photo by index, in order', () => {
    expect(feedParams('hi', ['a', 'b'])).toEqual({
      message: 'hi',
      'attached_media[0]': '{"media_fbid":"a"}',
      'attached_media[1]': '{"media_fbid":"b"}',
    })
  })
})

describe('todayBangkok', () => {
  it('gives the Bangkok date during a Bangkok evening, where UTC is still the day before', () => {
    // 2026-12-12 23:30 in Bangkok is 16:30 UTC the same day; 2026-12-13 00:30
    // in Bangkok is 17:30 UTC on the 12th, which toISOString would get wrong.
    expect(todayBangkok(new Date('2026-12-12T17:30:00Z'))).toBe('2026-12-13')
  })
})

describe('fallbackPostUrl', () => {
  it('points at the post by its Graph id', () => {
    expect(fallbackPostUrl('997_123')).toBe('https://www.facebook.com/997_123')
  })
})
