import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { localizeErrorMessage } from '../../utils/errors'
import {
  ArrowLeft,
  Eraser,
  Eye,
  Highlighter,
  EyeOff,
  Download,
  Layers,
  Lock,
  LockOpen,
  MousePointer2,
  NotebookPen,
  PenLine,
  Plus,
  Redo2,
  Trash2,
  Undo2,
} from 'lucide-react'
import type {
  CreateNotebookInkInput,
  Layer,
  Notebook,
  NotebookInk,
  NormalizedBBox,
  PaperStyle,
} from '../../domain/card'
import {
  createLayer,
  createNotebook,
  createNotebookInk,
  deleteLayer,
  deleteNotebook,
  deleteNotebookInk,
  isTauriRuntime,
  listLayers,
  listNotebookInks,
  listNotebooks,
  moveNotebookInks,
  moveNotebookInksLayer,
  reorderLayers,
  insertNotebookPage,
  deleteNotebookPage,
  moveNotebookPage,
  setNotebookPageCount,
  updateLayer,
  updateNotebook,
} from '../../services/pdfnote'
import { findInkHits, type InkHitCandidate } from '../pdf/inkErase'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import { recognizePageLines, saveExportFiles, saveNotebookPdf } from '../../services/pdfnote'
import { renderNotebookPage, renderNotebookPages, renderNotebookPdfPages } from './notebookExport'
import { estimateWordBoxes } from './pdfWords'
import { pushUndo, redoLast, undoLast, undoState, UNDO_CHANGED_EVENT } from '../undo/undoStack'
import { SizeControl } from '../ink/SizeControl'
import { readSizePreference, saveSizePreference } from '../ink/size'
import './NotebookWorkspace.css'

/** 固定虚拟画布：墨迹坐标按 0–1 存，渲染时换算到这套尺寸，换窗口大小不会变形。 */
const PAGE_W = 1000
const PAGE_H = 1414
const INITIAL_PAGES = 4
const MAX_PAGES = 60

const PAPER_OPTIONS: Array<{ value: PaperStyle; label: string }> = [
  { value: 'lined', label: '横线' },
  { value: 'grid', label: '网格' },
  { value: 'dot', label: '点阵' },
  { value: 'blank', label: '空白' },
]

const INK_COLORS = ['#2f3330', '#d94f3d', '#2f6f8f', '#3f7a4c', '#8a5cab']

/** PDF 导出是否带不可见文字层（默认带）；OCR 逐页较慢，允许关掉。 */
const PDF_TEXT_LAYER_KEY = 'pdfnote.notebook.pdfTextLayer'

