import { describe, expect, it } from 'vitest'
import { THUMB_ROW_HEIGHT, thumbRowTop, thumbWindow } from './thumbVirtual'

describe('thumbWindow', () => {
  it('returns an empty window for a document without pages', () => {
    expect(thumbWindow(0, 600, 0)).toEqual({ start: 0, end: 0, totalHeight: 0 })
  })

  it('mounts only the first screen plus overscan', () => {
    const window = thumbWindow(0, 600, 100)
    expect(window.start).toBe(0)
    // 600 / 190 ≈ 3.2 → 5 行 + overscan 6 = 11
    expect(window.end).toBe(11)
    expect(window.totalHeight).toBe(100 * THUMB_ROW_HEIGHT)
  })

  it('keeps the window centered while scrolled far down', () => {
    const window = thumbWindow(THUMB_ROW_HEIGHT * 40, 600, 100)
    expect(window.start).toBe(34)
    expect(window.end).toBe(51)
  })

  it('clamps at the end of the document', () => {
    // 最大滚动位置 = 总高 - 视口高 = 100 * 190 - 600
    const maxScrollTop = THUMB_ROW_HEIGHT * 100 - 600
    const window = thumbWindow(maxScrollTop, 600, 100)
    expect(window.start).toBe(90)
    expect(window.end).toBe(100)
  })

  it('never returns a negative range', () => {
    const window = thumbWindow(-500, 0, 10)
    expect(window.start).toBe(0)
    expect(window.end).toBe(7)
  })
})

describe('thumbRowTop', () => {
  it('maps a 1-based page to its row offset', () => {
    expect(thumbRowTop(1)).toBe(0)
    expect(thumbRowTop(4)).toBe(3 * THUMB_ROW_HEIGHT)
  })
})
