/**
 * 缩略图侧栏的窗口计算（纯函数，方便单测）。
 *
 * 每行高度固定（CSS 里 `.pdf-thumb` 的高度 + 间距），滚动时只挂载窗口内的行；
 * 上下各多留 `overscan` 行，滚动时不会先看到空白再补图。
 */

/** 一行 = 缩略图 182px + 间距 8px；改 CSS 时必须同步这里。 */
export const THUMB_ROW_HEIGHT = 190
export const THUMB_OVERSCAN = 3

export interface ThumbWindow {
  /** 起始下标（0 基，含）。 */
  start: number
  /** 结束下标（不含）。 */
  end: number
  /** 占位容器总高度，让滚动条长度与页数一致。 */
  totalHeight: number
}

export function thumbWindow(
  scrollTop: number,
  viewportHeight: number,
  count: number,
  rowHeight = THUMB_ROW_HEIGHT,
  overscan = THUMB_OVERSCAN,
): ThumbWindow {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0, totalHeight: 0 }
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
  // 视口内可能同时出现半行，多算一行避免底部缺一截。
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1
  const end = Math.min(count, first + visible + overscan)
  const start = Math.min(end, Math.max(0, first - overscan))
  return { start, end, totalHeight: count * rowHeight }
}

/** 某一页（1 基）在滚动容器里的行顶位置。 */
export function thumbRowTop(page: number, rowHeight = THUMB_ROW_HEIGHT): number {
  return Math.max(0, page - 1) * rowHeight
}
