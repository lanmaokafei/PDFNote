/**
 * PDF 缩放偏好：按「书」记住，新书沿用上次用过的缩放。
 *
 * 存 localStorage（不进备份）：缩放是阅读环境偏好，换机后从 100% 重新开始也无妨。
 * 取值夹在 0.5–3，和工具栏的 MIN_SCALE / MAX_SCALE 保持一致。
 */

export const MIN_SCALE = 0.5
export const MAX_SCALE = 3
export const DEFAULT_SCALE = 1

const LAST_SCALE_KEY = 'pdfnote.pdf.scale.last'
const documentKey = (documentId: string) => `pdfnote.pdf.scale.${documentId}`

export function normalizeScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SCALE
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(value * 100) / 100))
}

function parseScale(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? normalizeScale(value) : null
}

export function readScale(documentId: string): number {
  try {
    const stored = parseScale(globalThis.localStorage?.getItem(documentKey(documentId)))
    if (stored !== null) return stored
    // 没读过这本书：沿用上次任意一本书用过的缩放，避免每本都从 100% 重新调。
    return parseScale(globalThis.localStorage?.getItem(LAST_SCALE_KEY)) ?? DEFAULT_SCALE
  } catch {
    return DEFAULT_SCALE
  }
}

export function saveScale(documentId: string, value: number): number {
  const next = normalizeScale(value)
  try {
    globalThis.localStorage?.setItem(documentKey(documentId), String(next))
    globalThis.localStorage?.setItem(LAST_SCALE_KEY, String(next))
  } catch {
    // 隐私模式下只在本会话生效。
  }
  return next
}
