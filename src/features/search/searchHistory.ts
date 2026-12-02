/** 最近搜索：只存关键词，最多 8 条，纯本地偏好。 */
const KEY = 'pdfnote.search.history'
const MAX = 8

function safeRead(): string[] {
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  } catch {
    return []
  }
}

export function readSearchHistory(): string[] {
  return safeRead().slice(0, MAX)
}

export function pushSearchHistory(query: string): string[] {
  const keyword = query.trim()
  if (!keyword) return readSearchHistory()
  const next = [keyword, ...safeRead().filter((item) => item !== keyword)].slice(0, MAX)
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* 隐私模式写不进去就算了，不影响搜索 */
  }
  return next
}

export function clearSearchHistory(): void {
  try {
    window.localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}
