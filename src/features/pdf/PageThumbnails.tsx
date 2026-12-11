import { useCallback, useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from './pdfjs'
import { THUMB_ROW_HEIGHT, thumbRowTop, thumbWindow } from './thumbVirtual'

/** 缩略图 dataURL 的内存上限；超过后按最久未用淘汰。 */
const THUMB_CACHE_LIMIT = 120

interface PageThumbnailsProps {
  pdf: PDFDocumentProxy | null
  pageCount: number
  currentPage: number
  /** 点击缩略图：跳到该页。 */
  onSelect: (page: number) => void
  onClose: () => void
}

/**
 * 页面缩略图侧栏。
 *
 * 只挂载滚动窗口内的行（虚拟列表），滚动时按行高占位、不会为上千页各建一个
 * DOM 节点；窗口内的缩略图再串行渲染成 dataURL 并缓存在内存里，滚回去不用重画。
 */
export function PageThumbnails({ pdf, pageCount, currentPage, onSelect, onClose }: PageThumbnailsProps) {
  const [thumbs, setThumbs] = useState<Record<number, string>>({})
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 })
  const cacheRef = useRef<Map<number, string>>(new Map())
  const pendingRef = useRef<Set<number>>(new Set())
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const railRef = useRef<HTMLDivElement | null>(null)
  const frameRef = useRef(0)

  const renderThumb = useCallback((page: number) => {
    if (!pdf || pendingRef.current.has(page)) return
    const cached = cacheRef.current.get(page)
    if (cached) {
      // 命中缓存时刷新 LRU 顺序，并补回被淘汰的 state。
      cacheRef.current.delete(page)
      cacheRef.current.set(page, cached)
      setThumbs((current) => (current[page] === cached ? current : { ...current, [page]: cached }))
      return
    }
    pendingRef.current.add(page)
    // 串行渲染：和主视图共用 pdf.js worker，并发会让正在滚动的主页面卡顿。
    queueRef.current = queueRef.current.then(async () => {
      try {
        if (cacheRef.current.has(page)) return
        const target = await pdf.getPage(page)
        const base = target.getViewport({ scale: 1 })
        const scale = 104 / base.width
        const viewport = target.getViewport({ scale })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const context = canvas.getContext('2d')
        if (!context) return
        await target.render({ canvas, canvasContext: context, viewport }).promise
        const url = canvas.toDataURL('image/jpeg', 0.72)
        cacheRef.current.set(page, url)
        while (cacheRef.current.size > THUMB_CACHE_LIMIT) {
          const oldest = cacheRef.current.keys().next().value
          if (oldest === undefined) break
          cacheRef.current.delete(oldest)
          setThumbs((current) => {
            if (!(oldest in current)) return current
            const next = { ...current }
            delete next[oldest]
            return next
          })
        }
        setThumbs((current) => ({ ...current, [page]: url }))
        target.cleanup()
      } catch {
        // 单页失败不影响其它缩略图。
      } finally {
        pendingRef.current.delete(page)
      }
    })
  }, [pdf])

  const measure = useCallback(() => {
    const rail = railRef.current
    if (!rail) return
    const next = { scrollTop: rail.scrollTop, height: rail.clientHeight }
    setViewport((current) => (
      current.scrollTop === next.scrollTop && current.height === next.height ? current : next
    ))
  }, [])

  // 换文档：清空缓存。
  useEffect(() => {
    cacheRef.current = new Map()
    pendingRef.current = new Set()
    setThumbs({})
  }, [pdf])

  // 滚动只按帧更新窗口，避免每滚 1px 就重排一次列表。
  useEffect(() => {
    const rail = railRef.current
    if (!rail) return
    measure()
    const onScroll = () => {
      if (frameRef.current) return
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = 0
        measure()
      })
    }
    rail.addEventListener('scroll', onScroll, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure())
    observer?.observe(rail)
    return () => {
      rail.removeEventListener('scroll', onScroll)
      observer?.disconnect()
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
  }, [measure])

  // 当前页落在窗口外时把列表滚过去；不依赖 DOM 节点是否存在（虚拟列表可能还没挂载它）。
  useEffect(() => {
    const rail = railRef.current
    if (!rail || pageCount <= 0) return
    const top = thumbRowTop(currentPage)
    const viewTop = rail.scrollTop
    const viewBottom = viewTop + rail.clientHeight
    if (top < viewTop || top + THUMB_ROW_HEIGHT > viewBottom) {
      rail.scrollTo({
        top: Math.max(0, top - (rail.clientHeight - THUMB_ROW_HEIGHT) / 2),
        behavior: 'smooth',
      })
    }
  }, [currentPage, pageCount])

  const { start, end, totalHeight } = thumbWindow(viewport.scrollTop, viewport.height, pageCount)
  const pages: number[] = []
  for (let index = start; index < end; index += 1) pages.push(index + 1)

  return (
    <aside className="pdf-thumbs" data-testid="pdf-thumbs" aria-label="页面缩略图">
      <header>
        <span>页面</span>
        <button type="button" onClick={onClose} aria-label="关闭缩略图侧栏" data-testid="pdf-thumbs-close">×</button>
      </header>
      <div className="pdf-thumbs-rail" ref={railRef}>
        <div
          className="pdf-thumbs-spacer"
          style={{ height: totalHeight }}
          data-testid="pdf-thumbs-spacer"
          data-total-pages={pageCount}
          data-mounted={pages.length}
        >
          {pages.map((page) => (
            <div
              key={page}
              className="pdf-thumbs-slot"
              style={{ top: thumbRowTop(page) }}
            >
              <Thumb
                page={page}
                url={thumbs[page]}
                active={page === currentPage}
                onVisible={renderThumb}
                onSelect={onSelect}
              />
            </div>
          ))}
        </div>
      </div>
    </aside>
  )
}

interface ThumbProps {
  page: number
  url?: string
  active: boolean
  onVisible: (page: number) => void
  onSelect: (page: number) => void
}

function Thumb({ page, url, active, onVisible, onSelect }: ThumbProps) {
  // 只挂载窗口内的行，所以一挂上就可以开始渲染，不需要 IntersectionObserver。
  useEffect(() => {
    if (!url) onVisible(page)
  }, [onVisible, page, url])

  return (
    <button
      type="button"
      className={`pdf-thumb${active ? ' is-active' : ''}`}
      data-thumb-page={page}
      data-testid="pdf-thumb"
      aria-current={active}
      title={`第 ${page} 页`}
      onClick={() => onSelect(page)}
    >
      <span className="pdf-thumb-frame">
        {url ? <img src={url} alt={`第 ${page} 页缩略图`} loading="lazy" /> : <span className="pdf-thumb-skeleton" />}
      </span>
      <em>{page}</em>
    </button>
  )
}
