import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  normalizeScale,
  readScale,
  saveScale,
} from './zoomPreference'

class MemoryStorage {
  private store = new Map<string, string>()

  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value)
  }

  removeItem(key: string): void {
    this.store.delete(key)
  }

  clear(): void {
    this.store.clear()
  }
}

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  })
})

afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'localStorage', original)
  else delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('normalizeScale', () => {
  it('夹在 0.5–3 并保留两位小数', () => {
    expect(normalizeScale(1)).toBe(1)
    expect(normalizeScale(1.14)).toBe(1.14)
    expect(normalizeScale(0.2)).toBe(MIN_SCALE)
    expect(normalizeScale(5)).toBe(MAX_SCALE)
  })

  it('非法值回到 100%', () => {
    expect(normalizeScale(Number.NaN)).toBe(DEFAULT_SCALE)
    expect(normalizeScale(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SCALE)
  })
})

describe('缩放偏好', () => {
  it('没有记录时是 100%', () => {
    expect(readScale('doc-1')).toBe(1)
  })

  it('按本书记住，下一次打开还是那个比例', () => {
    saveScale('doc-1', 1.3)
    expect(readScale('doc-1')).toBe(1.3)
  })

  it('新书沿用上次用过的比例，不会回到 100%', () => {
    saveScale('doc-1', 1.4)
    expect(readScale('doc-2')).toBe(1.4)
    saveScale('doc-2', 0.8)
    expect(readScale('doc-2')).toBe(0.8)
    expect(readScale('doc-1')).toBe(1.4)
  })

  it('保存时同样夹紧', () => {
    expect(saveScale('doc-1', 0)).toBe(MIN_SCALE)
    expect(saveScale('doc-1', 9)).toBe(MAX_SCALE)
  })

  it('存了坏值就回落到默认值', () => {
    localStorage.setItem('pdfnote.pdf.scale.doc-1', '宽')
    localStorage.setItem('pdfnote.pdf.scale.last', '')
    expect(readScale('doc-1')).toBe(DEFAULT_SCALE)
  })
})
