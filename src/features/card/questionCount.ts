/** AI 出题数量的偏好（1–8 道，默认 4）。纯函数 + localStorage，方便单测。 */

export const DEFAULT_QUESTION_COUNT = 4
export const MIN_QUESTION_COUNT = 1
export const MAX_QUESTION_COUNT = 8

export function normalizeQuestionCount(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_QUESTION_COUNT
  return Math.min(MAX_QUESTION_COUNT, Math.max(MIN_QUESTION_COUNT, Math.round(value)))
}

const STORAGE_KEY = 'pdfnote.ai.questionCount'

export function readQuestionCount(): number {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    return raw === null || raw === undefined ? DEFAULT_QUESTION_COUNT : normalizeQuestionCount(Number(raw))
  } catch {
    return DEFAULT_QUESTION_COUNT
  }
}

export function saveQuestionCount(value: number): number {
  const next = normalizeQuestionCount(value)
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, String(next))
  } catch {
    // 隐私模式下只在本会话生效。
  }
  return next
}
