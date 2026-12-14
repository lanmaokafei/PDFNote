import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { localizeErrorMessage } from '../../utils/errors'
import { Boxes, FileText, Pencil, RefreshCw, RotateCcw, Search, Tags, Trash2 } from 'lucide-react'
import type { Card, Document } from '../../domain/card'
import { takeBoardFilter } from './pendingFilter'
import { listBoardPositions, saveBoardPositions } from '../../services/pdfnote'
import { pushUndo } from '../undo/undoStack'
import {
  isTauriRuntime,
  listCards,
  listDocuments,
  listTagStats,
  listTags,
  deleteTag,
  renameTag,
  updateCardContent,
  type TagStat,
  listTrashedCards,
  purgeExpiredTrash,
  purgeTrashedCard,
  restoreCard,
  setCardTags,
  type TrashedCard,
} from '../../services/pdfnote'
import {
  BOARD_SORTS,
  EMPTY_FILTERS,
  cardTitle,
  filterCards,
  formatDue,
  groupCards,
  insertPosition,
  stateBucket,
  sortColumns,
  tagsAfterDrop,
  type ColumnPositions,
  type BoardSort,
  type BoardFilters,
  type GroupMode,
  type SubMode,
} from './board'
import { CardEditor, type CardDraft } from '../mindmap/CardEditor'
import './BoardWorkspace.css'

interface BoardWorkspaceProps {
  /** 没有原文位置的知识卡片：切到脑图查看。 */
  onOpenMindmap: () => void
  onCardsChanged: () => void
}

/** 每列先渲染这么多，避免 1483 张卡一次性挂满 DOM。 */
const COLUMN_PAGE = 40
const COLUMN_MORE = 60
const GROUP_KEY = 'pdfnote.board.group'

const GROUP_TABS: Array<{ value: GroupMode; label: string }> = [
  { value: 'tag', label: '标签' },
  { value: 'document', label: '书目' },
  { value: 'state', label: '状态' },
]

const STATE_OPTIONS: Array<{ value: BoardFilters['state']; label: string }> = [
  { value: 'all', label: '全部状态' },
  { value: 'new', label: '新卡' },
  { value: 'learning', label: '学习中' },
  { value: 'review', label: '复习中' },
]

function readGroupMode(): GroupMode {
  try {
    const saved = window.localStorage.getItem(GROUP_KEY)
    if (saved === 'tag' || saved === 'document' || saved === 'state') return saved
  } catch {
    /* localStorage 不可用时用默认值 */
  }
  return 'tag'
}

function errorMessage(reason: unknown): string {
  return localizeErrorMessage(reason)
}

