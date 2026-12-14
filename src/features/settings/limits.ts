/** 复习队列与单本索引页上限：本地偏好，不随备份迁移。 */
export const REVIEW_LIMIT_MIN = 20
export const REVIEW_LIMIT_MAX = 1000
export const REVIEW_LIMIT_DEFAULT = 200
export const INDEX_PAGES_MIN = 100
export const INDEX_PAGES_MAX = 5000
export const INDEX_PAGES_DEFAULT = 1200
export const LIMITS_CHANGED_EVENT = 'pdfnote:limits-changed'

const REVIEW_KEY = 'pdfnote.review.limit'
const INDEX_KEY = 'pdfnote.index.maxPages'

function readNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    const value = raw === null || raw === undefined || raw === '' ? fallback : Number(raw)
    if (!Number.isFinite(value)) return fallback
    return Math.round(Math.min(max, Math.max(min, value)))
  } catch {
    return fallback
  }
}

export function readReviewLimit(): number {
  return readNumber(REVIEW_KEY, REVIEW_LIMIT_DEFAULT, REVIEW_LIMIT_MIN, REVIEW_LIMIT_MAX)
}

export function saveReviewLimit(value: number): number {
  const next = Math.round(Math.min(REVIEW_LIMIT_MAX, Math.max(REVIEW_LIMIT_MIN, Number.isFinite(value) ? value : REVIEW_LIMIT_DEFAULT)))
  try { globalThis.localStorage?.setItem(REVIEW_KEY, String(next)) } catch { /* 存不下不影响使用 */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LIMITS_CHANGED_EVENT, { detail: { reviewLimit: next } }))
  return next
}

export function readIndexPageLimit(): number {
  return readNumber(INDEX_KEY, INDEX_PAGES_DEFAULT, INDEX_PAGES_MIN, INDEX_PAGES_MAX)
}

export function saveIndexPageLimit(value: number): number {
  const next = Math.round(Math.min(INDEX_PAGES_MAX, Math.max(INDEX_PAGES_MIN, Number.isFinite(value) ? value : INDEX_PAGES_DEFAULT)))
  try { globalThis.localStorage?.setItem(INDEX_KEY, String(next)) } catch { /* 存不下不影响使用 */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LIMITS_CHANGED_EVENT, { detail: { indexPages: next } }))
  return next
}