function readPdfTextLayerPreference(): boolean {
  try {
    return globalThis.localStorage?.getItem(PDF_TEXT_LAYER_KEY) !== '0'
  } catch {
    return true
  }
}
function errorMessage(reason: unknown): string {
  return localizeErrorMessage(reason)
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

export function NotebookWorkspace() {
  const [notebooks, setNotebooks] = useState<Notebook[]>([])
  const [active, setActive] = useState<Notebook | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [paper, setPaper] = useState<PaperStyle>('lined')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmNotebookDelete, setConfirmNotebookDelete] = useState<string | null>(null)

  const desktop = isTauriRuntime()

  const refresh = useCallback(async () => {
    if (!desktop) {
      setLoading(false)
      setError('笔记本需要在桌面应用中运行')
      return
    }
    try {
      setNotebooks(await listNotebooks())
      setError('')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setLoading(false)
    }
  }, [desktop])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 跨库搜索打开一本笔记本：列表还没加载完时先记下 id，加载完再补开。
  const pendingOpenRef = useRef<string | null>(null)
  // 跨库搜索跳到手写本某页：等编辑器渲染完再滚过去。
  const pendingPageRef = useRef<number | null>(null)
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; page?: number }>).detail
      const id = detail?.id
      if (!id) return
      if (detail?.page) pendingPageRef.current = detail.page
      const target = notebooks.find((item) => item.id === id)
      if (target) setActive(target)
      else pendingOpenRef.current = id
    }
    window.addEventListener('pdfnote:open-notebook', handler)
    return () => window.removeEventListener('pdfnote:open-notebook', handler)
  }, [notebooks])

  useEffect(() => {
    if (!active) return
    const page = pendingPageRef.current
    if (!page) return
    const timer = window.setTimeout(() => {
      const target = document.querySelectorAll('.notebook-page')[page - 1]
      target?.scrollIntoView({ block: 'start' })
      pendingPageRef.current = null
    }, 260)
    return () => window.clearTimeout(timer)
  }, [active])

  useEffect(() => {
    const id = pendingOpenRef.current
    if (!id) return
    const target = notebooks.find((item) => item.id === id)
    if (!target) return
    pendingOpenRef.current = null
    setActive(target)
  }, [notebooks])

  async function submitCreate() {
    const value = title.trim()
    if (!value) {
      setError('给笔记本起个名字')
      return
    }
    try {
      const created = await createNotebook(value, paper)
      setNotebooks((current) => [created, ...current])
      setCreating(false)
      setTitle('')
      setActive(created)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function submitRename(notebook: Notebook) {
    const value = renameDraft.trim()
    setRenaming(null)
    if (!value || value === notebook.title) return
    try {
      const updated = await updateNotebook(notebook.id, value, notebook.paper)
      setNotebooks((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      if (active?.id === updated.id) setActive(updated)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function removeNotebook(notebook: Notebook) {
    try {
      await deleteNotebook(notebook.id)
      setNotebooks((current) => current.filter((item) => item.id !== notebook.id))
      if (active?.id === notebook.id) setActive(null)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  if (active) {
    return (
      <NotebookEditor
        notebook={active}
        onBack={() => { setActive(null); void refresh() }}
        onNotebookUpdated={(updated) => {
          setActive(updated)
          setNotebooks((current) => current.map((item) => (item.id === updated.id ? updated : item)))
        }}
      />
    )
  }

  return (
    <div className="notebook-shelf">
      <header className="notebook-heading">
        <div>
          <p className="notebook-eyebrow">NOTEBOOKS</p>
          <h1>书写笔记本</h1>
          <p>独立于任何书页的无限纸张。多种纸样、多图层演草，反复研读、多轮刷题都写在同一本里。</p>
        </div>
        <button type="button" className="notebook-primary" onClick={() => setCreating(true)}>
          <Plus size={16} strokeWidth={1.9} />
          新建笔记本
        </button>
      </header>

      {error && <p className="notebook-banner is-error" role="alert">{error}</p>}
      {!desktop && <p className="notebook-banner">浏览器预览无法保存墨迹，请在桌面应用中使用。</p>}

      {creating && (
        <div className="notebook-create">
          <label>
            <span>书名</span>
            <input
              autoFocus
              value={title}
              placeholder="例如：内科学刷题本"
              data-testid="notebook-title"
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitCreate()
                if (event.key === 'Escape') setCreating(false)
              }}
            />
          </label>
          <label>
            <span>纸样</span>
            <select value={paper} onChange={(event) => setPaper(event.target.value as PaperStyle)}>
              {PAPER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <div className="notebook-create-actions">
            <button type="button" onClick={() => setCreating(false)}>取消</button>
            <button type="button" className="is-primary" data-testid="notebook-create" onClick={() => void submitCreate()}>
              创建并打开
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="notebook-loading"><span /><strong>正在打开笔记本…</strong></div>
      ) : notebooks.length === 0 ? (
        <div className="notebook-empty">
          <NotebookPen size={30} strokeWidth={1.4} />
          <h2>还没有笔记本</h2>
          <p>新建一本，选好纸样就能直接落笔。每本默认带一个「图层 1」，可以继续加图层分轮演草。</p>
        </div>
      ) : (
        <div className="notebook-grid">
          {notebooks.map((notebook) => (
            <article key={notebook.id} className="notebook-card" data-notebook-id={notebook.id}>
              <button type="button" className="notebook-cover" onClick={() => setActive(notebook)}>
                <span className={`notebook-cover-paper is-${notebook.paper}`} aria-hidden="true" />
                <strong>{notebook.title}</strong>
                <small>
                  {PAPER_OPTIONS.find((option) => option.value === notebook.paper)?.label ?? notebook.paper}
                  {' · '}
                  {formatDate(notebook.updated_at)}
                </small>
              </button>
              <div className="notebook-actions">
                {renaming === notebook.id ? (
                  <input
                    autoFocus
                    className="notebook-rename"
                    value={renameDraft}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onBlur={() => void submitRename(notebook)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void submitRename(notebook)
                      if (event.key === 'Escape') setRenaming(null)
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => { setRenaming(notebook.id); setRenameDraft(notebook.title) }}
                  >
                    重命名
                  </button>
                )}
                {confirmNotebookDelete === notebook.id ? (
                  <>
                    <span className="notebook-confirm-text">删除整本（含全部墨迹）？</span>
                    <button
                      type="button"
                      className="is-danger"
                      data-testid="notebook-delete-confirm"
                      onClick={() => void removeNotebook(notebook)}
                    >
                      确认删除
                    </button>
                    <button type="button" onClick={() => setConfirmNotebookDelete(null)}>取消</button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => setConfirmNotebookDelete(notebook.id)}
                  >
                    删除
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}

interface NotebookEditorProps {
  notebook: Notebook
  onBack: () => void
  onNotebookUpdated: (notebook: Notebook) => void
}

function NotebookEditor({ notebook, onBack, onNotebookUpdated }: NotebookEditorProps) {
  const [layers, setLayers] = useState<Layer[]>([])
  const [inks, setInks] = useState<NotebookInk[]>([])
  // 导出：当前页单张 PNG，或整本打包 zip。
  const [exportOpen, setExportOpen] = useState(false)
  const [exportNotice, setExportNotice] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportTextLayer, setExportTextLayer] = useState(readPdfTextLayerPreference)
  const [exportProgress, setExportProgress] = useState('')
  const [undoInfo, setUndoInfo] = useState(undoState)
  const [undoBusy, setUndoBusy] = useState(false)
  const noticeTimer = useRef<number | null>(null)
  const [activeLayerId, setActiveLayerId] = useState('')
  const [tool, setTool] = useState<'pen' | 'eraser' | 'highlight' | 'select'>('pen')
  const [color, setColor] = useState(INK_COLORS[0])
  const [width, setWidth] = useState(() => readSizePreference('pen'))
  const [eraserSize, setEraserSize] = useState(() => readSizePreference('eraser'))

  const changeWidth = (value: number) => {
    setWidth(value)
    saveSizePreference('pen', value)
  }
  const changeEraserSize = (value: number) => {
    setEraserSize(value)
    saveSizePreference('eraser', value)
  }
  const [pages, setPages] = useState(Math.max(1, notebook.page_count || INITIAL_PAGES))
  const [currentPage, setCurrentPage] = useState(1)
  const [confirmPageDelete, setConfirmPageDelete] = useState(false)
  const [confirmPageClear, setConfirmPageClear] = useState(false)
  const [dragLayerId, setDragLayerId] = useState<string | null>(null)
  const [layersOpen, setLayersOpen] = useState(true)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [renamingLayer, setRenamingLayer] = useState<string | null>(null)
  const [layerDraft, setLayerDraft] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  // 撤销栈是应用级的：这里只订阅深度与标签，给顶部按钮用。
  useEffect(() => {
    const sync = () => setUndoInfo(undoState())
    sync()
    window.addEventListener(UNDO_CHANGED_EVENT, sync)
    return () => {
      window.removeEventListener(UNDO_CHANGED_EVENT, sync)
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    }
  }, [])

  const activeLayer = layers.find((layer) => layer.id === activeLayerId) ?? null
  const visibleLayerIds = useMemo(
    () => new Set(layers.filter((layer) => layer.visible).map((layer) => layer.id)),
    [layers],
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [nextLayers, nextInks] = await Promise.all([
          listLayers('notebook', notebook.id),
          listNotebookInks(notebook.id),
        ])
        if (cancelled) return
        setLayers(nextLayers)
        setActiveLayerId((current) => current || nextLayers[0]?.id || '')
        setInks(nextInks)
        const maxPage = nextInks.reduce((max, ink) => Math.max(max, ink.page), 0)
        setPages(Math.min(MAX_PAGES, Math.max(1, notebook.page_count || INITIAL_PAGES, maxPage + 2)))
      } catch (reason) {
        if (!cancelled) setError(errorMessage(reason))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [notebook.id, notebook.page_count])

  // 滚动到接近底部时再加两页：表现上就是「用不完的纸」，但 DOM 不会无限增长。
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || pages >= MAX_PAGES) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        const next = Math.min(MAX_PAGES, pages + 2)
        if (next > pages) {
          setPages(next)
          void setNotebookPageCount(notebook.id, next)
            .catch((reason) => setError(errorMessage(reason)))
        }
      }
    }, { rootMargin: '400px' })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [notebook.id, pages])

  async function changePaper(next: PaperStyle) {
    try {
      const updated = await updateNotebook(notebook.id, notebook.title, next)
      onNotebookUpdated(updated)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function applyLayerOrder(ids: string[]) {
    const saved = await reorderLayers('notebook', notebook.id, ids)
    setLayers(saved)
  }

  async function moveLayer(dragId: string, targetId: string) {
    if (dragId === targetId) return
    const from = layers.findIndex((layer) => layer.id === dragId)
    const to = layers.findIndex((layer) => layer.id === targetId)
    if (from < 0 || to < 0) return
    const next = [...layers]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    const before = layers.map((layer) => layer.id)
    const after = next.map((layer) => layer.id)
    try {
      await applyLayerOrder(after)
      pushUndo({
        label: '图层排序',
        undo: async () => { await applyLayerOrder(before) },
        redo: async () => { await applyLayerOrder(after) },
      })
    } catch (reason) {
      setError(`图层排序失败：${errorMessage(reason)}`)
    }
  }

  async function addLayer() {
    try {
      const created = await createLayer('notebook', notebook.id)
      setLayers((current) => [...current, created])
      setActiveLayerId(created.id)
      pushUndo({
        label: '新建图层',
        undo: async () => {
          await deleteLayer(created.id)
          setLayers((current) => current.filter((item) => item.id !== created.id))
          setInks((current) => current.filter((ink) => ink.layer_id !== created.id))
          setActiveLayerId((current) => (
            current === created.id ? (layers.at(-1)?.id ?? '') : current
          ))
        },
        redo: async () => {
          // 指定原 id / 顺序：后续笔迹重做仍能引用这个图层。
          const again = await createLayer('notebook', notebook.id, created.name, {
            id: created.id,
            sortOrder: created.sort_order,
          })
          setLayers((current) => [...current, again])
          setActiveLayerId(again.id)
        },
      })
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function patchLayer(layer: Layer, changes: { name?: string; visible?: boolean; locked?: boolean }) {
    try {
      const updated = await updateLayer(layer.id, changes)
      setLayers((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  /** 改名可撤销；显隐 / 锁定是视图状态，不进撤销栈。 */
  async function renameLayer(layer: Layer, raw: string) {
    const name = raw.trim()
    setRenamingLayer(null)
    if (!name || name === layer.name) return
    try {
      const updated = await updateLayer(layer.id, { name })
      setLayers((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      pushUndo({
        label: '重命名图层',
        undo: async () => {
          const back = await updateLayer(layer.id, { name: layer.name })
          setLayers((current) => current.map((item) => (item.id === back.id ? back : item)))
        },
        redo: async () => {
          const again = await updateLayer(layer.id, { name })
          setLayers((current) => current.map((item) => (item.id === again.id ? again : item)))
        },
      })
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function removeLayer(layer: Layer) {
    const removedInks = inks.filter((ink) => ink.layer_id === layer.id)
    try {
      await deleteLayer(layer.id)
      setLayers((current) => current.filter((item) => item.id !== layer.id))
      setInks((current) => current.filter((ink) => ink.layer_id !== layer.id))
      if (activeLayerId === layer.id) {
        const next = layers.find((item) => item.id !== layer.id)
        setActiveLayerId(next?.id ?? '')
      }
      setConfirmDelete(null)

      // 删层会带走墨迹，必须可撤销：按原 id / 顺序重建图层与每一笔，旧笔迹引用仍有效。
      pushUndo({
        label: '删除图层',
        undo: async () => {
          let again = await createLayer('notebook', notebook.id, layer.name, {
            id: layer.id,
            sortOrder: layer.sort_order,
          })
          if (again.visible !== layer.visible || again.locked !== layer.locked) {
            again = await updateLayer(again.id, { visible: layer.visible, locked: layer.locked })
          }
          const restored: NotebookInk[] = []
          for (const ink of removedInks) {
            restored.push(await createNotebookInk({
              id: ink.id,
              notebook_id: ink.notebook_id,
              page: ink.page,
              layer_id: again.id,
              bbox: ink.bbox,
              style: ink.style,
            }))
          }
          setLayers((current) => [...current, again])
          setInks((current) => [...current, ...restored])
          setActiveLayerId(again.id)
        },
        redo: async () => {
          await deleteLayer(layer.id)
          setLayers((current) => current.filter((item) => item.id !== layer.id))
          setInks((current) => current.filter((ink) => ink.layer_id !== layer.id))
          setActiveLayerId((current) => (
            current === layer.id ? (layers.find((item) => item.id !== layer.id)?.id ?? '') : current
          ))
        },
      })
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const saveStroke = useCallback(async (
    page: number,
    bbox: NormalizedBBox,
    style: { color: string; width: number; points: Array<[number, number]>; highlight?: boolean },
  ) => {
    if (!activeLayerId) return
    const input: CreateNotebookInkInput = {
      notebook_id: notebook.id,
      page,
      layer_id: activeLayerId,
      bbox,
      style,
    }
    try {
      const created = await createNotebookInk(input)
      setInks((current) => [...current, created])
      let createdId = created.id
      pushUndo({
        label: '手写本笔迹',
        undo: async () => {
          await deleteNotebookInk(createdId)
          setInks((current) => current.filter((ink) => ink.id !== createdId))
        },
        redo: async () => {
          const again = await createNotebookInk(input)
          createdId = again.id
          setInks((current) => [...current, again])
        },
      })
    } catch (reason) {
      setError(`墨迹保存失败：${errorMessage(reason)}`)
    }
  }, [activeLayerId, notebook.id])

  const moveInks = useCallback(async (ids: string[], dx: number, dy: number) => {
    if (!ids.length || (!dx && !dy)) return
    try {
      await moveNotebookInks(notebook.id, ids, dx, dy)
      setInks(await listNotebookInks(notebook.id))
      pushUndo({
        label: '移动笔迹',
        undo: async () => {
          await moveNotebookInks(notebook.id, ids, -dx, -dy)
          setInks(await listNotebookInks(notebook.id))
        },
        redo: async () => {
          await moveNotebookInks(notebook.id, ids, dx, dy)
          setInks(await listNotebookInks(notebook.id))
        },
      })
    } catch (reason) {
      setError(`移动笔迹失败：${errorMessage(reason)}`)
    }
  }, [notebook.id])

  const moveInksLayer = useCallback(async (ids: string[], layerId: string) => {
    if (!ids.length) return
    const target = layers.find((layer) => layer.id === layerId)
    if (!target || target.locked) {
      setError('目标图层不存在或已锁定')
      return
    }
    const groups = new Map<string, string[]>()
    for (const ink of inks) {
      if (!ids.includes(ink.id)) continue
      const group = groups.get(ink.layer_id) ?? []
      group.push(ink.id)
      groups.set(ink.layer_id, group)
    }
    try {
      await moveNotebookInksLayer(notebook.id, ids, layerId)
      setInks(await listNotebookInks(notebook.id))
      pushUndo({
        label: '移动笔迹到图层',
        undo: async () => {
          for (const [oldLayer, group] of groups) {
            await moveNotebookInksLayer(notebook.id, group, oldLayer)
          }
          setInks(await listNotebookInks(notebook.id))
        },
        redo: async () => {
          await moveNotebookInksLayer(notebook.id, ids, layerId)
          setInks(await listNotebookInks(notebook.id))
        },
      })
      flashNotice(`已把 ${ids.length} 笔移到「${target.name}」。`)
    } catch (reason) {
      setError(`移动笔迹到图层失败：${errorMessage(reason)}`)
    }
  }, [inks, layers, notebook.id])

  const eraseStrokes = useCallback(async (ids: string[], label = '擦除手写本笔迹') => {
    if (!ids.length) return
    const unique = [...new Set(ids)]
    const targets = inks.filter((ink) => unique.includes(ink.id))
    try {
      // 串行删除：一次擦掉几十笔时，并发 invoke 只会互相等 SQLite 锁。
      for (const id of unique) await deleteNotebookInk(id)
      const removed = new Set(unique)
      setInks((current) => current.filter((ink) => !removed.has(ink.id)))
      if (targets.length > 0) {
        let recreated: typeof targets = []
        pushUndo({
          label,
          undo: async () => {
            recreated = []
            for (const ink of targets) {
              const again = await createNotebookInk({
                id: ink.id,
                notebook_id: ink.notebook_id,
                page: ink.page,
                layer_id: ink.layer_id,
                bbox: ink.bbox,
                style: ink.style,
              })
              recreated.push(again)
            }
            setInks((current) => [...current, ...recreated])
          },
          redo: async () => {
            for (const ink of recreated) await deleteNotebookInk(ink.id)
            const drop = new Set(recreated.map((ink) => ink.id))
            setInks((current) => current.filter((ink) => !drop.has(ink.id)))
            recreated = []
          },
        })
      }
    } catch (reason) {
      setError(`擦除失败：${errorMessage(reason)}`)
    }
  }, [inks])

  async function clearCurrentPage() {
    const page = currentPage
    const ids = inks.filter((ink) => ink.page === page).map((ink) => ink.id)
    setConfirmPageClear(false)
    if (!ids.length) return
    await eraseStrokes(ids, '清空当前页笔迹')
  }

  /** 滚动位置最靠上的那一页就是「当前页」。 */
  function currentVisiblePage(): number {
    const scroller = document.querySelector('.notebook-scroll')
    const pages = [...document.querySelectorAll<HTMLElement>('.notebook-page')]
    if (!scroller || pages.length === 0) return 1
    const top = scroller.getBoundingClientRect().top + 24
    let best = 1
    let bestDistance = Number.POSITIVE_INFINITY
    for (const element of pages) {
      const distance = Math.abs(element.getBoundingClientRect().top - top)
      if (distance < bestDistance) {
        bestDistance = distance
        best = Number(element.dataset.page ?? 1)
      }
    }
    return best
  }

  function flashNotice(text: string) {
    setExportNotice(text)
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => {
      setExportNotice('')
      noticeTimer.current = null
    }, 2400)
  }

  /** 顶部撤销/重做按钮：与 ⌘Z 共用应用级撤销栈。 */
  async function runUndo() {
    if (undoBusy) return
    setUndoBusy(true)
    setError('')
    try {
      const label = await undoLast()
      flashNotice(label ? `已撤销：${label}` : '没有可撤销的操作')
    } catch (reason) {
      setError(`撤销失败：${errorMessage(reason)}`)
    } finally {
      setUndoBusy(false)
    }
  }

  async function runRedo() {
    if (undoBusy) return
    setUndoBusy(true)
    setError('')
    try {
      const label = await redoLast()
      flashNotice(label ? `已重做：${label}` : '没有可重做的操作')
    } catch (reason) {
      setError(`重做失败：${errorMessage(reason)}`)
    } finally {
      setUndoBusy(false)
    }
  }

  function scrollToPage(page: number) {
    const target = document.querySelectorAll<HTMLElement>('.notebook-page')[page - 1]
    target?.scrollIntoView({ block: 'start' })
  }

  async function refreshInks() {
    setInks(await listNotebookInks(notebook.id))
  }

  async function applyPageMove(from: number, to: number) {
    const updated = await moveNotebookPage(notebook.id, from, to)
    setPages(updated.page_count)
    setCurrentPage(to)
    onNotebookUpdated(updated)
    await refreshInks()
    scrollToPage(to)
  }

  async function movePage(delta: number) {
    const from = currentPage
    const to = from + delta
    if (to < 1 || to > pages) return
    try {
      await applyPageMove(from, to)
      pushUndo({
        label: '移动页面',
        undo: async () => { await applyPageMove(to, from) },
        redo: async () => { await applyPageMove(from, to) },
      })
    } catch (reason) {
      setError(`移动页面失败：${errorMessage(reason)}`)
    }
  }

  async function insertPage() {
    const at = Math.min(pages, currentPage + 1)
    try {
      const updated = await insertNotebookPage(notebook.id, at)
      setPages(updated.page_count)
      setCurrentPage(at)
      onNotebookUpdated(updated)
      await refreshInks()
      scrollToPage(at)
      pushUndo({
        label: '插入页面',
        undo: async () => {
          const back = await deleteNotebookPage(notebook.id, at)
          setPages(back.page_count)
          setCurrentPage(Math.max(1, at - 1))
          onNotebookUpdated(back)
          await refreshInks()
          scrollToPage(Math.max(1, at - 1))
        },
        redo: async () => {
          const again = await insertNotebookPage(notebook.id, at)
          setPages(again.page_count)
          setCurrentPage(at)
          onNotebookUpdated(again)
          await refreshInks()
          scrollToPage(at)
        },
      })
    } catch (reason) {
      setError(`插入页面失败：${errorMessage(reason)}`)
    }
  }

  async function deletePage() {
    const page = currentPage
    const removed = inks.filter((ink) => ink.page === page)
    try {
      const updated = await deleteNotebookPage(notebook.id, page)
      setPages(updated.page_count)
      setConfirmPageDelete(false)
      setCurrentPage(Math.min(page, updated.page_count))
      onNotebookUpdated(updated)
      await refreshInks()
      scrollToPage(Math.min(page, updated.page_count))
      pushUndo({
        label: '删除页面',
        undo: async () => {
          const back = await insertNotebookPage(notebook.id, page)
          for (const ink of removed) {
            await createNotebookInk({
              id: ink.id,
              notebook_id: ink.notebook_id,
              page,
              layer_id: ink.layer_id,
              bbox: ink.bbox,
              style: ink.style,
            })
          }
          setPages(back.page_count)
          setCurrentPage(page)
          onNotebookUpdated(back)
          await refreshInks()
          scrollToPage(page)
        },
        redo: async () => {
          const again = await deleteNotebookPage(notebook.id, page)
          setPages(again.page_count)
          setCurrentPage(Math.min(page, again.page_count))
          onNotebookUpdated(again)
          await refreshInks()
          scrollToPage(Math.min(page, again.page_count))
        },
      })
    } catch (reason) {
      setError(`删除页面失败：${errorMessage(reason)}`)
      setConfirmPageDelete(false)
    }
  }

  async function handleExport(mode: 'page' | 'all' | 'pdf') {
    if (exportBusy) return
    const page = mode === 'page' ? currentVisiblePage() : 0
    const suffix = mode === 'pdf' ? '整本' : mode === 'page' ? `第 ${page} 页` : '整本'
    const extension = mode === 'page' ? 'png' : mode === 'pdf' ? 'pdf' : 'zip'
    const destination = await saveDialog({
      defaultPath: `${notebook.title} · ${suffix}.${extension}`,
      filters: mode === 'page'
        ? [{ name: 'PNG 图片', extensions: ['png'] }]
        : mode === 'pdf'
          ? [{ name: 'PDF 文档', extensions: ['pdf'] }]
          : [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    }).catch(() => null)
    if (!destination) return
    setExportBusy(true)
    setError('')
    try {
      if (mode === 'pdf') {
        const images = renderNotebookPdfPages(pages, inks, notebook.paper, { visibleLayerIds })
        let ocrFailed = 0
        if (exportTextLayer) {
          // 逐页跑 Apple Vision，把行盒写进 PDF 的不可见文字层；单页失败不阻断导出。
          for (let index = 0; index < images.length; index += 1) {
            setExportProgress(`识别文字 ${index + 1}/${images.length} 页…`)
            try {
              const lines = await recognizePageLines(`data:image/jpeg;base64,${images[index].base64}`)
              images[index].lines = lines
                .filter((line) => line.text.trim())
                .map((line) => ({
                  text: line.text,
                  x: line.x,
                  y: line.y,
                  width: line.width,
                  height: line.height,
                  words: estimateWordBoxes(line.text, line.x, line.width),
                }))
            } catch {
              ocrFailed += 1
            }
            // 让出一帧，进度文案才会在长任务里刷新。
            await new Promise((resolve) => setTimeout(resolve, 0))
          }
        }
        setExportProgress('写入 PDF…')
        await saveNotebookPdf(destination, images)
        setExportOpen(false)
        setExportNotice([
          `已导出 ${images.length} 页 PDF：${destination}`,
          exportTextLayer ? '（含可搜索文字层）' : '',
          ocrFailed > 0 ? `；${ocrFailed} 页文字识别失败，这些页仍可看图` : '',
        ].join(''))
        return
      }
      const files = mode === 'page'
        ? [{ name: `第 ${page} 页.png`, base64: renderNotebookPage(page, inks, notebook.paper, { visibleLayerIds }) }]
        : renderNotebookPages(pages, inks, notebook.paper, { visibleLayerIds })
      await saveExportFiles(destination, files)
      setExportOpen(false)
      setExportNotice(`已导出 ${files.length} 张图片：${destination}`)
    } catch (reason) {
      setError(`导出失败：${errorMessage(reason)}`)
    } finally {
      setExportBusy(false)
      setExportProgress('')
    }
  }

  const canDraw = Boolean(activeLayer && activeLayer.visible && !activeLayer.locked)

  return (
    <div className="notebook-editor">
      <header className="notebook-editor-head">
        <button type="button" className="notebook-back" onClick={onBack} aria-label="返回笔记本列表">
          <ArrowLeft size={16} strokeWidth={1.9} />
        </button>
        <div className="notebook-editor-title">
          <strong>{notebook.title}</strong>
          <span>{inks.length} 笔 · {layers.length} 个图层</span>
        </div>
        <div className="notebook-undo-group">
          <button
            type="button"
            data-testid="notebook-undo"
            onClick={() => void runUndo()}
            disabled={undoBusy || undoInfo.undoDepth === 0}
            title={undoInfo.undoLabel ? `撤销：${undoInfo.undoLabel}（⌘Z）` : '没有可撤销的操作（⌘Z）'}
            aria-label="撤销"
          >
            <Undo2 size={15} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            data-testid="notebook-redo"
            onClick={() => void runRedo()}
            disabled={undoBusy || undoInfo.redoDepth === 0}
            title={undoInfo.redoLabel ? `重做：${undoInfo.redoLabel}（⇧⌘Z）` : '没有可重做的操作（⇧⌘Z）'}
            aria-label="重做"
          >
            <Redo2 size={15} strokeWidth={1.9} />
          </button>
        </div>
        <label className="notebook-paper">
          <span>纸样</span>
          <select value={notebook.paper} onChange={(event) => void changePaper(event.target.value as PaperStyle)}>
            {PAPER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="notebook-layer-toggle"
          data-testid="notebook-export-open"
          onClick={() => setExportOpen(true)}
          disabled={exportBusy}
        >
          <Download size={15} strokeWidth={1.8} />
          导出
        </button>
        <button
          type="button"
          className={`notebook-layer-toggle${layersOpen ? ' is-active' : ''}`}
          onClick={() => setLayersOpen((value) => !value)}
          aria-pressed={layersOpen}
        >
          <Layers size={15} strokeWidth={1.8} />
          图层
        </button>
      </header>

      {error && <p className="notebook-banner is-error" role="alert">{error}</p>}
      {exportNotice && <p className="notebook-banner is-success" role="status">{exportNotice}</p>}

      <div className="notebook-canvas-area">
        <div className="notebook-scroll" onScroll={() => {
          const page = currentVisiblePage()
          setCurrentPage((current) => (current === page ? current : page))
        }}>
          {loading && <div className="notebook-loading"><span /><strong>正在载入墨迹…</strong></div>}
          {Array.from({ length: pages }, (_, index) => {
            const page = index + 1
            return (
              <InkPage
                key={page}
                page={page}
                paper={notebook.paper}
                inks={inks.filter((ink) => ink.page === page)}
                visibleLayerIds={visibleLayerIds}
                activeLayer={activeLayer}
                tool={tool}
                color={color}
                width={width}
                eraserSize={eraserSize}
                onStroke={saveStroke}
                onErase={eraseStrokes}
                onMove={moveInks}
                onMoveLayer={moveInksLayer}
                layers={layers}
              />
            )
          })}
          <div ref={sentinelRef} className="notebook-sentinel">
            {pages >= MAX_PAGES ? '已到本子上限（60 页）' : '继续向下滚动会加纸…'}
          </div>
        </div>

        {layersOpen && (
          <aside className="notebook-layers" aria-label="图层">
            <header>
              <strong>图层</strong>
              <button type="button" onClick={() => void addLayer()} title="新建图层">
                <Plus size={14} strokeWidth={2} />
              </button>
            </header>
            <div className="notebook-layer-list">
              {layers.map((layer) => (
                <div
                  key={layer.id}
                  className={`notebook-layer${layer.id === activeLayerId ? ' is-active' : ''}${dragLayerId === layer.id ? ' is-dragging' : ''}`}
                  data-layer-id={layer.id}
                  draggable={renamingLayer !== layer.id}
                  onDragStart={(event) => {
                    setDragLayerId(layer.id)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', layer.id)
                  }}
                  onDragOver={(event) => {
                    if (dragLayerId) event.preventDefault()
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    const source = dragLayerId || event.dataTransfer.getData('text/plain')
                    if (source) void moveLayer(source, layer.id)
                    setDragLayerId(null)
                  }}
                  onDragEnd={() => setDragLayerId(null)}
                >
                  {renamingLayer === layer.id ? (
                    <input
                      autoFocus
                      className="notebook-layer-rename"
                      value={layerDraft}
                      onChange={(event) => setLayerDraft(event.target.value)}
                      onBlur={() => void renameLayer(layer, layerDraft)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          void renameLayer(layer, layerDraft)
                        }
                        if (event.key === 'Escape') setRenamingLayer(null)
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="notebook-layer-name"
                      onClick={() => setActiveLayerId(layer.id)}
                      onDoubleClick={() => { setRenamingLayer(layer.id); setLayerDraft(layer.name) }}
                    >
                      <span>{layer.name}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    title={layer.visible ? '隐藏图层' : '显示图层'}
                    aria-pressed={layer.visible}
                    onClick={() => void patchLayer(layer, { visible: !layer.visible })}
                  >
                    {layer.visible ? <Eye size={13} strokeWidth={1.8} /> : <EyeOff size={13} strokeWidth={1.8} />}
                  </button>
                  <button
                    type="button"
                    title={layer.locked ? '解锁图层' : '锁定图层'}
                    aria-pressed={layer.locked}
                    onClick={() => void patchLayer(layer, { locked: !layer.locked })}
                  >
                    {layer.locked ? <Lock size={13} strokeWidth={1.8} /> : <LockOpen size={13} strokeWidth={1.8} />}
                  </button>
                  <button
                    type="button"
                    title="删除图层"
                    onClick={() => setConfirmDelete(layer.id)}
                  >
                    <Trash2 size={13} strokeWidth={1.8} />
                  </button>
                  {confirmDelete === layer.id && (
                    <div className="notebook-layer-confirm">
                      <span>
                        删除「{layer.name}」及其
                        {inks.filter((ink) => ink.layer_id === layer.id).length} 笔？
                      </span>
                      <button type="button" className="is-danger" onClick={() => void removeLayer(layer)}>删除</button>
                      <button type="button" onClick={() => setConfirmDelete(null)}>取消</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <p className="notebook-layer-hint">双击图层名可改名；隐藏的图层不参与橡皮，锁定的图层不能落笔。</p>
          </aside>
        )}
      </div>

      {exportOpen && (
        <div className="notebook-export-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !exportBusy) setExportOpen(false)
        }}>
          <section className="notebook-export" role="dialog" aria-modal="true" aria-labelledby="notebook-export-title" data-testid="notebook-export">
            <header>
              <div>
                <small>EXPORT</small>
                <h2 id="notebook-export-title">导出手写本</h2>
              </div>
              <button type="button" onClick={() => setExportOpen(false)} disabled={exportBusy} aria-label="关闭导出">×</button>
            </header>
            <p className="notebook-export-hint">按当前可见图层重绘为 PNG，导出不受缩放与滚动位置影响；隐藏图层不会出现在图里。</p>
            <label className="notebook-export-check">
              <input
                type="checkbox"
                data-testid="notebook-export-text-layer"
                checked={exportTextLayer}
                disabled={exportBusy}
                onChange={(event) => {
                  const next = event.target.checked
                  setExportTextLayer(next)
                  try {
                    globalThis.localStorage?.setItem(PDF_TEXT_LAYER_KEY, next ? '1' : '0')
                  } catch {
                    // 隐私模式下只对本会话生效。
                  }
                }}
              />
              <span>PDF 带可搜索文字层（逐页 OCR，页数多会慢一些）</span>
            </label>
            <div className="notebook-export-options">
              <button type="button" data-testid="notebook-export-page" onClick={() => void handleExport('page')} disabled={exportBusy}>
                <strong>当前页</strong>
                <span>第 {currentVisiblePage()} 页 · 单张 PNG</span>
              </button>
              <button type="button" data-testid="notebook-export-all" onClick={() => void handleExport('all')} disabled={exportBusy}>
                <strong>整本</strong>
                <span>{pages} 页 · PNG 打包成 zip</span>
              </button>
              <button type="button" data-testid="notebook-export-pdf" onClick={() => void handleExport('pdf')} disabled={exportBusy}>
                <strong>整本 PDF</strong>
                <span>{pages} 页 · A4 逐页、每页一张图{exportTextLayer ? ' + 文字层' : ''}</span>
              </button>
            </div>
            <footer>
              <span>{exportBusy ? (exportProgress || '正在渲染…') : ''}</span>
              <button type="button" onClick={() => setExportOpen(false)} disabled={exportBusy}>关闭</button>
            </footer>
          </section>
        </div>
      )}

      <div className="notebook-dock">
        <div className="notebook-tool-group">
          <button
            type="button"
            data-testid="notebook-select"
            className={tool === 'select' ? 'is-active' : ''}
            onClick={() => setTool('select')}
            title="套索：框选笔迹后拖动整组移动"
            aria-pressed={tool === 'select'}
          >
            <MousePointer2 size={16} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className={tool === 'pen' ? 'is-active' : ''}
            onClick={() => setTool('pen')}
            title="画笔"
            aria-pressed={tool === 'pen'}
          >
            <PenLine size={16} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            data-testid="notebook-highlighter"
            className={tool === 'highlight' ? 'is-active' : ''}
            onClick={() => setTool('highlight')}
            title="荧光笔"
            aria-pressed={tool === 'highlight'}
          >
            <Highlighter size={16} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className={tool === 'eraser' ? 'is-active' : ''}
            onClick={() => setTool('eraser')}
            title="橡皮"
            aria-pressed={tool === 'eraser'}
          >
            <Eraser size={16} strokeWidth={1.8} />
          </button>
        </div>

        {tool === 'pen' || tool === 'highlight' ? (
          <>
            <div className="notebook-tool-group">
              {INK_COLORS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`notebook-color${color === value ? ' is-active' : ''}`}
                  style={{ background: value }}
                  aria-label={`颜色 ${value}`}
                  aria-pressed={color === value}
                  onClick={() => setColor(value)}
                />
              ))}
            </div>
            <SizeControl kind="pen" label="笔宽" value={width} onChange={changeWidth} />
          </>
        ) : tool === 'eraser' ? (
          <SizeControl kind="eraser" label="橡皮半径" value={eraserSize} onChange={changeEraserSize} />
        ) : null}

        <div className="notebook-page-controls" role="group" aria-label="页面">
          <button type="button" onClick={() => scrollToPage(Math.max(1, currentPage - 1))} disabled={currentPage <= 1} title="上一页">‹</button>
          <span data-testid="notebook-page-indicator">第 {currentPage} / {pages} 页</span>
          <button type="button" onClick={() => scrollToPage(Math.min(pages, currentPage + 1))} disabled={currentPage >= pages} title="下一页">›</button>
          <button type="button" data-testid="notebook-page-insert" onClick={() => void insertPage()} title="在当前页后插入一页">插页</button>
          <button type="button" data-testid="notebook-page-clear" onClick={() => {
            setConfirmPageDelete(false)
            setConfirmPageClear(true)
          }} disabled={!inks.some((ink) => ink.page === currentPage)} title="清空当前页的墨迹（可撤销）">清空页</button>
          <button type="button" data-testid="notebook-page-delete" onClick={() => {
            setConfirmPageClear(false)
            if (pages <= 1) setError('至少保留一页')
            else setConfirmPageDelete(true)
          }} disabled={pages <= 1} title="删除当前页">删页</button>
          <button type="button" data-testid="notebook-page-up" onClick={() => void movePage(-1)} disabled={currentPage <= 1} title="当前页上移">↑</button>
          <button type="button" data-testid="notebook-page-down" onClick={() => void movePage(1)} disabled={currentPage >= pages} title="当前页下移">↓</button>
        </div>

        <span className={`notebook-status${canDraw ? '' : ' is-locked'}`}>
          {activeLayer
            ? `${activeLayer.name}${activeLayer.locked ? ' · 已锁定' : ''}${activeLayer.visible ? '' : ' · 已隐藏'}`
            : '没有可用图层'}
        </span>
      </div>

      {confirmPageDelete && (
        <div className="notebook-page-confirm" role="alertdialog" data-testid="notebook-page-confirm">
          <span>删除第 {currentPage} 页及其 {inks.filter((ink) => ink.page === currentPage).length} 笔？</span>
          <button type="button" className="is-danger" data-testid="notebook-page-delete-confirm" onClick={() => void deletePage()}>删除</button>
          <button type="button" onClick={() => setConfirmPageDelete(false)}>取消</button>
        </div>
      )}
      {confirmPageClear && (
        <div className="notebook-page-confirm" role="alertdialog" data-testid="notebook-page-clear-confirm">
          <span>清空第 {currentPage} 页的 {inks.filter((ink) => ink.page === currentPage).length} 笔？页面与图层保留。</span>
          <button type="button" className="is-danger" data-testid="notebook-page-clear-confirm-btn" onClick={() => void clearCurrentPage()}>清空</button>
          <button type="button" onClick={() => setConfirmPageClear(false)}>取消</button>
        </div>
      )}
    </div>
  )
}

interface InkPageProps {
  page: number
  paper: PaperStyle
  inks: NotebookInk[]
  visibleLayerIds: Set<string>
  activeLayer: Layer | null
  tool: 'pen' | 'eraser' | 'highlight' | 'select'
  color: string
  width: number
  eraserSize: number
  onStroke: (
    page: number,
    bbox: NormalizedBBox,
    style: { color: string; width: number; points: Array<[number, number]>; highlight?: boolean },
  ) => Promise<void>
  onErase: (ids: string[]) => Promise<void>
  onMove: (ids: string[], dx: number, dy: number) => Promise<void>
  onMoveLayer: (ids: string[], layerId: string) => Promise<void>
  layers: Layer[]
}

function InkPage({
  page,
  paper,
  inks,
  visibleLayerIds,
  activeLayer,
  tool,
  color,
  width,
  eraserSize,
  onStroke,
  onErase,
  onMove,
  onMoveLayer,
  layers,
}: InkPageProps) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [draft, setDraft] = useState<Array<[number, number]>>([])
  const [cursor, setCursor] = useState<{ x: number; y: number; scale: number } | null>(null)
  const [hoverIds, setHoverIds] = useState<ReadonlySet<string>>(new Set())
  const [erased, setErased] = useState<ReadonlySet<string>>(new Set())
  const erasingRef = useRef(false)
  const strokeRef = useRef<Array<[number, number]>>([])
  const erasedRef = useRef<Set<string>>(new Set())
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())
  const [lasso, setLasso] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null)
  const lassoRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null)
  const moveRef = useRef<{
    ids: string[]
    startX: number
    startY: number
    minX: number
    minY: number
    maxX: number
    maxY: number
    dx: number
    dy: number
  } | null>(null)
  const [movePreview, setMovePreview] = useState<{ ids: ReadonlySet<string>; dx: number; dy: number } | null>(null)

  useEffect(() => {
    if (tool !== 'select') {
      setSelectedIds(new Set())
      setLasso(null)
      setMovePreview(null)
      moveRef.current = null
    }
  }, [tool])

  const canDraw = Boolean(activeLayer && activeLayer.visible && !activeLayer.locked)
  const shown = inks.filter((ink) => visibleLayerIds.has(ink.layer_id) && !erased.has(ink.id))

  // 笔迹被删除（擦除 / 清空页 / 撤销）后，清掉已不存在的选中项。
  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) return current
      const alive = new Set(shown.map((ink) => ink.id))
      const next = new Set([...current].filter((id) => alive.has(id)))
      return next.size === current.size ? current : next
    })
  }, [shown])

  // 套索选中后按 Delete / Backspace 删除选中笔迹（可撤销）。
  useEffect(() => {
    if (tool !== 'select' || selectedIds.size === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return
      const target = event.target as HTMLElement | null
      if (target && (
        target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.tagName === 'SELECT'
        || target.isContentEditable
      )) return
      event.preventDefault()
      const ids = [...selectedIds]
      setSelectedIds(new Set())
      void onErase(ids)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onErase, selectedIds, tool])


  const candidates = useMemo<InkHitCandidate[]>(() => shown.map((ink) => ({
    id: ink.id,
    width: Math.max(2, (ink.style.width ?? 0.003) * PAGE_W),
    points: (ink.style.points ?? []).map((point) => [point[0] * PAGE_W, point[1] * PAGE_H] as [number, number]),
  })), [shown])

  function toLocal(event: React.PointerEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return null
    return {
      x: (event.clientX - rect.left) / rect.width * PAGE_W,
      y: (event.clientY - rect.top) / rect.height * PAGE_H,
      scale: PAGE_W / rect.width,
    }
  }

  function handlePointerDown(event: React.PointerEvent<SVGSVGElement>) {
    const local = toLocal(event)
    if (!local) return
    if (tool === 'select') {
      event.currentTarget.setPointerCapture(event.pointerId)
      const hit = findInkHits({ x: local.x, y: local.y }, candidates, 8 * local.scale)[0]
      if (hit) {
        const next = selectedIds.has(hit.id) ? selectedIds : new Set([hit.id])
        setSelectedIds(next)
        const chosen = shown.filter((ink) => next.has(ink.id))
        const minX = Math.min(...chosen.map((ink) => ink.bbox.x))
        const minY = Math.min(...chosen.map((ink) => ink.bbox.y))
        const maxX = Math.max(...chosen.map((ink) => ink.bbox.x + ink.bbox.width))
        const maxY = Math.max(...chosen.map((ink) => ink.bbox.y + ink.bbox.height))
        moveRef.current = {
          ids: chosen.map((ink) => ink.id),
          startX: local.x,
          startY: local.y,
          minX,
          minY,
          maxX,
          maxY,
          dx: 0,
          dy: 0,
        }
      } else {
        setSelectedIds(new Set())
        const next = { x1: local.x, y1: local.y, x2: local.x, y2: local.y }
        lassoRef.current = next
        setLasso(next)
      }
      return
    }
    if (!canDraw) return
    event.currentTarget.setPointerCapture(event.pointerId)
    if (tool !== 'eraser') {
      strokeRef.current = [[local.x, local.y]]
      setDraft(strokeRef.current)
      return
    }
    erasingRef.current = true
    erasedRef.current = new Set()
    applyErase(local.x, local.y, local.scale)
  }

  function handlePointerMove(event: React.PointerEvent<SVGSVGElement>) {
    const local = toLocal(event)
    if (!local) return
    if (tool === 'select') {
      const move = moveRef.current
      if (move) {
        const rawX = (local.x - move.startX) / PAGE_W
        const rawY = (local.y - move.startY) / PAGE_H
        const dx = Math.max(-move.minX, Math.min(1 - move.maxX, rawX))
        const dy = Math.max(-move.minY, Math.min(1 - move.maxY, rawY))
        move.dx = dx
        move.dy = dy
        setMovePreview({ ids: new Set(move.ids), dx, dy })
      } else if (lassoRef.current) {
        const next = { ...lassoRef.current, x2: local.x, y2: local.y }
        lassoRef.current = next
        setLasso(next)
      }
      return
    }
    if (!canDraw) return
    if (tool === 'eraser') {
      setCursor({ x: local.x, y: local.y, scale: local.scale })
      const hits = findInkHits(
        { x: local.x, y: local.y },
        candidates.filter((candidate) => !erasedRef.current.has(candidate.id)),
        eraserSize * local.scale,
      )
      setHoverIds(new Set(hits.map((hit) => hit.id)))
      if (erasingRef.current) applyErase(local.x, local.y, local.scale)
      return
    }
    if (!strokeRef.current.length) return
    const last = strokeRef.current[strokeRef.current.length - 1]
    if (Math.hypot(local.x - last[0], local.y - last[1]) < PAGE_W * 0.002) return
    strokeRef.current = [...strokeRef.current, [local.x, local.y]]
    setDraft(strokeRef.current)
  }

  function applyErase(x: number, y: number, scale: number) {
    const hits = findInkHits(
      { x, y },
      candidates.filter((candidate) => !erasedRef.current.has(candidate.id)),
      eraserSize * scale,
    )
    if (!hits.length) return
    for (const hit of hits) erasedRef.current.add(hit.id)
    setErased(new Set(erasedRef.current))
  }

  async function handlePointerUp() {
    if (tool === 'select') {
      const move = moveRef.current
      const box = lassoRef.current
      moveRef.current = null
      lassoRef.current = null
      setLasso(null)
      setMovePreview(null)
      if (move) {
        if (Math.abs(move.dx) > 0.0001 || Math.abs(move.dy) > 0.0001) {
          await onMove(move.ids, move.dx, move.dy)
        }
      } else if (box) {
        // 套索坐标是页面单位（0–1000/0–1414），墨迹 bbox 是归一化坐标。
        const left = Math.min(box.x1, box.x2) / PAGE_W
        const right = Math.max(box.x1, box.x2) / PAGE_W
        const top = Math.min(box.y1, box.y2) / PAGE_H
        const bottom = Math.max(box.y1, box.y2) / PAGE_H
        setSelectedIds(new Set(
          shown
            .filter((ink) => ink.bbox.x < right && ink.bbox.x + ink.bbox.width > left
              && ink.bbox.y < bottom && ink.bbox.y + ink.bbox.height > top)
            .map((ink) => ink.id),
        ))
      }
      return
    }
    if (erasingRef.current) {
      erasingRef.current = false
      const ids = [...erasedRef.current]
      erasedRef.current = new Set()
      if (ids.length) await onErase(ids)
      return
    }
    const points = strokeRef.current
    strokeRef.current = []
    setDraft([])
    if (points.length < 2) return
    const normalized = points.map(([x, y]) => [x / PAGE_W, y / PAGE_H] as [number, number])
    const xs = normalized.map((point) => point[0])
    const ys = normalized.map((point) => point[1])
    const pad = width
    const x = Math.max(0, Math.min(...xs) - pad)
    const y = Math.max(0, Math.min(...ys) - pad)
    const w = Math.min(1 - x, Math.max(...xs) - x + pad)
    const h = Math.min(1 - y, Math.max(...ys) - y + pad)
    if (w <= 0 || h <= 0) return
    await onStroke(
      page,
      { x, y, width: Math.max(0.0005, w), height: Math.max(0.0005, h) },
      { color, width, points: normalized, ...(tool === 'highlight' ? { highlight: true } : {}) },
    )
  }

  const pathOf = (points: Array<[number, number]>) => points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point[0] * PAGE_W} ${point[1] * PAGE_H}`)
    .join(' ')

  return (
    <section className={`notebook-page is-${paper}`} data-page={page}>
      <svg
        ref={svgRef}
        className={`notebook-ink-surface${tool === 'eraser' ? ' is-erasing' : ''}${tool === 'select' ? ' is-selecting' : ''}`}
        viewBox={`0 0 ${PAGE_W} ${PAGE_H}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => void handlePointerUp()}
        onPointerCancel={() => void handlePointerUp()}
        onPointerLeave={() => { setCursor(null); setHoverIds(new Set()) }}
      >
        {shown.map((ink) => {
          const moving = movePreview?.ids.has(ink.id) ? movePreview : null
          return (
            <path
              key={ink.id}
              d={pathOf(ink.style.points ?? [])}
              fill="none"
              stroke={ink.style.color ?? '#2f3330'}
              strokeWidth={Math.max(1.5, (ink.style.width ?? 0.0035) * PAGE_W * (ink.style.highlight ? 2.6 : 1))}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={ink.style.highlight ? 0.32 : 1}
              style={ink.style.highlight ? { mixBlendMode: 'multiply' } : undefined}
              className={[
                hoverIds.has(ink.id) ? 'is-hover' : '',
                selectedIds.has(ink.id) ? 'is-selected' : '',
                moving ? 'is-moving' : '',
              ].filter(Boolean).join(' ')}
              transform={moving ? `translate(${moving.dx * PAGE_W} ${moving.dy * PAGE_H})` : undefined}
            />
          )
        })}
        {lasso && (
          <rect
            className="notebook-lasso"
            x={Math.min(lasso.x1, lasso.x2)}
            y={Math.min(lasso.y1, lasso.y2)}
            width={Math.abs(lasso.x2 - lasso.x1)}
            height={Math.abs(lasso.y2 - lasso.y1)}
          />
        )}
        {draft.length > 1 && (
          <path
            d={pathOf(draft)}
            fill="none"
            stroke={color}
            strokeWidth={Math.max(1.5, width * PAGE_W * (tool === 'highlight' ? 2.6 : 1))}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={tool === 'highlight' ? 0.32 : 0.85}
            style={tool === 'highlight' ? { mixBlendMode: 'multiply' } : undefined}
          />
        )}
        {tool === 'eraser' && cursor && (
          <circle
            className="notebook-eraser-cursor"
            cx={cursor.x}
            cy={cursor.y}
            r={eraserSize * cursor.scale}
          />
        )}
      </svg>
      <span className="notebook-page-no">{page}</span>
      {selectedIds.size > 0 && (
        <div className="notebook-selection-bar" data-testid="notebook-selection-bar" onPointerDown={(event) => event.stopPropagation()}>
          <span>已选 {selectedIds.size} 笔</span>
          <select
            value=""
            aria-label="移到图层"
            data-testid="notebook-move-layer"
            onChange={(event) => {
              const layerId = event.target.value
              if (!layerId) return
              event.currentTarget.value = ''
              const ids = [...selectedIds]
              setSelectedIds(new Set())
              void onMoveLayer(ids, layerId)
            }}
          >
            <option value="">移到图层…</option>
            {layers.filter((layer) => !layer.locked).map((layer) => (
              <option key={layer.id} value={layer.id}>{layer.name}</option>
            ))}
          </select>
          <button
            type="button"
            className="is-danger"
            data-testid="notebook-selection-delete"
            onClick={() => {
              const ids = [...selectedIds]
              setSelectedIds(new Set())
              void onErase(ids)
            }}
          >
            删除
          </button>
          <button type="button" onClick={() => setSelectedIds(new Set())}>取消</button>
        </div>
      )}
    </section>
  )
}