export function BoardWorkspace({ onOpenMindmap, onCardsChanged }: BoardWorkspaceProps) {
  const searchRef = useRef<HTMLInputElement>(null)
  const [cards, setCards] = useState<Card[]>([])
  // 标签管理：改名 / 删除；用量从后端汇总。
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [tagStats, setTagStats] = useState<TagStat[]>([])
  const [tagEditing, setTagEditing] = useState<string | null>(null)
  const [tagDraft, setTagDraft] = useState('')
  const [tagBusy, setTagBusy] = useState(false)
  // 编辑与排序：卡片盒不再只是只读投影。
  const [editingCard, setEditingCard] = useState<Card | null>(null)
  const [savingCard, setSavingCard] = useState(false)
  const [sort, setSort] = useState<BoardSort>(() => {
    try {
      const saved = window.localStorage.getItem('pdfnote.board.sort')
      return saved === 'updated' || saved === 'due' || saved === 'title' ? saved : 'manual'
    } catch {
      return 'manual'
    }
  })
  const [documents, setDocuments] = useState<Document[]>([])
  const [tags, setTags] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [groupMode, setGroupMode] = useState<GroupMode>(readGroupMode)
  const [subMode, setSubMode] = useState<SubMode>('none')
  const [filters, setFilters] = useState<BoardFilters>(EMPTY_FILTERS)
  const [limits, setLimits] = useState<Record<string, number>>({})
  // 挂载时取走交接位里的标签（懒加载时事件会丢）。
  useEffect(() => {
    const pending = takeBoardFilter()
    if (pending) setFilters((current) => ({ ...current, query: pending }))
  }, [])

  // 跨库搜索点标签：切到卡片盒并直接把标签填进搜索框。
  useEffect(() => {
    const handler = (event: Event) => {
      const tag = (event as CustomEvent<{ tag?: string }>).detail?.tag
      if (!tag) return
      setFilters((current) => ({ ...current, query: tag }))
    }
    window.addEventListener('pdfnote:board-filter', handler)
    return () => window.removeEventListener('pdfnote:board-filter', handler)
  }, [])

  const [dragging, setDragging] = useState<{ card: Card; columnId: string } | null>(null)
  // 列内手动顺序：columnKey -> cardId -> position；首次进入时从库里读。
  const [positions, setPositions] = useState<Record<string, ColumnPositions>>({})
  const [dropHint, setDropHint] = useState<{ columnId: string; beforeId: string | null } | null>(null)
  // dragover/drop 与 dragstart 是不同事件批次，靠 state 判断可能拿到上一帧的 null；
  // 用 ref 同步记录起点，避免第一次拖拽被忽略。
  const dragRef = useRef<{ card: Card; columnId: string } | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [busyCardId, setBusyCardId] = useState('')
  // 回收站：删除是软删除，这里负责恢复或彻底删除。
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashItems, setTrashItems] = useState<TrashedCard[]>([])
  const [trashBusy, setTrashBusy] = useState(false)

  const desktop = isTauriRuntime()

  const refresh = useCallback(async () => {
    if (!desktop) {
      setLoading(false)
      setError('卡片盒需要在桌面应用中运行')
      return
    }
    setLoading(true)
    try {
      const [nextCards, nextDocuments, nextTags] = await Promise.all([
        listCards(10_000),
        listDocuments(),
        listTags(),
      ])
      setCards(nextCards)
      setDocuments(nextDocuments)
      setTags(nextTags)
      setError('')
      setNow(Date.now())
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setLoading(false)
    }
  }, [desktop])

  const loadTagStats = useCallback(async () => {
    try {
      setTagStats(await listTagStats())
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }, [])

  async function handleRenameTag(from: string) {
    const to = tagDraft.trim()
    if (!to || to === from) {
      setTagEditing(null)
      return
    }
    setTagBusy(true)
    try {
      const affected = await renameTag(from, to)
      setNotice(`已把 #${from} 改名为 #${to}（${affected} 张卡）`)
      setTagEditing(null)
      await Promise.all([refresh(), loadTagStats()])
      onCardsChanged()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setTagBusy(false)
    }
  }

  async function handleDeleteTag(tag: string) {
    if (!window.confirm(`删除标签 #${tag}？卡片本身与内容不会受影响。`)) return
    setTagBusy(true)
    try {
      const affected = await deleteTag(tag)
      setNotice(`已删除标签 #${tag}（${affected} 张卡）`)
      await Promise.all([refresh(), loadTagStats()])
      onCardsChanged()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setTagBusy(false)
    }
  }

  const loadTrash = useCallback(async () => {
    setTrashBusy(true)
    try {
      // 打开回收站时顺手清理 30 天前的条目，不用等启动时那一次。
      await purgeExpiredTrash(30).catch(() => 0)
      setTrashItems(await listTrashedCards(300))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setTrashBusy(false)
    }
  }, [])

  const openTrash = () => {
    setTrashOpen(true)
    void loadTrash()
  }

  const restore = async (id: string) => {
    setTrashBusy(true)
    try {
      await restoreCard(id)
      await Promise.all([loadTrash(), refresh()])
      onCardsChanged()
      setNotice('已从回收站恢复 1 张卡片')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setTrashBusy(false)
    }
  }

  const purge = async (id: string) => {
    setTrashBusy(true)
    try {
      await purgeTrashedCard(id)
      await loadTrash()
      setNotice('已彻底删除 1 张卡片')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setTrashBusy(false)
    }
  }

  const emptyTrash = async () => {
    if (trashItems.length === 0) return
    if (!window.confirm(`彻底删除回收站里的 ${trashItems.length} 张卡片？此操作不可撤销。`)) return
    setTrashBusy(true)
    try {
      for (const item of trashItems) await purgeTrashedCard(item.card.id)
      await loadTrash()
      setNotice(`已清空回收站（${trashItems.length} 张）`)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setTrashBusy(false)
    }
  }

  // ⌘K：聚焦卡片盒搜索。
  useEffect(() => {
    const handler = () => {
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    window.addEventListener('pdfnote:focus-search', handler)
    return () => window.removeEventListener('pdfnote:focus-search', handler)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  // 换分组或过滤条件时回到首屏，避免上一列展开到 500 张后换组仍然很长。
  useEffect(() => {
    setLimits({})
    setDropTarget(null)
  }, [groupMode, subMode, filters])

  const documentTitles = useMemo(
    () => new Map(documents.map((document) => [document.id, document.title])),
    [documents],
  )

  const allTags = useMemo(() => {
    const merged = new Set(tags)
    for (const card of cards) for (const tag of card.tags) merged.add(tag)
    return [...merged].sort((left, right) => left.localeCompare(right, 'zh-CN'))
  }, [cards, tags])

  useEffect(() => {
    void listBoardPositions().then((rows) => {
      setPositions((current) => {
        const next = { ...current }
        for (const row of rows) next[row.columnKey] = { ...(next[row.columnKey] ?? {}), [row.cardId]: row.position }
        return next
      })
    }).catch(() => undefined)
  }, [])

  const filtered = useMemo(() => filterCards(cards, filters, now), [cards, filters, now])
  const columns = useMemo(
    () => sortColumns(
      groupCards(filtered, {
        mode: groupMode,
        subMode,
        documents,
        tags: groupMode === 'tag' ? allTags : [],
      }),
      sort,
      positions,
    ),
    [allTags, documents, filtered, groupMode, positions, sort, subMode],
  )

  const stats = useMemo(() => {
    const tagged = cards.filter((card) => card.tags.length > 0).length
    const due = cards.filter((card) => {
      const time = Date.parse(card.due)
      return !Number.isNaN(time) && time <= now
    }).length
    return { total: cards.length, tagged, untagged: cards.length - tagged, due }
  }, [cards, now])

  function changeGroupMode(next: GroupMode) {
    setGroupMode(next)
    try {
      window.localStorage.setItem(GROUP_KEY, next)
    } catch {
      /* 存不下不影响使用 */
    }
  }

  async function saveCardContent(draft: CardDraft): Promise<boolean> {
    if (!editingCard || savingCard) return false
    setSavingCard(true)
    try {
      const updated = await updateCardContent({
        id: editingCard.id,
        question: draft.question,
        excerpt: draft.excerpt,
        user_note: draft.user_note,
        link_aliases: draft.link_aliases,
      })
      setCards((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      setEditingCard(null)
      setNotice('卡片内容已保存')
      onCardsChanged()
      return true
    } catch (reason) {
      setError(`保存失败：${errorMessage(reason)}`)
      return false
    } finally {
      setSavingCard(false)
    }
  }

  function openCard(card: Card) {
    if (card.source_ref) {
      window.dispatchEvent(new CustomEvent('pdfnote:open-source', {
        detail: { documentId: card.source_ref.document_id, page: card.source_ref.page },
      }))
      return
    }
    // 知识卡片没有原文可回，交给脑图查看（那里有完整卡片与 AI 解析）。
    onOpenMindmap()
  }

  async function applyTags(
    card: Card,
    next: string[],
    targetLabel: string,
    placement?: { columnId: string; position: number; previous: number },
  ) {
    setBusyCardId(card.id)
    const previous = [...card.tags]
    const applyPosition = async (value: number) => {
      if (!placement) return
      setPositions((current) => ({
        ...current,
        [placement.columnId]: { ...(current[placement.columnId] ?? {}), [card.id]: value },
      }))
      await saveBoardPositions([{ columnKey: placement.columnId, cardId: card.id, position: value }])
    }
    try {
      const updated = await setCardTags(card.id, next)
      setCards((current) => current.map((item) => (item.id === card.id ? updated : item)))
      if (placement) await applyPosition(placement.position)
      // 标签是一次 set_card_tags 写库（原子替换），撤销就是把这组标签再写回去。
      pushUndo({
        label: placement ? '移动卡片并调整顺序' : '调整标签',
        undo: async () => {
          const back = await setCardTags(card.id, previous)
          setCards((current) => current.map((item) => (item.id === card.id ? back : item)))
          if (placement) await applyPosition(placement.previous)
          onCardsChanged()
        },
        redo: async () => {
          const again = await setCardTags(card.id, next)
          setCards((current) => current.map((item) => (item.id === card.id ? again : item)))
          if (placement) await applyPosition(placement.position)
          onCardsChanged()
        },
      })
      setNotice(`已归入 ${targetLabel}（⌘Z 可撤销）`)
      onCardsChanged()
    } catch (reason) {
      setError(`标签保存失败：${errorMessage(reason)}`)
    } finally {
      setBusyCardId('')
    }
  }

  function columnById(id: string) {
    return columns.find((column) => column.id === id)
  }

  /** 同列换位：写入新位置，并登记一步可撤销。 */
  function reorderInColumn(card: Card, columnId: string, beforeId: string | null) {
    const column = columnById(columnId)
    const ordered = (column?.cards ?? []).filter((item) => item.id !== card.id)
    const nextPosition = insertPosition(ordered, positions[columnId], beforeId)
    const previousPosition = positions[columnId]?.[card.id] ?? card.sort_order
    const apply = (value: number) => {
      setPositions((current) => ({
        ...current,
        [columnId]: { ...(current[columnId] ?? {}), [card.id]: value },
      }))
      void saveBoardPositions([{ columnKey: columnId, cardId: card.id, position: value }]).catch(() => undefined)
    }
    apply(nextPosition)
    pushUndo({
      label: '调整卡片顺序',
      undo: async () => apply(previousPosition),
      redo: async () => apply(nextPosition),
    })
  }

  function handleDrop(targetColumnId: string, targetLabel: string, beforeId: string | null = null) {
    setDropTarget(null)
    setDropHint(null)
    const active = dragRef.current
    // 有些环境（含自动化拖拽）不会补发 dragend，这里主动收尾，避免卡片一直半透明。
    dragRef.current = null
    setDragging(null)
    if (!active) return

    // 同列：只调整顺序，不动标签（非手动模式没有顺序语义，直接忽略）。
    if (active.columnId === targetColumnId) {
      if (sort === 'manual') reorderInColumn(active.card, targetColumnId, beforeId)
      return
    }

    const next = tagsAfterDrop(active.card, active.columnId, targetColumnId)
    if (!next) {
      setNotice('「未分组」是自动收纳列，不能拖进去')
      return
    }
    const before = [...active.card.tags].sort((left, right) => left.localeCompare(right, 'zh-CN'))
    if (next.join('\u0000') === before.join('\u0000')) return

    let placement: { columnId: string; position: number; previous: number } | undefined
    if (sort === 'manual') {
      const column = columnById(targetColumnId)
      const ordered = (column?.cards ?? []).filter((item) => item.id !== active.card.id)
      placement = {
        columnId: targetColumnId,
        position: insertPosition(ordered, positions[targetColumnId], beforeId),
        previous: positions[targetColumnId]?.[active.card.id] ?? active.card.sort_order,
      }
    }
    void applyTags(active.card, next, targetLabel, placement)
  }

  const canDrag = groupMode === 'tag' && !busyCardId
  const dragActive = canDrag && dragging !== null

  return (
    <div className="board">
      <header className="board-heading">
        <div>
          <p className="board-eyebrow">CARD BOX</p>
          <h1>卡片盒</h1>
          <p>
            按标签、书目与复习状态分栏。拖动卡片到另一个标签列即可重新归类；点卡片回到原文位置。
          </p>
        </div>
        <div className="board-stats">
          <div><span>卡片</span><strong>{stats.total}</strong></div>
          <div><span>已打标签</span><strong>{stats.tagged}</strong></div>
          <div><span>未分组</span><strong>{stats.untagged}</strong></div>
          <div><span>待复习</span><strong>{stats.due}</strong></div>
        </div>
      </header>

      <div className="board-toolbar">
        <label className="board-search">
          <Search size={14} strokeWidth={1.8} />
          <input
            ref={searchRef}
            type="search"
            value={filters.query}
            placeholder="搜索问题、摘录、笔记或标签"
            aria-label="搜索卡片"
            data-testid="board-search"
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
          />
        </label>

        <div className="board-segments" role="tablist" aria-label="分组方式">
          {GROUP_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={groupMode === tab.value}
              data-testid={`board-group-${tab.value}`}
              className={groupMode === tab.value ? 'is-active' : ''}
              onClick={() => changeGroupMode(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <label className="board-select">
          <span>二级</span>
          <select
            value={subMode}
            data-testid="board-sub"
            aria-label="二级分组"
            onChange={(event) => setSubMode(event.target.value as SubMode)}
          >
            <option value="none">不分</option>
            <option value="tag">标签</option>
            <option value="document">书目</option>
          </select>
        </label>

        <label className="board-select">
          <span>排序</span>
          <select
            value={sort}
            data-testid="board-sort"
            aria-label="卡片排序"
            onChange={(event) => {
              const next = event.target.value as BoardSort
              setSort(next)
              try {
                window.localStorage.setItem('pdfnote.board.sort', next)
              } catch {
                /* 存不下不影响使用 */
              }
            }}
          >
            {BOARD_SORTS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>

        <label className="board-select">
          <span>书目</span>
          <select
            value={filters.documentId ?? ''}
            data-testid="board-doc"
            aria-label="按书目过滤"
            onChange={(event) => setFilters((current) => ({ ...current, documentId: event.target.value || null }))}
          >
            <option value="">全部</option>
            {documents.map((document) => (
              <option key={document.id} value={document.id}>{document.title}</option>
            ))}
          </select>
        </label>

        <label className="board-select">
          <span>标签</span>
          <select
            value={filters.tag ?? ''}
            data-testid="board-tag"
            aria-label="按标签过滤"
            onChange={(event) => setFilters((current) => ({ ...current, tag: event.target.value || null }))}
          >
            <option value="">全部</option>
            {allTags.map((tag) => <option key={tag} value={tag}>#{tag}</option>)}
          </select>
        </label>

        <label className="board-select">
          <span>状态</span>
          <select
            value={filters.state}
            data-testid="board-state"
            aria-label="按复习状态过滤"
            onChange={(event) => setFilters((current) => ({
              ...current,
              state: event.target.value as BoardFilters['state'],
            }))}
          >
            {STATE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>

        <button
          type="button"
          className={`board-toggle${filters.dueOnly ? ' is-active' : ''}`}
          data-testid="board-due"
          aria-pressed={filters.dueOnly}
          onClick={() => setFilters((current) => ({ ...current, dueOnly: !current.dueOnly }))}
        >
          只看待复习
        </button>

        <button
          type="button"
          className="board-toggle"
          data-testid="board-trash"
          title="回收站：删除的卡片保留 30 天"
          onClick={openTrash}
        >
          <Trash2 size={13} strokeWidth={1.8} />
          回收站
        </button>

        <button
          type="button"
          className="board-refresh"
          data-testid="board-refresh"
          title="重新载入卡片"
          aria-label="重新载入卡片"
          onClick={() => void refresh()}
          disabled={loading}
        >
          <RefreshCw size={14} strokeWidth={1.8} className={loading ? 'is-spinning' : ''} />
        </button>

        <button
          type="button"
          className="board-refresh"
          data-testid="board-tag-manage"
          title="标签管理：改名或删除标签"
          aria-label="标签管理"
          onClick={() => {
            setTagManagerOpen(true)
            void loadTagStats()
          }}
          disabled={!desktop}
        >
          <Tags size={14} strokeWidth={1.8} />
        </button>
      </div>

      {error && <p className="board-banner is-error" role="alert">{error}</p>}
      {notice && <p className="board-banner is-notice" role="status">{notice}</p>}
      {!loading && cards.length > 0 && filtered.length === 0 && (
        <p className="board-banner is-empty">
          没有符合条件的卡片。
          <button type="button" onClick={() => setFilters(EMPTY_FILTERS)}>清除筛选</button>
        </p>
      )}

      {loading && cards.length === 0 ? (
        <div className="board-loading"><span /><strong>正在整理卡片盒…</strong></div>
      ) : cards.length === 0 && !error ? (
        <div className="board-empty">
          <Boxes size={30} strokeWidth={1.4} />
          <h2>卡片盒还是空的</h2>
          <p>在 PDF 里划重点、做脑图或导入 Anki 牌组后，卡片会按标签自动归档到这里。</p>
        </div>
      ) : (
        <div className="board-columns" data-testid="board-columns">
          {columns.map((column) => {
            const limit = limits[column.id] ?? COLUMN_PAGE
            let budget = limit
            const renderCard = (card: Card) => {
              const source = card.source_ref
              const documentTitle = source ? documentTitles.get(source.document_id) ?? '未知文档' : ''
              const title = cardTitle(card)
              const excerpt = card.excerpt.trim()
              const due = formatDue(card.due, now)
              return (
                <article
                  key={card.id}
                  className={`board-card${dragging?.card.id === card.id ? ' is-dragging' : ''}${
                    dropHint?.columnId === column.id && dropHint.beforeId === card.id ? ' is-drop-before' : ''
                  }`}
                  data-card-id={card.id}
                  data-card-tags={card.tags.join(',')}
                  draggable={canDrag}
                  role="button"
                  tabIndex={0}
                  title={source ? `回到 ${documentTitle} 第 ${source.page} 页` : '在脑图中查看这张知识卡片'}
                  onDragStart={(event) => {
                    const origin = { card, columnId: column.id }
                    dragRef.current = origin
                    setDragging(origin)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', card.id)
                  }}
                  onDragOver={(event) => {
                    if (!canDrag || !dragRef.current || sort !== 'manual') return
                    event.preventDefault()
                    event.stopPropagation()
                    event.dataTransfer.dropEffect = 'move'
                    const rect = event.currentTarget.getBoundingClientRect()
                    const after = event.clientY > rect.top + rect.height / 2
                    const list = column.cards
                    const index = list.findIndex((item) => item.id === card.id)
                    const beforeId = after ? (list[index + 1]?.id ?? null) : card.id
                    setDropHint({ columnId: column.id, beforeId })
                    if (dropTarget !== column.id) setDropTarget(column.id)
                  }}
                  onDrop={(event) => {
                    if (!canDrag || !dragRef.current) return
                    event.preventDefault()
                    event.stopPropagation()
                    // 直接按落点算插入位：dragover 的 state 可能与 drop 同一批事件，读 dropHint 会拿到旧值。
                    const rect = event.currentTarget.getBoundingClientRect()
                    const after = event.clientY > rect.top + rect.height / 2
                    const list = column.cards
                    const index = list.findIndex((item) => item.id === card.id)
                    const beforeId = after ? (list[index + 1]?.id ?? null) : card.id
                    handleDrop(column.id, column.label, sort === 'manual' ? beforeId : null)
                  }}
                  onDragEnd={() => {
                    dragRef.current = null
                    setDragging(null)
                    setDropTarget(null)
                  }}
                  onClick={() => openCard(card)}
                  onDoubleClick={(event) => {
                    event.preventDefault()
                    setEditingCard(card)
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    openCard(card)
                  }}
                >
                  <header>
                    <span className={`board-state is-${stateBucket(card.review_state)}`} aria-hidden="true" />
                    <h4>{title}</h4>
                    <button
                      type="button"
                      className="board-card-edit"
                      data-testid="board-card-edit"
                      title="编辑卡片内容"
                      aria-label={`编辑 ${title}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        setEditingCard(card)
                      }}
                    >
                      <Pencil size={12} strokeWidth={1.9} />
                    </button>
                  </header>
                  {excerpt && excerpt !== title && <p className="board-card-excerpt">{excerpt}</p>}
                  <div className="board-card-meta">
                    {source && (
                      <span className="board-card-source">
                        <FileText size={10} strokeWidth={1.8} />
                        {documentTitle} · P{source.page}
                      </span>
                    )}
                    {card.tags.slice(0, 3).map((tag) => (
                      <span className="board-card-tag" key={tag}>#{tag}</span>
                    ))}
                    {card.tags.length > 3 && <span className="board-card-tag">+{card.tags.length - 3}</span>}
                    {due && <span className="board-card-due">{due}</span>}
                  </div>
                </article>
              )
            }
            return (
              <section
                key={column.id}
                className={`board-column${dropTarget === column.id ? ' is-drop' : ''}`}
                data-column-id={column.id}
                data-column-label={column.label}
                onDragOver={(event) => {
                  if (!canDrag || !dragRef.current) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  if (dropTarget !== column.id) setDropTarget(column.id)
                  if (sort === 'manual' && dropHint?.columnId !== column.id) {
                    setDropHint({ columnId: column.id, beforeId: null })
                  }
                }}
                onDrop={(event) => {
                  if (!canDrag || !dragRef.current) return
                  event.preventDefault()
                  handleDrop(column.id, column.label, dropHint?.columnId === column.id ? dropHint.beforeId : null)
                }}
              >
                <header>
                  <strong>{column.label}</strong>
                  <span>{column.hint}</span>
                </header>
                <div className="board-column-body">
                  {column.subgroups.length > 0
                    ? column.subgroups.map((group) => {
                        if (budget <= 0) return null
                        const slice = group.cards.slice(0, budget)
                        budget -= slice.length
                        return (
                          <div className="board-subgroup" key={group.id} data-subgroup-id={group.id}>
                            <h5>
                              {group.label}
                              <span>{group.cards.length}</span>
                            </h5>
                            {slice.map(renderCard)}
                            {group.cards.length > slice.length && (
                              <p className="board-subgroup-more">还有 {group.cards.length - slice.length} 张</p>
                            )}
                          </div>
                        )
                      })
                    : column.cards.slice(0, budget).map(renderCard)}
                  {dropHint?.columnId === column.id && dropHint.beforeId === null && (
                    <div className="board-drop-end" aria-hidden="true" />
                  )}
                </div>
                {column.cards.length > limit && (
                  <button
                    type="button"
                    className="board-more"
                    onClick={() => setLimits((current) => ({ ...current, [column.id]: limit + COLUMN_MORE }))}
                  >
                    再显示 {Math.min(COLUMN_MORE, column.cards.length - limit)} 张
                    <span>共 {column.cards.length} 张</span>
                  </button>
                )}
              </section>
            )
          })}
        </div>
      )}

      {trashOpen && (
        <div className="board-modal-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !trashBusy) setTrashOpen(false)
        }}>
          <section className="board-modal" role="dialog" aria-modal="true" aria-labelledby="board-trash-title" data-testid="board-trash-modal">
            <header>
              <div>
                <small>TRASH</small>
                <h2 id="board-trash-title">回收站</h2>
              </div>
              <button type="button" onClick={() => setTrashOpen(false)} disabled={trashBusy} aria-label="关闭回收站">×</button>
            </header>
            <p className="board-modal-intro">
              删除的卡片会在这里保留 30 天，恢复后回到原来的画布位置；彻底删除不可撤销。
            </p>
            {trashBusy && <p className="board-modal-empty">正在读取回收站…</p>}
            {!trashBusy && trashItems.length === 0 && (
              <p className="board-modal-empty" data-testid="board-trash-empty">回收站是空的。</p>
            )}
            {!trashBusy && trashItems.length > 0 && (
              <ul className="board-trash-list" data-testid="board-trash-list">
                {trashItems.map((item) => (
                  <li key={item.card.id}>
                    <div className="board-trash-text">
                      <strong>{cardTitle(item.card)}</strong>
                      <span>
                        删除于 {new Date(item.deletedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        {item.card.source_ref?.page ? ` · 第 ${item.card.source_ref.page} 页` : ''}
                      </span>
                    </div>
                    <div className="board-trash-actions">
                      <button type="button" data-testid="board-trash-restore" onClick={() => void restore(item.card.id)} disabled={trashBusy}>
                        <RotateCcw size={13} strokeWidth={1.8} /> 恢复
                      </button>
                      <button type="button" className="is-danger" data-testid="board-trash-purge" onClick={() => void purge(item.card.id)} disabled={trashBusy}>
                        彻底删除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <footer>
              <button type="button" onClick={() => void emptyTrash()} disabled={trashBusy || trashItems.length === 0}>
                清空回收站
              </button>
              <span />
              <button type="button" onClick={() => setTrashOpen(false)} disabled={trashBusy}>关闭</button>
            </footer>
          </section>
        </div>
      )}

      {editingCard && (
        <CardEditor
          card={editingCard}
          busy={savingCard}
          onClose={() => setEditingCard(null)}
          onSave={saveCardContent}
        />
      )}

      {tagManagerOpen && (
        <div className="board-modal-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !tagBusy) setTagManagerOpen(false)
        }}>
          <section className="board-modal" role="dialog" aria-modal="true" aria-labelledby="tag-manager-title" data-testid="tag-manager">
            <header>
              <div>
                <small>TAGS</small>
                <h2 id="tag-manager-title">标签管理</h2>
              </div>
              <button type="button" onClick={() => setTagManagerOpen(false)} disabled={tagBusy} aria-label="关闭标签管理">×</button>
            </header>
            <p className="board-modal-intro">改名会合并到目标标签（同一张卡不会重复）；删除只解除标签关系，不动卡片内容。</p>
            {tagStats.length === 0 ? (
              <p className="board-modal-empty" data-testid="tag-manager-empty">还没有任何标签。把卡片拖到标签列就会创建。</p>
            ) : (
              <ul className="board-tag-list" data-testid="tag-manager-list">
                {tagStats.map((item) => (
                  <li key={item.tag}>
                    {tagEditing === item.tag ? (
                      <input
                        className="board-tag-input"
                        data-testid="tag-manager-input"
                        value={tagDraft}
                        autoFocus
                        maxLength={24}
                        onChange={(event) => setTagDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            void handleRenameTag(item.tag)
                          }
                          if (event.key === 'Escape') setTagEditing(null)
                        }}
                      />
                    ) : (
                      <span className="board-tag-name">#{item.tag}</span>
                    )}
                    <em>{item.count} 张</em>
                    <div className="board-tag-actions">
                      <button
                        type="button"
                        data-testid="tag-manager-rename"
                        disabled={tagBusy}
                        onClick={() => {
                          setTagEditing(item.tag)
                          setTagDraft(item.tag)
                        }}
                        title="重命名"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="is-danger"
                        data-testid="tag-manager-delete"
                        disabled={tagBusy}
                        onClick={() => void handleDeleteTag(item.tag)}
                        title="删除标签"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <footer>
              <span />
              <button type="button" onClick={() => setTagManagerOpen(false)} disabled={tagBusy}>关闭</button>
            </footer>
          </section>
        </div>
      )}

      {dragActive && groupMode === 'tag' && (
        <p className="board-drag-hint" role="status">松手归入目标标签列</p>
      )}
    </div>
  )
}
