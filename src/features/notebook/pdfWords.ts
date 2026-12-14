export interface PdfWordBox {
  text: string
  x: number
  width: number
}

/** 与 Rust `estimated_width` 同一套粗估：只用于词盒分配，不参与真实排版。 */
function charEm(ch: string): number {
  if (ch === ' ') return 0.33
  if (/[A-Z0-9]/.test(ch)) return 0.6
  if (/[a-z]/.test(ch)) return 0.52
  if (ch.codePointAt(0)! >= 0x2e80) return 1
  return 0.7
}

/**
 * 把 OCR 行切成词盒：ASCII 字母/数字连成一个词，CJK 每字一个盒，空格只做分隔。
 * Vision 只给行框，没有词框；按字符宽度在行内分配，让 PDF 选择更贴合原文。
 */
export function estimateWordBoxes(text: string, x: number, width: number): PdfWordBox[] {
  const clean = text.replace(/[\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean || width <= 0) return []
  const tokens: string[] = []
  let latin = ''
  const flush = () => {
    if (latin) {
      tokens.push(latin)
      latin = ''
    }
  }
  for (const ch of clean) {
    if (ch === ' ') {
      flush()
      continue
    }
    if (/[A-Za-z0-9'’-]/.test(ch)) {
      latin += ch
      continue
    }
    flush()
    tokens.push(ch)
  }
  flush()
  if (!tokens.length) return []
  const ems = tokens.map((token) => [...token].reduce((sum, ch) => sum + charEm(ch), 0))
  const total = ems.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return []
  let cursor = 0
  return tokens.map((token, index) => {
    const boxX = x + cursor / total * width
    cursor += ems[index]
    const boxWidth = ems[index] / total * width
    return { text: token, x: boxX, width: boxWidth }
  })
}
