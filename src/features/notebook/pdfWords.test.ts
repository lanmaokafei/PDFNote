import { describe, expect, it } from 'vitest'
import { estimateWordBoxes } from './pdfWords'

describe('estimateWordBoxes', () => {
  it('splits CJK per character and covers the line width', () => {
    const boxes = estimateWordBoxes('能量工厂', 0.1, 0.4)
    expect(boxes.map((box) => box.text)).toEqual(['能', '量', '工', '厂'])
    expect(boxes[0].x).toBeCloseTo(0.1)
    expect(boxes[3].x + boxes[3].width).toBeCloseTo(0.5)
    expect(boxes.every((box) => box.width > 0)).toBe(true)
  })

  it('keeps ASCII words together and trims extra spaces', () => {
    const boxes = estimateWordBoxes('  Hello  world  ', 0, 1)
    expect(boxes.map((box) => box.text)).toEqual(['Hello', 'world'])
    expect(boxes[0].x).toBe(0)
    expect(boxes[1].x).toBeGreaterThan(boxes[0].x + boxes[0].width - 1e-9)
  })

  it('returns nothing for blank text', () => {
    expect(estimateWordBoxes('  \n\t ', 0.1, 0.3)).toEqual([])
  })
})
