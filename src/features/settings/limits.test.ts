import { beforeEach, describe, expect, it } from 'vitest'
const store = new Map<string, string>()
const memoryStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value) },
  removeItem: (key: string) => { store.delete(key) },
  clear: () => { store.clear() },
}
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true })

import {
  INDEX_PAGES_DEFAULT,
  INDEX_PAGES_MAX,
  INDEX_PAGES_MIN,
  REVIEW_LIMIT_DEFAULT,
  REVIEW_LIMIT_MAX,
  REVIEW_LIMIT_MIN,
  readIndexPageLimit,
  readReviewLimit,
  saveIndexPageLimit,
  saveReviewLimit,
} from './limits'

describe('学习上限偏好', () => {
  beforeEach(() => localStorage.clear())

  it('returns defaults without stored values', () => {
    expect(readReviewLimit()).toBe(REVIEW_LIMIT_DEFAULT)
    expect(readIndexPageLimit()).toBe(INDEX_PAGES_DEFAULT)
  })

  it('clamps review limit on save and read', () => {
    expect(saveReviewLimit(5)).toBe(REVIEW_LIMIT_MIN)
    expect(saveReviewLimit(9999)).toBe(REVIEW_LIMIT_MAX)
    expect(saveReviewLimit(350)).toBe(350)
    expect(readReviewLimit()).toBe(350)
  })

  it('clamps index page limit', () => {
    expect(saveIndexPageLimit(1)).toBe(INDEX_PAGES_MIN)
    expect(saveIndexPageLimit(99999)).toBe(INDEX_PAGES_MAX)
    expect(saveIndexPageLimit(2400)).toBe(2400)
    expect(readIndexPageLimit()).toBe(2400)
  })

  it('treats non-numeric stored values as default', () => {
    localStorage.setItem('pdfnote.review.limit', 'abc')
    localStorage.setItem('pdfnote.index.maxPages', '')
    expect(readReviewLimit()).toBe(REVIEW_LIMIT_DEFAULT)
    expect(readIndexPageLimit()).toBe(INDEX_PAGES_DEFAULT)
  })
})
