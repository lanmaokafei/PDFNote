import { describe, expect, it } from 'vitest'
import {
  DEFAULT_QUESTION_COUNT,
  normalizeQuestionCount,
  readQuestionCount,
  saveQuestionCount,
} from './questionCount'

describe('normalizeQuestionCount', () => {
  it('取整并夹在 1–8', () => {
    expect(normalizeQuestionCount(3.6)).toBe(4)
    expect(normalizeQuestionCount(0)).toBe(1)
    expect(normalizeQuestionCount(-2)).toBe(1)
    expect(normalizeQuestionCount(9)).toBe(8)
    expect(normalizeQuestionCount(99)).toBe(8)
  })

  it('非法值回到默认 4', () => {
    expect(normalizeQuestionCount(Number.NaN)).toBe(DEFAULT_QUESTION_COUNT)
    expect(normalizeQuestionCount(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_QUESTION_COUNT)
  })
})

describe('question count preference', () => {
  it('没有本地存储时读默认值，保存返回夹紧后的值', () => {
    expect(readQuestionCount()).toBe(DEFAULT_QUESTION_COUNT)
    expect(saveQuestionCount(6)).toBe(6)
    expect(saveQuestionCount(0)).toBe(1)
  })
})
