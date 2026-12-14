import { describe, expect, it } from 'vitest'
import { localizeErrorMessage } from './errors'

describe('localizeErrorMessage', () => {
  it('maps sqlite and domain errors to Chinese', () => {
    expect(localizeErrorMessage(new Error('UNIQUE constraint failed: cards.id'))).toContain('数据重复')
    expect(localizeErrorMessage('database is locked')).toContain('数据库正忙')
    expect(localizeErrorMessage('layer not found')).toBe('图层不存在')
    expect(localizeErrorMessage('no such table: cards')).toContain('数据库结构不完整')
  })

  it('keeps existing Chinese messages and translates unknown English', () => {
    expect(localizeErrorMessage('文档不存在')).toBe('文档不存在')
    expect(localizeErrorMessage('unexpected failure')).toBe('操作失败：unexpected failure')
    expect(localizeErrorMessage('')).toBe('操作失败，请重试')
  })
})
