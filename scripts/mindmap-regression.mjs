import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'

/**
 * 复现 React #185：mock Tauri IPC，打开文档进入「左 PDF 右脑图」工作台，
 * 观察内嵌脑图（defaultViewport zoom 0.9）是否触发 Maximum update depth exceeded。
 * 运行前需 dev server（npm run dev -- --host 127.0.0.1）。
 */
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
const problems = []

page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`))
page.on('console', (message) => {
  if (message.type() === 'error') problems.push(`console: ${message.text()}`)
})

const baseCard = {
  source_ref: null,
  tags: [],
  user_note: '',
  excerpt_image: null,
  link_aliases: '',
  parent_id: null,
  sort_order: 0,
  collapsed: false,
  stability: 0,
  difficulty: 0,
  elapsed_days: 0,
  scheduled_days: 0,
  learning_steps: 0,
  due: '2026-11-03T00:00:00.000Z',
  last_review: null,
  reps: 0,
  lapses: 0,
  review_state: 'new',
  surface_pdf: false,
  surface_mindmap: true,
  surface_review: true,
  created_at: '2026-11-03T00:00:00.000Z',
  updated_at: '2026-11-03T00:00:00.000Z',
}

const CARD_COUNT = Number(process.env.CARD_COUNT ?? 3)
// 1x1 PNG，模拟带公式截图的卡片节点（图片会改变节点高度）。
const THUMB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const cards = Array.from({ length: CARD_COUNT }, (_, index) => ({
  ...baseCard,
  id: `c${index + 1}`,
  // NO_QUESTION=1 模拟 PDF 划重点建的卡（有摘录、没有 question）；
  // 同时让第 3 张三者全空，用来验证「纯结构节点禁用 AI」这一支。
  question: process.env.NO_QUESTION === '1' && (index === 0 || index === 2)
    ? ''
    : `概念卡片 ${index + 1}：心肌梗死与再灌注策略`,
  excerpt: index === 0
    ? 'H = -\\sum_{i=1}^{n} P(x_i) \\log_2 P(x_i)'
    : index === 1
      ? '熵的定义是 $H = -\\sum p \\log p$，单位 bit。'
      : index % 3 === 0
        ? '典型胸痛 + ST 段改变 + 心肌酶升高，需要尽快再灌注。'
        : '',
  excerpt_image: index % 4 === 0 ? THUMB : null,
  source_ref: index === 0
    ? { document_id: 'doc1', page: 1, bbox: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } }
    : null,
  // ARRANGE_FOREST=1 模拟「26 张互不相连的卡片」，复现自动整理变成长条的旧问题。
  parent_id: process.env.ARRANGE_FOREST === '1'
    ? null
    : index === 0 ? null : `c${Math.max(1, Math.floor(index / 3) + 1)}`,
  sort_order: index,
  // BOARD=1：给卡片分配标签与复习状态，验证卡片盒的分栏、过滤与拖拽改标签。
  tags: process.env.BOARD === '1'
    ? (index % 4 === 0
      ? ['心内']
      : index % 4 === 1
        ? ['心内', '药理']
        : index % 4 === 2
          ? ['药理']
          : [])
    : [],
  review_state: process.env.BOARD === '1'
    ? (index % 3 === 0 ? 'review' : index % 3 === 1 ? 'learning' : 'new')
    : 'new',
}))

/**
 * STEP=thumb-virtual 需要一本多页文档：现场拼一份最简 PDF（空页），
 * 这样不必把 500MB 的 test-large.pdf 塞进 mock 的 base64。
 */
function buildBlankPdf(pageCount) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>']
  const kids = Array.from({ length: pageCount }, (_, index) => `${3 + index * 2} 0 R`).join(' ')
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`)
  for (let index = 0; index < pageCount; index += 1) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents ${4 + index * 2} 0 R /Resources << >> >>`)
    objects.push('<< /Length 1 >>\nstream\n\nendstream')
  }
  let body = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((text, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += `${index + 1} 0 obj\n${text}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return body
}

const virtualPageCount = Number(process.env.THUMB_PAGES ?? 0)
const underlineSeed = process.env.STEP === 'underline'
const pdfBytes = virtualPageCount > 0
  ? Buffer.from(buildBlankPdf(virtualPageCount), 'latin1')
  : readFileSync(new URL(process.env.SCAN ? '../test-fixtures/scan.pdf' : '../test-fixtures/mini.pdf', import.meta.url))
const pdfBase64 = pdfBytes.toString('base64')

const document = {
  id: 'doc1',
  title: '测试教材',
  stored_path: 'pdfs/mini.pdf',
  original_path: null,
  content_hash: 'hash',
  file_size: pdfBytes.length,
  page_count: virtualPageCount > 0 ? virtualPageCount : 1,
  file_status: 'ready',
  last_page: 1,
  created_at: '2026-11-03T00:00:00.000Z',
  updated_at: '2026-11-03T00:00:00.000Z',
}

await page.addInitScript(({ cards, document, pdfBase64, dense, canvasPref, emptyDocCanvas, styleLink, board, recallSeed, clozeSeed, underlineSeed, readingSeedPass, readingSeedNote, aiReady }) => {
  const bytes = Uint8Array.from(atob(pdfBase64), (char) => char.charCodeAt(0))
  const cardState = cards.map((card) => ({ ...card }))
  window.__documentTitle = () => document.title
  // 回收站：删除只把卡片挪到这里，恢复时放回原数组（与后端软删除一致）。
  const trashState = []
  window.__trashState = trashState
  // STEP=underline：把新建卡片的标注也登记进 list_annotations，界面上能看到刚划的线。
  const createdAnnotations = []
  window.__createdAnnotations = createdAnnotations
  // 关联链接：可增删，反向链接面板依赖它。
  const linkState = styleLink
    ? [{ id: 'link-1', source_card_id: 'c1', target_card_id: 'c2', label: '', created_at: '2026-11-03T00:00:00.000Z' }]
    : []
  window.__linkState = linkState
  // 文档回收站（独立于卡片回收站）。
  const docTrash = []
  window.__docTrash = docTrash
  const noteState = []
  window.__noteState = noteState
  const digestNotes = []
  window.__digestNotes = digestNotes
  window.__synthesizeDepth = null
  window.__chunkDepth = null
  window.__lastOutline = null
  const layoutState = []
  window.__layoutState = layoutState
  const inkState = []
  window.__inkState = inkState
  // 0.36.0：笔记本、图层、笔记本墨迹
  const notebookState = []
  const layerState = []
  const notebookInkState = []
  window.__notebookState = notebookState
  window.__layerState = layerState
  window.__notebookInkState = notebookInkState
  // 0.38.0：画布涂鸦与卡片图层
  const canvasInkState = []
  const layerMemberState = []
  window.__canvasInkState = canvasInkState
  window.__layerMemberState = layerMemberState
  // 全局 main 画布自带一个图层，和真机 createLayer 的行为一致。
  layerState.push({
    id: 'canvas-layer-1',
    scope: 'canvas',
    owner_id: 'main',
    name: '主层',
    visible: true,
    locked: false,
    sort_order: 0,
    created_at: '2026-11-09T00:00:00.000Z',
  })
  // RECALL_SEED=1：预置一条手写与一条留白，验证文档回忆会把它们一起藏起来。
  if (recallSeed) {
    inkState.push({
      id: 'ink-seed',
      document_id: 'doc1',
      page: 1,
      bbox: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      style: { color: '#d94f3d', width: 0.004, points: [[0.2, 0.2], [0.35, 0.3]] },
      created_at: '2026-11-04T00:00:00.000Z',
      updated_at: '2026-11-04T00:00:00.000Z',
    })
    noteState.push({
      id: 'note-seed',
      document_id: 'doc1',
      page: 1,
      anchor_y: 0.3,
      content: '页边草稿：回忆时应该一起隐藏。',
      collapsed: false,
      color: 'amber',
      created_at: '2026-11-04T00:00:00.000Z',
      updated_at: '2026-11-04T00:00:00.000Z',
    })
  }
  // 0.20.0 多画布：每张画布有自己的 mindmap_layout 成员；main 装全部种子卡片。
  const canvasState = [
    { id: 'main', document_id: null, name: '默认画布', created_at: '2026-11-03T00:00:00.000Z', updated_at: '2026-11-03T00:00:00.000Z' },
    { id: 'doc-canvas', document_id: 'doc1', name: '本书脑图 A', created_at: '2026-11-04T00:00:00.000Z', updated_at: '2026-11-04T00:00:00.000Z' },
    { id: 'book-canvas-b', document_id: 'doc1', name: '本书脑图 B', created_at: '2026-11-05T00:00:00.000Z', updated_at: '2026-11-05T00:00:00.000Z' },
  ]
  // EMPTY_DOC_CANVAS=1：模拟「这本 PDF 还没有自己的画布」（新导入 / 旧版本数据），
  // 用来验证打开时会自动补建并选中专属画布。
  if (emptyDocCanvas) {
    for (let index = canvasState.length - 1; index >= 0; index -= 1) {
      if (canvasState[index].document_id === document.id) canvasState.splice(index, 1)
    }
  }
  // CANVAS_PREF=none 时不预置画布偏好，让页面走「没有偏好」的解析分支。
  if (canvasPref && canvasPref !== 'none') {
    try { localStorage.setItem(`pdfnote.mindmap.canvas.${document.id}`, canvasPref) } catch { /* ignore */ }
  }
  const layoutMembership = {
    main: cards.map((card) => card.id),
    'doc-canvas': cards.slice(0, 2).map((card) => card.id),
    // B 画布只放第二张卡：用来验证 PDF 标注会跟着画布切换（ann-1 属于 c1）。
    'book-canvas-b': cards.slice(1, 2).map((card) => card.id),
  }
  window.__canvasState = canvasState
  window.__layoutMembership = layoutMembership
  window.__canvasOps = []
  window.__ankiImportInputs = []
  window.__clearCanvasIds = []
  window.__clearModes = []
  // 模拟真实的 AI 解析：多段长解释，写回笔记后必须能展开并靠滚动条查看。
  const explainText = [
    '是什么：信息熵度量随机变量的不确定性，是编码长度的理论下界。',
    '为什么：概率分布越均匀，平均意外程度越高，熵也就越大。',
    ...Array.from({ length: 14 }, (_, index) =>
      `要点 ${index + 1}：在第 ${index + 1} 类情形下，交叉熵与相对熵的差决定了编码冗余；` +
      '实际应用中要注意样本量不足带来的估计偏差，以及不同对数底对应的单位换算。'),
    '怎么用：先估计分布，再计算每个符号的最优码长，最后与等长编码比较压缩率。',
    '易错点：把熵和方差混为一谈；忽略对数底导致 bit 与 nat 混用。',
  ].join('\n')
  // 两遍阅读：状态放 sessionStorage，刷新页面后仍能读到，用来验证「关掉再打开还记得」。
  const readingKey = 'mock-reading-state'
  const readStored = () => {
    try {
      return JSON.parse(sessionStorage.getItem(readingKey) ?? 'null')
    } catch {
      return null
    }
  }
  let readingState = readStored() ?? {
    documentId: document.id,
    pass: readingSeedPass ? Number(readingSeedPass) : 1,
    recallNote: readingSeedNote ?? '',
    updatedAt: '',
  }
  const storeReading = () => {
    try {
      sessionStorage.setItem(readingKey, JSON.stringify(readingState))
    } catch {
      // 忽略：内存里仍然是最新状态
    }
  }
  window.__readingState = () => readingState

  const handlers = {
    get_bootstrap_status: () => ({ database_ready: true, schema_version: 6, document_count: 1, card_count: cardState.length }),
    list_mindmap_skeleton: (args) => {
      const canvasId = args?.canvasId ?? 'main'
      const ids = layoutMembership[canvasId] ?? []
      const counts = new Map()
      const inbound = new Map()
      for (const card of cardState) {
        if (card.parent_id && ids.includes(card.id)) counts.set(card.parent_id, (counts.get(card.parent_id) ?? 0) + 1)
      }
      for (const link of linkState) {
        if (ids.includes(link.target_card_id) && ids.includes(link.source_card_id)) {
          inbound.set(link.target_card_id, (inbound.get(link.target_card_id) ?? 0) + 1)
        }
      }
      window.__skeletonCalls = (window.__skeletonCalls ?? 0) + 1
      return ids.map((id, index) => {
        const card = cardState.find((item) => item.id === id)
        if (!card) return null
        const seeded = cards.findIndex((item) => item.id === id)
        const isSeededOnMain = seeded >= 0 && canvasId === 'main'
        let x
        let y
        if (dense && seeded >= 0) {
          x = 80 + (seeded % 24) * 300
          y = 80 + Math.floor(seeded / 24) * 190
        } else {
          x = isSeededOnMain ? 80 + seeded * 260 : 80 + (index % 6) * 280
          y = isSeededOnMain ? 80 + (cards[seeded].parent_id ? 160 : 0) : 80 + Math.floor(index / 6) * 200
        }
        return {
          id: card.id,
          parent_id: card.parent_id ?? null,
          sort_order: card.sort_order ?? 0,
          collapsed: Boolean(card.collapsed),
          title: card.question || card.excerpt?.slice(0, 80) || '未命名卡片',
          document_id: card.document_id ?? null,
          page: card.page ?? null,
          x,
          y,
          has_image: Boolean(card.excerpt_image),
          child_count: counts.get(card.id) ?? 0,
          inbound_count: inbound.get(card.id) ?? 0,
        }
      }).filter(Boolean)
    },
    list_cards_by_ids: (args) => {
      const ids = args?.ids ?? []
      const includeImages = Boolean(args?.includeImages)
      return ids.map((id) => cardState.find((card) => card.id === id)).filter(Boolean).map((card) => ({
        ...card,
        excerpt_image: includeImages ? card.excerpt_image : null,
      }))
    },
    get_card_image: (args) => cardState.find((card) => card.id === args?.cardId)?.excerpt_image ?? null,
    list_card_links_for_cards: (args) => {
      const ids = new Set(args?.ids ?? [])
      return linkState.filter((link) => ids.has(link.source_card_id) && ids.has(link.target_card_id))
    },
    list_cards: () => { window.__listCardsCalls = (window.__listCardsCalls ?? 0) + 1; return cardState },
    list_cards_by_document: () => { window.__docCardsCalls = (window.__docCardsCalls ?? 0) + 1; return cardState },
    set_card_collapsed: (args) => {
      const card = cardState.find((item) => item.id === args?.id)
      if (card) card.collapsed = Boolean(args?.collapsed)
      return card ?? null
    },
    list_documents: () => (docTrash.length > 0 ? [] : [document]),
    trash_document: () => { docTrash.push({ document, deletedAt: new Date().toISOString() }); return null },
    list_trashed_documents: () => docTrash.map((item) => ({ ...item })),
    restore_document: () => { docTrash.length = 0; return document },
    purge_document: () => { docTrash.length = 0; return null },
    purge_expired_document_trash: () => 0,
    delete_document: () => null,
    list_due_cards: () => [],
    list_book_notes: () => digestNotes,
    analyze_book_chunk: (args) => {
      const input = args?.input ?? {}
      window.__chunkDepth = input.depth ?? null
      const pages = input.pages ?? []
      const note = {
        chunk_index: input.chunk_index,
        page_start: pages[0]?.page ?? 1,
        page_end: pages[pages.length - 1]?.page ?? 1,
        summary: '这一块讲熵的定义',
        items: [{
          kind: '定义',
          title: '信息熵',
          excerpt: 'H = -sum p log p',
          page: pages[0]?.page ?? 1,
          aliases: 'entropy',
        }],
        pages,
      }
      digestNotes.push(note)
      return note
    },
    synthesize_book: (args) => {
      const depth = Math.min(5, Math.max(1, Number(args?.depth ?? 2)))
      window.__synthesizeDepth = depth
      const make = (level) => ({
        title: level === 1 ? '背景' : `第 ${level} 层节点`,
        excerpt: level === 1 ? '熵用来度量不确定性' : '原文摘录',
        page: 1,
        aliases: '',
        children: level < depth ? [make(level + 1)] : [],
      })
      const outline = { title: '测试教材', mode: 'structure', depth, nodes: [make(1)] }
      window.__lastOutline = outline
      return outline
    },
    apply_book_outline: () => {
      const count = (nodes) => nodes.reduce((sum, item) => sum + 1 + count(item.children ?? []), 0)
      return count(window.__lastOutline?.nodes ?? [])
    },
    clear_book_analysis: () => null,
    list_page_notes: (args) => noteState.filter((note) => note.document_id === args?.documentId),
    // 0.36.0 手写本：内存里维护 notebooks / layers / notebook_inks。
    list_notebooks: () => notebookState.map((item) => ({ ...item })),
    list_board_positions: () => window.__boardPositions ?? [],
    save_board_positions: (args) => {
      const entries = args?.entries ?? []
      window.__boardPositionSaves = window.__boardPositionSaves ?? []
      window.__boardPositionSaves.push(entries)
      const current = window.__boardPositions ?? []
      for (const entry of entries) {
        const index = current.findIndex((item) => item.columnKey === entry.columnKey && item.cardId === entry.cardId)
        if (index >= 0) current[index] = entry
        else current.push(entry)
      }
      window.__boardPositions = current
      return entries.length
    },
    create_notebook: (args) => {
      const input = args?.input ?? {}
      const timestamp = '2026-11-08T00:00:00.000Z'
      const notebook = {
        id: `notebook-${notebookState.length + 1}`,
        title: input.title ?? '未命名',
        paper: input.paper ?? 'lined',
        page_count: 4,
        created_at: timestamp,
        updated_at: timestamp,
      }
      notebookState.push(notebook)
      layerState.push({
        id: `layer-${layerState.length + 1}`,
        scope: 'notebook',
        owner_id: notebook.id,
        name: '图层 1',
        visible: true,
        locked: false,
        sort_order: 0,
        created_at: timestamp,
      })
      return { ...notebook }
    },
    update_notebook: (args) => {
      const input = args?.input ?? {}
      const notebook = notebookState.find((item) => item.id === input.id)
      if (!notebook) throw new Error('notebook not found')
      notebook.title = input.title ?? notebook.title
      notebook.paper = input.paper ?? notebook.paper
      notebook.updated_at = '2026-11-08T00:00:01.000Z'
      return { ...notebook }
    },
    delete_notebook: (args) => {
      const id = args?.id
      const index = notebookState.findIndex((item) => item.id === id)
      if (index >= 0) notebookState.splice(index, 1)
      for (let i = layerState.length - 1; i >= 0; i -= 1) {
        if (layerState[i].owner_id === id) layerState.splice(i, 1)
      }
      for (let i = notebookInkState.length - 1; i >= 0; i -= 1) {
        if (notebookInkState[i].notebook_id === id) notebookInkState.splice(i, 1)
      }
      return null
    },
    set_notebook_page_count: (args) => {
      const notebook = notebookState.find((item) => item.id === args?.notebookId)
      if (!notebook) throw new Error('notebook not found')
      notebook.page_count = args?.count ?? notebook.page_count
      return { ...notebook }
    },
    insert_notebook_page: (args) => {
      const notebook = notebookState.find((item) => item.id === args?.notebookId)
      if (!notebook) throw new Error('notebook not found')
      const page = args?.page ?? 1
      for (const ink of notebookInkState) {
        if (ink.notebook_id === notebook.id && ink.page >= page) ink.page += 1
      }
      notebook.page_count += 1
      return { ...notebook }
    },
    delete_notebook_page: (args) => {
      const notebook = notebookState.find((item) => item.id === args?.notebookId)
      if (!notebook) throw new Error('notebook not found')
      const page = args?.page ?? 1
      for (let i = notebookInkState.length - 1; i >= 0; i -= 1) {
        const ink = notebookInkState[i]
        if (ink.notebook_id === notebook.id && ink.page === page) notebookInkState.splice(i, 1)
        else if (ink.notebook_id === notebook.id && ink.page > page) ink.page -= 1
      }
      notebook.page_count -= 1
      return { ...notebook }
    },
    move_notebook_inks_layer: (args) => {
      const ids = new Set(args?.ids ?? [])
      for (const ink of notebookInkState) {
        if (!ids.has(ink.id) || ink.notebook_id !== args?.notebookId) continue
        ink.layer_id = args?.layerId ?? ink.layer_id
      }
      return null
    },
    move_notebook_inks: (args) => {
      const dx = args?.dx ?? 0
      const dy = args?.dy ?? 0
      const ids = new Set(args?.ids ?? [])
      for (const ink of notebookInkState) {
        if (!ids.has(ink.id) || ink.notebook_id !== args?.notebookId) continue
        ink.bbox.x += dx
        ink.bbox.y += dy
        ink.style.points = (ink.style.points ?? []).map(([x, y]) => [x + dx, y + dy])
      }
      return null
    },
    move_notebook_page: (args) => {
      const notebook = notebookState.find((item) => item.id === args?.notebookId)
      if (!notebook) throw new Error('notebook not found')
      const from = args?.fromPage ?? 1
      const to = args?.toPage ?? 1
      for (const ink of notebookInkState) {
        if (ink.notebook_id === notebook.id && ink.page === from) ink.page = 100000
      }
      for (const ink of notebookInkState) {
        if (ink.notebook_id !== notebook.id) continue
        if (from < to && ink.page > from && ink.page <= to) ink.page -= 1
        else if (from > to && ink.page >= to && ink.page < from) ink.page += 1
      }
      for (const ink of notebookInkState) {
        if (ink.notebook_id === notebook.id && ink.page === 100000) ink.page = to
      }
      return { ...notebook }
    },
    list_layers: (args) => layerState
      .filter((item) => item.scope === args?.scope && item.owner_id === args?.ownerId)
      .map((item) => ({ ...item })),
    create_layer: (args) => {
      const input = args?.input ?? {}
      const order = layerState.filter((item) => item.owner_id === input.owner_id).length
      const layer = {
        id: input.id || `layer-${layerState.length + 1}`,
        scope: input.scope ?? 'notebook',
        owner_id: input.owner_id,
        name: input.name || `图层 ${order + 1}`,
        visible: true,
        locked: false,
        sort_order: input.sort_order ?? order,
        created_at: '2026-11-08T00:00:00.000Z',
      }
      layerState.push(layer)
      return { ...layer }
    },
    reorder_layers: (args) => {
      const ordered = args?.orderedIds ?? []
      const owned = layerState.filter((item) => item.scope === args?.scope && item.owner_id === args?.ownerId)
      const byId = new Map(owned.map((item) => [item.id, item]))
      const next = ordered.map((id) => byId.get(id)).filter(Boolean)
      if (next.length !== owned.length) throw new Error('图层顺序不一致')
      next.forEach((item, index) => { item.sort_order = index })
      return next.map((item) => ({ ...item }))
    },
    update_layer: (args) => {
      const input = args?.input ?? {}
      const layer = layerState.find((item) => item.id === input.id)
      if (!layer) throw new Error('layer not found')
      if (input.name !== undefined && input.name.trim()) layer.name = input.name.trim()
      if (input.visible !== undefined) layer.visible = input.visible
      if (input.locked !== undefined) layer.locked = input.locked
      return { ...layer }
    },
    delete_layer: (args) => {
      const id = args?.id
      const index = layerState.findIndex((item) => item.id === id)
      if (index >= 0) layerState.splice(index, 1)
      for (let i = notebookInkState.length - 1; i >= 0; i -= 1) {
        if (notebookInkState[i].layer_id === id) notebookInkState.splice(i, 1)
      }
      for (let i = canvasInkState.length - 1; i >= 0; i -= 1) {
        if (canvasInkState[i].layer_id === id) canvasInkState.splice(i, 1)
      }
      for (let i = layerMemberState.length - 1; i >= 0; i -= 1) {
        if (layerMemberState[i].layer_id === id) layerMemberState.splice(i, 1)
      }
      return null
    },
    list_notebook_page_index: (args) => (window.__notebookIndexState?.[args?.notebookId] ?? []),
    save_notebook_page_index: (args) => {
      window.__notebookIndexState = window.__notebookIndexState ?? {}
      window.__notebookIndexCalls = window.__notebookIndexCalls ?? []
      window.__notebookIndexCalls.push({ notebookId: args?.notebookId, pages: args?.pages ?? [] })
      const list = window.__notebookIndexState[args?.notebookId] ?? []
      for (const page of args?.pages ?? []) {
        const index = list.findIndex((item) => item.page === page.page)
        const record = { page: page.page, signature: page.signature, text: page.text }
        if (index >= 0) list[index] = record
        else list.push(record)
      }
      window.__notebookIndexState[args?.notebookId] = list
      return (args?.pages ?? []).length
    },
    list_notebook_inks: (args) => notebookInkState
      .filter((item) => item.notebook_id === args?.notebookId)
      .map((item) => ({ ...item })),
    create_notebook_ink: (args) => {
      const input = args?.input ?? {}
      const ink = {
        id: input.id || `nink-${notebookInkState.length + 1}`,
        notebook_id: input.notebook_id,
        page: input.page ?? 1,
        layer_id: input.layer_id,
        bbox: input.bbox,
        style: input.style,
        created_at: '2026-11-08T00:00:00.000Z',
        updated_at: '2026-11-08T00:00:00.000Z',
      }
      notebookInkState.push(ink)
      return { ...ink }
    },
    delete_notebook_ink: (args) => {
      const index = notebookInkState.findIndex((item) => item.id === args?.id)
      if (index >= 0) notebookInkState.splice(index, 1)
      return null
    },
    list_canvas_inks: (args) => canvasInkState
      .filter((item) => item.canvas_id === args?.canvasId)
      .map((item) => ({ ...item })),
    create_canvas_ink: (args) => {
      const input = args?.input ?? {}
      const ink = {
        id: `cink-${canvasInkState.length + 1}`,
        canvas_id: input.canvas_id,
        layer_id: input.layer_id,
        points: input.points ?? [],
        style: input.style ?? {},
        created_at: '2026-11-09T00:00:00.000Z',
        updated_at: '2026-11-09T00:00:00.000Z',
      }
      canvasInkState.push(ink)
      return { ...ink }
    },
    delete_canvas_ink: (args) => {
      const index = canvasInkState.findIndex((item) => item.id === args?.id)
      if (index >= 0) canvasInkState.splice(index, 1)
      return null
    },
    list_layer_members: (args) => layerMemberState
      .filter((item) => item.canvas_id === args?.canvasId)
      .map((item) => ({ ...item })),
    set_card_layer: (args) => {
      const input = args?.input ?? {}
      for (let i = layerMemberState.length - 1; i >= 0; i -= 1) {
        if (layerMemberState[i].canvas_id === input.canvas_id && layerMemberState[i].card_id === input.card_id) {
          layerMemberState.splice(i, 1)
        }
      }
      if (input.layer_id) {
        layerMemberState.push({
          layer_id: input.layer_id,
          card_id: input.card_id,
          canvas_id: input.canvas_id,
        })
      }
      return null
    },
    create_page_note: (args) => {
      const input = args?.input ?? {}
      const note = {
        id: `note-${noteState.length + 1}`,
        document_id: input.document_id,
        page: input.page,
        anchor_y: input.anchor_y ?? 0.08,
        content: '',
        collapsed: false,
        color: 'amber',
        created_at: '2026-11-04T00:00:00.000Z',
        updated_at: '2026-11-04T00:00:00.000Z',
      }
      noteState.push(note)
      return note
    },
    update_page_note: (args) => {
      const input = args?.input ?? {}
      const note = noteState.find((item) => item.id === input.id)
      if (!note) throw new Error('留白不存在')
      if (input.content !== undefined) note.content = input.content
      if (input.collapsed !== undefined) note.collapsed = input.collapsed
      if (input.anchor_y !== undefined) note.anchor_y = input.anchor_y
      return { ...note }
    },
    delete_page_note: (args) => {
      const index = noteState.findIndex((item) => item.id === args?.id)
      if (index >= 0) noteState.splice(index, 1)
      return null
    },
    get_reading_state: () => readingState,
    set_reading_pass: (args) => {
      readingState = { ...readingState, pass: args?.input?.pass ?? 1, updatedAt: new Date().toISOString() }
      storeReading()
      return readingState
    },
    save_recall_note: (args) => {
      readingState = { ...readingState, recallNote: args?.input?.note ?? '', updatedAt: new Date().toISOString() }
      storeReading()
      return readingState
    },
    // 阅读计时：记录每次 flush，统计接口返回固定值，方便断言目标卡。
    add_reading_time: (args) => {
      window.__readingFlushes ??= []
      window.__readingFlushes.push(args?.input)
      return null
    },
    get_reading_stats: () => ({
      todaySeconds: 420,
      yearSeconds: 3600,
      books: [{ documentId: 'doc1', title: '测试教材：心肌梗死与再灌注策略', yearSeconds: 3600, todaySeconds: 420 }],
    }),
    get_review_stats: () => ({
      due_now: 0,
      completed_today: 0,
      correct_today: 0,
      backlog: 0,
      daily: [
        { day: '2026-11-15', reviews: 3, correct: 2 },
        { day: '2026-11-16', reviews: 7, correct: 5 },
      ],
    }),
    // 学习报告：模拟「第一章骨架卡复习 4 次（重来 2）、1.1 复习 3 次」。
    get_card_review_stats: () => [
      { cardId: 'new-card-4', reviews: 4, again: 2, hard: 1, good: 1, easy: 0, lastReviewedAt: '2026-11-15T10:00:00.000Z' },
      { cardId: 'new-card-5', reviews: 3, again: 1, hard: 0, good: 2, easy: 0, lastReviewedAt: '2026-11-15T11:00:00.000Z' },
    ],
    save_toc_json: (args) => {
      readingState = { ...readingState, tocJson: args?.input?.tocJson ?? '', updatedAt: new Date().toISOString() }
      storeReading()
      return readingState
    },
    list_annotations: () => [
      ...createdAnnotations,
      {
        id: 'ann-1',
        card_id: 'c1',
        kind: 'highlight',
        page: 1,
        geometry: { rects: [{ x: 0.1, y: 0.12, width: 0.32, height: 0.05 }] },
        style: {},
        created_at: '2026-11-03T00:00:00.000Z',
        updated_at: '2026-11-03T00:00:00.000Z',
      },
      // CLOZE_SEED=1：再加一条「有句子的摘录」，用来验证挖空填空（c1 是公式，走整句回忆）。
      ...(clozeSeed ? [
        {
          id: 'ann-2',
          card_id: 'c2',
          kind: 'highlight',
          page: 1,
          geometry: { rects: [{ x: 0.1, y: 0.32, width: 0.36, height: 0.05 }] },
          style: {},
          created_at: '2026-11-03T00:00:00.000Z',
          updated_at: '2026-11-03T00:00:00.000Z',
        },
        {
          id: 'ann-3',
          card_id: 'c4',
          kind: 'highlight',
          page: 1,
          geometry: { rects: [{ x: 0.1, y: 0.52, width: 0.42, height: 0.05 }] },
          style: {},
          created_at: '2026-11-03T00:00:00.000Z',
          updated_at: '2026-11-03T00:00:00.000Z',
        },
      ] : []),
      // STEP=underline：预置一条两行的下划线标注，验证按行渲染与命中区。
      ...(underlineSeed ? [
        {
          id: 'ann-underline',
          card_id: 'c2',
          kind: 'underline',
          page: 1,
          geometry: { rects: [
            { x: 0.55, y: 0.62, width: 0.3, height: 0.03 },
            { x: 0.55, y: 0.66, width: 0.24, height: 0.03 },
          ] },
          style: {},
          created_at: '2026-11-03T00:00:00.000Z',
          updated_at: '2026-11-03T00:00:00.000Z',
        },
      ] : []),
    ],
    remove_annotation: () => {
      throw new Error('annotation not found')
    },
    delete_card: (args) => {
      const index = cardState.findIndex((item) => item.id === args?.id)
      if (index >= 0) {
        const [card] = cardState.splice(index, 1)
        trashState.push({ card, deletedAt: new Date().toISOString() })
      }
      return null
    },
    list_trashed_cards: () => trashState.map((item) => ({ ...item })),
    restore_card: (args) => {
      const index = trashState.findIndex((item) => item.card.id === args?.id)
      if (index < 0) throw new Error('回收站里没有这张卡片')
      const [item] = trashState.splice(index, 1)
      cardState.push(item.card)
      return item.card
    },
    purge_trashed_card: (args) => {
      const index = trashState.findIndex((item) => item.card.id === args?.id)
      if (index >= 0) trashState.splice(index, 1)
      return null
    },
    purge_expired_trash: () => 0,
    get_reading_days: () => [
      { day: '2026-03-01', seconds: 3600 },
      { day: '2026-03-02', seconds: 1800 },
    ],
    get_study_overview: () => ({
      cardsWritten: 3,
      reviews: 9,
      reviewedCards: 3,
      correct: 6,
      books: [
        { documentId: 'doc-1', title: '测试教材：心肌梗死与再灌注策略', cardsWritten: 2, reviews: 9, reviewedCards: 3 },
        { documentId: null, title: '未关联文档', cardsWritten: 1, reviews: 0, reviewedCards: 0 },
      ],
    }),
    create_card: (args) => {
      const input = args?.input ?? {}
      // 记录建卡入参：用来断言「首次建骨架不给坐标、增量更新给定落点」。
      window.__createInputs ??= []
      window.__createInputs.push({ ...input })
      const created = {
        ...cards[0],
        id: `new-card-${cardState.length + 1}`,
        question: input.question ?? '',
        excerpt: input.excerpt ?? '',
        user_note: input.user_note ?? '',
        parent_id: input.parent_id ?? null,
        sort_order: input.sort_order ?? 0,
        source_ref: input.source_ref ?? null,
        excerpt_image: null,
        tags: [],
        surface_pdf: false,
        surface_mindmap: true,
        surface_review: true,
      }
      cardState.push(created)
      const canvasId = input.canvas_id ?? 'main'
      const ids = layoutMembership[canvasId] ?? (layoutMembership[canvasId] = [])
      ids.push(created.id)
      if ((underlineSeed || input.annotation?.kind === 'text') && input.annotation && input.source_ref) {
        createdAnnotations.push({
          id: `ann-created-${createdAnnotations.length + 1}`,
          card_id: created.id,
          kind: input.annotation.kind,
          page: input.source_ref.page ?? 1,
          geometry: input.annotation.geometry ?? { rects: [] },
          style: input.annotation.style ?? {},
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
      }
      return { ...created }
    },
    clear_mindmap_cards: (args) => {
      const mode = args?.mode ?? 'remove'
      window.__clearModes.push(mode)
      window.__clearCanvasIds.push(args?.canvasId ?? null)
      if (mode === 'delete') {
        const count = cardState.length
        cardState.splice(0, cardState.length)
        return count
      }
      let count = 0
      for (const card of cardState) {
        if (card.surface_mindmap) { card.surface_mindmap = false; count += 1 }
      }
      return count
    },
    move_cards_to_canvas: (args) => {
      const ids = args?.cardIds ?? []
      const target = args?.canvasId ?? ''
      for (const key of Object.keys(layoutMembership)) {
        layoutMembership[key] = layoutMembership[key].filter((id) => !ids.includes(id))
      }
      layoutMembership[target] = [...new Set([...(layoutMembership[target] ?? []), ...ids])]
      window.__canvasMove = { cardIds: ids, canvasId: target }
      return ids.length
    },
    restore_card_placement: (args) => {
      const entries = args?.entries ?? []
      for (const entry of entries) {
        for (const key of Object.keys(layoutMembership)) {
          layoutMembership[key] = layoutMembership[key].filter((id) => id !== entry.cardId)
        }
        layoutMembership[entry.canvasId] = [...new Set([...(layoutMembership[entry.canvasId] ?? []), entry.cardId])]
      }
      window.__placementRestore = entries
      return entries.length
    },
    save_mindmap_layout: (args) => {
      const items = args?.items ?? args?.layouts ?? []
      if (Array.isArray(items)) layoutState.push(...items)
      return null
    },
    list_mindmap_layout: (args) => {
      const canvasId = args?.canvasId ?? 'main'
      const ids = layoutMembership[canvasId] ?? []
      return ids.map((id, index) => {
        const seeded = cards.findIndex((card) => card.id === id)
        // main 上的种子卡片沿用旧坐标，保证既有场景的位置断言不变。
        const isSeededOnMain = seeded >= 0 && canvasId === 'main'
        // DENSE=1：把卡片铺成密集网格，模拟真实 Anki 题库（26 个牌组 × 数十道题），
        // 用于验证缩小后视口里同时出现几百个节点时是否仍然流畅。
        if (dense && seeded >= 0) {
          return {
            card_id: id,
            canvas_id: canvasId,
            x: 80 + (seeded % 24) * 300,
            y: 80 + Math.floor(seeded / 24) * 190,
            updated_at: '2026-11-03T00:00:00.000Z',
          }
        }
        return {
          card_id: id,
          canvas_id: canvasId,
          x: isSeededOnMain ? 80 + seeded * 260 : 80 + (index % 6) * 280,
          y: isSeededOnMain ? 80 + (cards[seeded].parent_id ? 160 : 0) : 80 + Math.floor(index / 6) * 200,
          updated_at: '2026-11-03T00:00:00.000Z',
        }
      })
    },
    list_mindmap_canvases: (args) => {
      const documentId = args?.documentId ?? null
      return canvasState
        .filter((entry) => documentId === null || entry.document_id === null || entry.document_id === documentId)
        .map((entry) => ({ ...entry, card_count: (layoutMembership[entry.id] ?? []).length }))
    },
    create_mindmap_canvas: (args) => {
      const input = args?.input ?? {}
      const entry = {
        id: input.id || `canvas-${canvasState.length + 1}`,
        document_id: input.document_id ?? null,
        name: input.name || '新画布',
        card_count: 0,
        created_at: '2026-11-05T00:00:00.000Z',
        updated_at: '2026-11-05T00:00:00.000Z',
      }
      canvasState.push(entry)
      layoutMembership[entry.id] = []
      window.__canvasOps.push({ kind: 'create', id: entry.id, name: entry.name, document_id: entry.document_id })
      return { ...entry }
    },
    rename_mindmap_canvas: (args) => {
      const entry = canvasState.find((item) => item.id === args?.id)
      if (entry) entry.name = args?.name ?? entry.name
      window.__canvasOps.push({ kind: 'rename', id: args?.id, name: args?.name })
      return { ...(entry ?? {}), card_count: (layoutMembership[args?.id] ?? []).length }
    },
    delete_mindmap_canvas: (args) => {
      const index = canvasState.findIndex((item) => item.id === args?.id)
      const removed = (layoutMembership[args?.id] ?? []).length
      if (index >= 0) canvasState.splice(index, 1)
      delete layoutMembership[args?.id]
      window.__canvasOps.push({ kind: 'delete', id: args?.id })
      return removed
    },
    preview_anki_txt: () => ({
      format: 'anki-standard',
      total: 3,
      has_answers: true,
      decks: [
        { name: '教材::第一章', count: 2 },
        { name: '教材::第二章', count: 1 },
      ],
      samples: [
        { deck: '教材::第一章', front: '什么是信息熵？', back: '度量不确定性' },
        { deck: '教材::第一章', front: '什么是条件熵？', back: '已知 X 时 Y 的不确定性' },
      ],
    }),
    import_anki_txt: (args) => {
      const input = args?.input ?? {}
      const canvasId = input.canvas_id || 'main'
      window.__ankiImportInputs.push({ ...input })
      const selected = Array.isArray(input.deck_names)
        ? input.deck_names
        : ['教材::第一章', '教材::第二章']
      const ids = layoutMembership[canvasId] ?? (layoutMembership[canvasId] = [])
      const base = {
        ...cards[0], id: '', question: '', excerpt: '', user_note: '', tags: [],
        source_ref: null, excerpt_image: null, parent_id: null, sort_order: 0,
        surface_pdf: false, surface_mindmap: true, surface_review: true,
      }
      const additions = []
      if (!ids.includes('anki-group')) {
        additions.push({ ...base, id: 'anki-group', question: '教材', surface_review: false })
      }
      if (selected.includes('教材::第一章')) {
        if (!ids.includes('anki-q1')) additions.push({ ...base, id: 'anki-q1', question: '什么是信息熵？', excerpt: '度量不确定性', parent_id: 'anki-group', sort_order: 1, tags: ['第一章'] })
        if (!ids.includes('anki-q2')) additions.push({ ...base, id: 'anki-q2', question: '什么是条件熵？', excerpt: '已知 X 时 Y 的不确定性', parent_id: 'anki-group', sort_order: 2, tags: ['第一章'] })
      }
      if (selected.includes('教材::第二章') && !ids.includes('anki-q3')) {
        additions.push({ ...base, id: 'anki-q3', question: '什么是互信息？', excerpt: '两个变量共享的信息量', parent_id: 'anki-group', sort_order: 3, tags: ['第二章'] })
      }
      for (const item of additions) {
        if (!cardState.some((card) => card.id === item.id)) cardState.push(item)
        if (!ids.includes(item.id)) ids.push(item.id)
      }
      return {
        imported: additions.filter((item) => item.surface_review).length,
        groups: additions.some((item) => item.id === 'anki-group') ? 1 : 0,
        skipped: 0,
        canvas_id: canvasId,
      }
    },
    'plugin:dialog|open': () => '/tmp/anki-sample.txt',
    'plugin:dialog|save': () => window.__saveDialogPath ?? '/tmp/pdfnote-export.png',
    save_notebook_pdf: (args) => {
      window.__pdfExport = {
        destination: args?.destination ?? '',
        pages: (args?.pages ?? []).map((page) => ({
          width: page?.width ?? 0,
          height: page?.height ?? 0,
          size: (page?.base64 ?? '').length,
          lineCount: (page?.lines ?? []).length,
          lines: (page?.lines ?? []).map((line) => line?.text ?? ''),
          lineWords: (page?.lines ?? []).map((line) => (line?.words ?? []).length),
        })),
      }
      return args?.destination ?? ''
    },
    save_export_files: (args) => {
      window.__exported = window.__exported ?? []
      window.__lastExportBase64 = args?.files?.[0]?.base64 ?? ''
      window.__exported.push({
        destination: args?.destination ?? '',
        files: (args?.files ?? []).map((file) => ({ name: file.name, size: (file.base64 ?? '').length })),
      })
      return args?.destination ?? ''
    },
    // STYLE_LINK=1：给 c1→c2 建一条关联链接，用来验证虚线颜色与「链接」标签开关。
    list_card_links: () => linkState.map((link) => ({ ...link })),
    create_card_link: (args) => {
      const link = {
        id: `link-${linkState.length + 1}`,
        source_card_id: args?.sourceCardId,
        target_card_id: args?.targetCardId,
        label: '',
        created_at: new Date().toISOString(),
      }
      linkState.push(link)
      return { ...link }
    },
    delete_card_link: (args) => {
      const index = linkState.findIndex((link) => link.id === args?.id)
      if (index >= 0) linkState.splice(index, 1)
      return null
    },
    list_tags: () => (board ? ['心内', '药理', '空标签'] : []),
    list_page_index_pages: () => [],
    save_page_index: (args) => {
      window.__pageIndexCalls = window.__pageIndexCalls ?? []
      window.__pageIndexCalls.push({
        documentId: args?.documentId,
        pages: (args?.pages ?? []).map((page) => ({
          page: page?.page ?? 0,
          source: page?.source ?? 'text',
          length: (page?.text ?? '').length,
          head: (page?.text ?? '').slice(0, 40),
        })),
      })
      window.__pageIndex = window.__pageIndexCalls[window.__pageIndexCalls.length - 1]
      return (args?.pages ?? []).length
    },
    page_index_stats: () => {
      const calls = window.__pageIndexCalls ?? []
      const byDoc = new Map()
      let pages = 0
      let ocrPages = 0
      for (const call of calls) for (const page of call.pages) {
        byDoc.set(call.documentId, true)
        pages += 1
        if (page.source === 'ocr') ocrPages += 1
      }
      const notebookIndex = window.__notebookIndexState ?? {}
      let notebookPages = 0
      for (const list of Object.values(notebookIndex)) notebookPages += list.length
      return {
        documents: byDoc.size,
        pages,
        ocrPages,
        notebooks: Object.keys(notebookIndex).length,
        notebookPages,
        // mock 不存全文，按每页约 3 字节/字给一个可显示的量级。
        indexBytes: pages * 90,
        notebookBytes: notebookPages * 80,
      }
    },
    cleanup_orphan_index: () => {
      window.__cleanupCalls = (window.__cleanupCalls ?? 0) + 1
      return { pages: 0, notebookPages: 0 }
    },
    global_search: (args) => {
      const query = String(args?.query ?? '').trim()
      if (!query) return []
      const hits = []
      for (const card of cardState) {
        const haystack = `${card.question} ${card.excerpt} ${card.user_note} ${(card.tags ?? []).join(' ')}`
        if (!haystack.includes(query)) continue
        hits.push({
          kind: 'card',
          id: card.id,
          title: card.question || '未命名卡片',
          snippet: card.excerpt.slice(0, 60),
          documentId: card.source_ref?.document_id ?? null,
          page: card.source_ref?.page ?? null,
        })
      }
      if (document.title.includes(query)) {
        hits.push({ kind: 'document', id: document.id, title: document.title, snippet: '', documentId: document.id, page: 1 })
      }
      for (const notebook of window.__notebookState ?? []) {
        if (!notebook.title.includes(query)) continue
        hits.push({ kind: 'notebook', id: notebook.id, title: notebook.title, snippet: '', documentId: null, page: null })
      }
      // 页内全文（真实数据来自 page_index；测试用固定句子代替）
      if ('线粒体是细胞的能量工厂'.includes(query) || query.includes('能量工厂')) {
        hits.push({
          kind: 'page',
          id: `${document.id}:1`,
          title: `${document.title} · 第 1 页`,
          snippet: '线粒体是细胞的能量工厂，参与氧化磷酸化。',
          documentId: document.id,
          page: 1,
        })
      }
      const notebookIndex = window.__notebookIndexState ?? {}
      for (const [notebookId, pages] of Object.entries(notebookIndex)) {
        const notebook = (window.__notebookState ?? []).find((item) => item.id === notebookId)
        if (!notebook) continue
        for (const page of pages) {
          if (!page.text.includes(query)) continue
          hits.push({
            kind: 'page',
            id: `${notebookId}:${page.page}`,
            title: `${notebook.title} · 第 ${page.page} 页`,
            snippet: page.text.slice(0, 60),
            documentId: null,
            notebookId,
            page: page.page,
          })
        }
      }
      const tagCounts = new Map()
      for (const card of cardState) for (const tag of card.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
      for (const [tag, count] of tagCounts) {
        if (!tag.includes(query)) continue
        hits.push({ kind: 'tag', id: tag, title: `#${tag}`, snippet: `${count} 张卡片使用这个标签`, documentId: null, page: null })
      }
      return hits
    },
    list_tag_stats: () => {
      const counts = new Map()
      for (const card of cardState) for (const tag of card.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
      return [...counts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'))
    },
    rename_tag: (args) => {
      let affected = 0
      for (const card of cardState) {
        if ((card.tags ?? []).includes(args?.from)) {
          card.tags = [...new Set(card.tags.map((tag) => (tag === args.from ? args.to : tag)))]
          affected += 1
        }
      }
      return affected
    },
    delete_tag: (args) => {
      let affected = 0
      for (const card of cardState) {
        if ((card.tags ?? []).includes(args?.tag)) {
          card.tags = card.tags.filter((tag) => tag !== args.tag)
          affected += 1
        }
      }
      return affected
    },
    rename_document: (args) => {
      if (args?.title) document.title = args.title
      return { ...document }
    },
    get_ai_settings: () => (aiReady
      ? { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5vl:7b', apiKey: '', timeoutSecs: 120 }
      : { baseUrl: '', model: '', apiKey: '' }),
    recognize_selection: () => '| 列A | 列B |\n| --- | --- |\n| 1 | 2 |',
    explain_card: () => explainText,
    hint_card: () => '想想熵衡量的是什么的不确定性，以及它的单位。',
    ask_card: (args) => `你问的是「${args?.question ?? ''}」：卡片里说熵度量不确定性。`,
    generate_card_questions: (args) => {
      // 记录数量偏好：界面改成 6 后，重新出题应当把 6 传给后端（mock 固定返回 2 条）。
      window.__questionCounts ??= []
      window.__questionCounts.push(args?.count ?? null)
      return [
        { question: '熵的物理意义是什么？', answer: '系统不确定性的度量。' },
        { question: '熵的单位是什么？', answer: 'bit（或 nat）。' },
      ]
    },
    update_card_content: (args) => {
      const input = args?.input ?? args ?? {}
      const index = cardState.findIndex((item) => item.id === input.id)
      if (index < 0) return null
      // 真实 IPC 返回的是反序列化后的新对象；mock 也必须换引用，
      // 否则 zustand 的 Object.is 比较会让卡片节点跳过重渲染。
      const next = { ...cardState[index] }
      if (input.question !== undefined) next.question = input.question
      if (input.excerpt !== undefined) next.excerpt = input.excerpt
      if (input.user_note !== undefined) next.user_note = input.user_note
      cardState[index] = next
      return { ...next }
    },
    // 卡片盒拖拽：改写标签后返回新对象（换引用，避免 zustand 跳过重渲染）。
    set_card_tags: (args) => {
      const card = cardState.find((item) => item.id === args?.cardId)
      if (!card) throw new Error('卡片不存在')
      card.tags = [...(args?.tags ?? [])]
      card.updated_at = new Date().toISOString()
      window.__cardState = cardState
      return { ...card }
    },
    // 大纲编辑：一次提交整层结构；mock 只按 updates 改父子与顺序。
    apply_card_order: (args) => {
      const updates = args?.updates ?? []
      window.__orderCalls = (window.__orderCalls ?? 0) + 1
      window.__lastOrder = updates
      for (const update of updates) {
        const card = cardState.find((item) => item.id === update.id)
        if (!card) throw new Error(`卡片不存在：${update.id}`)
        card.parent_id = update.parent_id ?? null
        card.sort_order = update.sort_order
      }
      return null
    },
    list_page_inks: () => inkState.slice(),
    create_page_ink: (args) => {
      const input = args ?? {}
      const ink = {
        id: `ink${inkState.length + 1}`,
        document_id: input.documentId ?? 'doc1',
        page: input.page ?? 1,
        bbox: input.bbox ?? { x: 0, y: 0, width: 0.1, height: 0.1 },
        style: input.style ?? { color: '#d94f3d', width: 0.0028, points: [] },
        created_at: '2026-11-03T00:00:00.000Z',
        updated_at: '2026-11-03T00:00:00.000Z',
      }
      inkState.push(ink)
      window.__inkState = inkState
      return ink
    },
    delete_page_ink: (args) => {
      const id = args?.id
      const index = inkState.findIndex((item) => item.id === id)
      if (index >= 0) inkState.splice(index, 1)
      window.__inkState = inkState
      return null
    },
    auto_backup: () => null,
    get_page_ocr: () => null,
    // 目录页 OCR：由 STEP=toc-ocr 注入 window.__tocOcrLines，其余场景返回空。
    ocr_page_lines: () => window.__tocOcrLines ?? [],
    save_page_ocr: () => null,
    update_document_progress: () => null,
    update_document_metadata: () => null,
    resolve_document_path: () => '/tmp/mini.pdf',
    verify_document: () => document,
    relocate_document: () => document,
  }
  window.__calls = []
  window.__cardState = cardState
  window.__TAURI_INTERNALS__ = {
    invoke: (command, args) => {
      window.__calls.push(command)
      if (command === 'read_pdf_chunk') {
        const begin = args?.begin ?? 0
        const end = args?.end ?? bytes.length
        return Promise.resolve(bytes.slice(begin, end).buffer)
      }
      const handler = handlers[command]
      if (!handler) return Promise.resolve(null)
      return Promise.resolve(handler(args))
    },
    transformCallback: (callback) => callback,
  }
    }, { cards, document, pdfBase64, dense: process.env.DENSE === '1', canvasPref: process.env.CANVAS_PREF ?? 'main', emptyDocCanvas: process.env.EMPTY_DOC_CANVAS === '1', styleLink: process.env.STYLE_LINK === '1', board: process.env.BOARD === '1', recallSeed: process.env.RECALL_SEED === '1', clozeSeed: process.env.CLOZE_SEED === '1', underlineSeed, readingSeedPass: process.env.READING_SEED_PASS ?? '', readingSeedNote: process.env.READING_SEED_NOTE ?? '', aiReady: process.env.AI_READY === '1' })

await page.goto('http://127.0.0.1:1420/', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app-shell')
await page.waitForTimeout(600)

// STEP=perf：只测量「点开文档 → 脑图可用」这段，不跑拖拽 / resize，避免污染数据。
// 用于几千张卡片时的加载性能回归（画布默认嵌入在右栏，视口里只放得下几个节点）。
if (process.env.STEP === 'perf') {
  await page.evaluate(() => {
    window.__perf = { longTasks: [], start: performance.now() }
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__perf.longTasks.push(Math.round(entry.duration))
        }
      }).observe({ entryTypes: ['longtask'] })
    } catch { /* 老浏览器不支持 longtask */ }
  })
  const started = Date.now()
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  const firstNodeMs = Date.now() - started
  await page.waitForTimeout(2500)
  const settleMs = Date.now() - started
  const metrics = await page.evaluate(() => {
    const perf = window.__perf
    const longTasks = perf.longTasks
    return {
      nodes: document.querySelectorAll('.mindmap-node').length,
      flowNodes: document.querySelectorAll('.react-flow__node').length,
      edges: document.querySelectorAll('.react-flow__edge').length,
      katex: document.querySelectorAll('.mindmap-node .katex').length,
      images: document.querySelectorAll('.mindmap-node img').length,
      domTotal: document.querySelectorAll('*').length,
      longTaskCount: longTasks.length,
      longTaskTotal: longTasks.reduce((sum, value) => sum + value, 0),
      longTaskMax: longTasks.length ? Math.max(...longTasks) : 0,
      heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
      listCardsCalls: window.__listCardsCalls ?? 0,
      docCardsCalls: window.__docCardsCalls ?? 0,
      timings: window.__mindmapPerf ?? null,
    }
  })
  // 大图必须依赖视口裁剪：1483 张卡时 DOM 里只该挂视口内的十几个节点。
  if (CARD_COUNT > 200 && metrics.nodes > 80) {
    problems.push(`视口裁剪失效：${CARD_COUNT} 张卡挂载了 ${metrics.nodes} 个节点`)
  }
  if (CARD_COUNT > 800) {
    if (metrics.listCardsCalls !== 0) problems.push(`内嵌文档不应全量 list_cards：${metrics.listCardsCalls}`)
    if (metrics.docCardsCalls < 1) problems.push('PDF 工作区没有按文档取卡')
  }
  await browser.close()
  console.log(JSON.stringify({
    problems,
    step: 'perf',
    cardCount: CARD_COUNT,
    firstNodeMs,
    settleMs,
    ...metrics,
  }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=dark-dialogs：深色模式次级面板/弹窗亮度审计。
if (process.env.STEP === 'dark-dialogs') {
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'dark') {
    await page.locator('[data-testid="theme-toggle"]').click()
    await page.waitForTimeout(400)
  }
  const auditBright = async (label) => {
    const items = await page.evaluate(() => {
      const excluded = '.pdf-page, .notebook-page, .pdf-thumb, .document-cover, canvas, img'
      const rows = []
      for (const el of document.querySelectorAll('*')) {
        if (!(el instanceof HTMLElement) || el.closest(excluded)) continue
        const rect = el.getBoundingClientRect()
        if (rect.width < 36 || rect.height < 18 || rect.bottom < 0 || rect.top > innerHeight) continue
        const css = getComputedStyle(el)
        if (css.visibility === 'hidden' || css.display === 'none' || Number(css.opacity) < 0.5) continue
        const match = css.backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/)
        if (!match) continue
        const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])]
        const alpha = match[4] === undefined ? 1 : Number(match[4])
        if (alpha < 0.5) continue
        if (0.2126 * r + 0.7152 * g + 0.0722 * b < 200) continue
        rows.push({ tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 70), bg: css.backgroundColor, w: Math.round(rect.width), h: Math.round(rect.height) })
      }
      return rows.slice(0, 20)
    })
    if (items.length) console.log('DARK_BRIGHT', label, JSON.stringify(items))
  }

  await page.locator('[data-testid="global-search-open"]').click()
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  await page.waitForTimeout(300)
  await auditBright('global-search')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  await page.locator('.document-card').first().click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 5000 })
  await auditBright('context-menu')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)

  await page.locator('[aria-label="备份与恢复"]').click()
  await page.waitForSelector('.backup-workspace', { timeout: 5000 })
  await page.waitForTimeout(300)
  await auditBright('backup')

  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('深色弹窗审计')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(400)
  await auditBright('notebook-layers')
  await page.locator('[data-testid="notebook-export-open"]').click()
  await page.waitForSelector('[data-testid="notebook-export"]', { timeout: 5000 })
  await page.waitForTimeout(300)
  await auditBright('notebook-export')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'dark-dialogs' }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=large-canvas：大画布分片模式不调用 list_cards，只按视口挂窗口节点。
// 用法：STEP=large-canvas CARD_COUNT=900 node scripts/mindmap-regression.mjs
if (process.env.STEP === 'large-canvas') {
  await page.locator('.app-segment', { hasText: '脑图' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(1500)
  const snapshot = await page.evaluate(() => ({
    listCardsCalls: window.__listCardsCalls ?? 0,
    skeletonCalls: window.__skeletonCalls ?? 0,
    nodes: document.querySelectorAll('.mindmap-node').length,
    perf: window.__mindmapPerf ?? null,
    c1Content: document.querySelector('.mindmap-node')?.textContent?.slice(0, 40) ?? '',
  }))
  if (CARD_COUNT > 800) {
    if (snapshot.listCardsCalls !== 0) problems.push(`大画布不应调用 list_cards：${snapshot.listCardsCalls}`)
    if (snapshot.skeletonCalls < 1) problems.push('大画布没有走骨架接口')
    if (snapshot.nodes < 1 || snapshot.nodes > 80) problems.push(`窗口节点数不对：${snapshot.nodes}`)
    if (!snapshot.perf?.skeleton || snapshot.perf.skeleton !== CARD_COUNT) {
      problems.push(`骨架数量不对：${JSON.stringify(snapshot.perf)}`)
    }
  }

  let dragged = null
  if (snapshot.nodes > 0) {
    const node = page.locator('.react-flow__node').first()
    const id = await node.getAttribute('data-id')
    const box = await node.boundingBox()
    if (box && id) {
      await page.mouse.move(box.x + box.width / 2, box.y + 20)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + 90, box.y + 60, { steps: 8 })
      await page.mouse.up()
      await page.waitForTimeout(700)
      dragged = await page.evaluate((nodeId) => {
        const rows = (window.__layoutState ?? []).filter((row) => row.card_id === nodeId)
        return { id: nodeId, row: rows[rows.length - 1] ?? null }
      }, id)
      if (!dragged?.row) problems.push('大画布拖动后没有保存坐标')
    }
  }
  await page.locator('button', { hasText: '整理' }).last().click()
  await page.waitForTimeout(900)
  const afterArrange = await page.evaluate(() => ({
    nodes: document.querySelectorAll('.mindmap-node').length,
    perf: window.__mindmapPerf ?? null,
  }))
  if (afterArrange.nodes < 1 || afterArrange.nodes > 80) problems.push(`整理后窗口节点数不对：${afterArrange.nodes}`)

  // 低缩放：节点 DOM 清零，改画离屏概览 canvas。
  const host = await page.locator('.mindmap-flow-host').boundingBox()
  if (host) {
    await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2)
    await page.keyboard.down('Meta')
    for (let i = 0; i < 8; i += 1) {
      await page.mouse.wheel(0, 300)
      await page.waitForTimeout(120)
      const zoom = await page.evaluate(() => {
        const viewport = document.querySelector('.react-flow__viewport')
        return viewport ? Number(new DOMMatrix(getComputedStyle(viewport).transform).a.toFixed(3)) : 1
      })
      if (zoom < 0.4) break
    }
    await page.keyboard.up('Meta')
    await page.waitForTimeout(500)
  }
  const overview = await page.evaluate(() => ({
    canvas: document.querySelectorAll('.mindmap-overview').length,
    nodes: document.querySelectorAll('.mindmap-node').length,
    zoom: (() => {
      const viewport = document.querySelector('.react-flow__viewport')
      return viewport ? Number(new DOMMatrix(getComputedStyle(viewport).transform).a.toFixed(3)) : 1
    })(),
  }))
  if (overview.zoom < 0.45 && overview.canvas !== 1) problems.push(`低缩放没有概览 canvas：${JSON.stringify(overview)}`)
  if (overview.zoom < 0.45 && overview.nodes !== 0) problems.push(`低缩放仍挂节点 DOM：${overview.nodes}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'large-canvas', cardCount: CARD_COUNT, ...snapshot, dragged, afterArrange, overview }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=zoom-drag：缩小到能看见上百个节点后，连续点击 + 拖动几张卡。
// 这是「缩小后拖几次像卡死」的复现场景：低缩放下视口覆盖节点数暴涨，
// 每次挂载/测量/选中都可能重建整张 nodes 表。
if (process.env.STEP === 'zoom-drag') {
  await page.evaluate(() => {
    window.__perf = { longTasks: [] }
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__perf.longTasks.push(Math.round(entry.duration))
      }).observe({ entryTypes: ['longtask'] })
    } catch { /* ignore */ }
  })
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(1500)

  const readZoom = () => page.evaluate(() => {
    const viewport = document.querySelector('.react-flow__viewport')
    if (!viewport) return 1
    return Number(new DOMMatrix(getComputedStyle(viewport).transform).a.toFixed(3))
  })

  // 用 ⌘+滚轮缩小（画布左下角的 Controls 在分栏里会被 PDF 工具坞挡住，点不到）。
  // 指针放在左上角（树根附近）再缩，缩放后视口里仍是内容最密的一块。
  const pane = await page.locator('.react-flow__pane').first().boundingBox()
  if (!pane) {
    problems.push('画布不可见，无法缩小')
  } else {
    await page.mouse.move(pane.x + 80, pane.y + 80)
    await page.keyboard.down('Meta')
    for (let i = 0; i < 10; i += 1) {
      await page.mouse.wheel(0, 300)
      await page.waitForTimeout(140)
    }
    await page.keyboard.up('Meta')
  }
  await page.waitForTimeout(600)
  const zoom = await readZoom()
  const nodesAtZoom = await page.locator('.mindmap-node').count()
  // 只统计拖拽阶段的长任务，别把首屏加载算进来。
  await page.evaluate(() => { window.__perf.longTasks = [] })

  // 用 rAF 计帧：拖拽墙钟时间含 Playwright 逐事件派发的固定开销，
  // 帧率才是用户感知的「断断续续」。
  await page.evaluate(() => {
    window.__frames = { count: 0, start: performance.now(), worst: 0, last: performance.now(), slow: 0 }
    const tick = () => {
      const now = performance.now()
      const delta = now - window.__frames.last
      window.__frames.last = now
      if (window.__frames.count > 0) {
        window.__frames.worst = Math.max(window.__frames.worst, Math.round(delta))
        if (delta > 50) window.__frames.slow += 1
      }
      window.__frames.count += 1
      window.__frames.raf = requestAnimationFrame(tick)
    }
    window.__frames.raf = requestAnimationFrame(tick)
  })
  const dragMs = []
  for (let round = 0; round < 3; round += 1) {
    const node = page.locator('.mindmap-node').nth(round)
    if (!(await node.count())) break
    const box = await node.boundingBox()
    if (!box) break
    const started = Date.now()
    await page.evaluate(() => { window.__nodeRenders = 0; window.__ctxBuilds = 0; window.__nodeMounts = 0; window.__nodeMounts = 0 })
    // 低缩放下节点只有几像素高，必须点正中心，否则会落到画布上变成平移。
    await page.mouse.move(box.x + box.width / 2, box.y + Math.max(1, box.height / 2))
    await page.mouse.down()
    for (let step = 0; step < 8; step += 1) {
      await page.mouse.move(box.x + box.width / 2 + step * 5, box.y + Math.max(1, box.height / 2) + step * 6, { steps: 2 })
    }
    await page.mouse.up()
    dragMs.push(Date.now() - started)
    await page.waitForTimeout(350)
  }

  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.__frames.raf)
    const elapsed = performance.now() - window.__frames.start
    return {
      frames: window.__frames.count,
      elapsed: Math.round(elapsed),
      fps: Math.round((window.__frames.count / elapsed) * 1000),
      worstFrame: window.__frames.worst,
      slowFrames: window.__frames.slow,
    }
  })

  const metrics = await page.evaluate(() => {
    const longTasks = window.__perf.longTasks
    return {
      nodes: document.querySelectorAll('.mindmap-node').length,
      liteNodes: document.querySelectorAll('.mindmap-node.is-lite').length,
      katex: document.querySelectorAll('.mindmap-node .katex').length,
      edges: document.querySelectorAll('.react-flow__edge').length,
      domTotal: document.querySelectorAll('*').length,
      longTaskCount: longTasks.length,
      longTaskTotal: longTasks.reduce((sum, value) => sum + value, 0),
      longTaskMax: longTasks.length ? Math.max(...longTasks) : 0,
      heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    }
  })
  // 低缩放必须整体降级为「标题条」：不该再出现 KaTeX，DOM 也要受控。
  if (zoom < 0.45) {
    if (metrics.liteNodes !== metrics.nodes) {
      problems.push(`低缩放未整体降级：lite=${metrics.liteNodes} / nodes=${metrics.nodes}`)
    }
    if (metrics.katex > 0) problems.push(`低缩放仍在渲染 KaTeX：${metrics.katex}`)
    if (metrics.domTotal > 12000) problems.push(`低缩放 DOM 过大：${metrics.domTotal}`)
  }
  if (metrics.longTaskMax > 400) {
    problems.push(`拖拽出现 ${metrics.longTaskMax}ms 长任务`)
  }
  if (dragMs.length && Math.max(...dragMs) > 700) {
    problems.push(`单次拖拽耗时 ${Math.max(...dragMs)}ms`)
  }
  if (frames.worstFrame > 320) {
    problems.push(`拖拽出现 ${frames.worstFrame}ms 单帧`)
  }
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'zoom-drag', cardCount: CARD_COUNT, zoom, nodesAtZoom, dragMs, frames, ...metrics }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=zoom-memory：PDF 缩放按本书记住；恢复 100% 也会记住，重开文档不回到默认。
if (process.env.STEP === 'zoom-memory') {
  const openDoc = async () => {
    await page.locator('.document-card').first().click()
    await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
    await page.waitForTimeout(900)
  }
  const readZoom = async () => {
    await page.locator('.pdf-dock button', { hasText: '更多' }).click()
    await page.waitForSelector('.pdf-dock-menu', { timeout: 5000 })
    const value = (await page.locator('[data-testid="pdf-dock-zoom-value"]').innerText()).trim()
    await page.locator('.pdf-dock button', { hasText: '更多' }).click()
    await page.waitForTimeout(250)
    return value
  }
  const zoomIn = async (times) => {
    await page.locator('.pdf-dock button', { hasText: '更多' }).click()
    await page.waitForSelector('.pdf-dock-menu', { timeout: 5000 })
    for (let index = 0; index < times; index += 1) {
      await page.locator('[data-testid="pdf-dock-zoom-in"]').click()
    }
    await page.waitForTimeout(350)
  }

  await openDoc()
  const initial = await readZoom()
  if (initial !== '100%') problems.push(`新书默认缩放应为 100%：${initial}`)

  await zoomIn(2)
  const zoomed = (await page.locator('[data-testid="pdf-dock-zoom-value"]').innerText()).trim()
  if (zoomed !== '120%') problems.push(`两次放大后应为 120%：${zoomed}`)
  await page.locator('.pdf-dock button', { hasText: '更多' }).click()
  await page.waitForTimeout(300)

  const stored = await page.evaluate(() => localStorage.getItem('pdfnote.pdf.scale.doc1'))
  if (stored !== '1.2') problems.push(`本书缩放没有落盘：${stored}`)
  const lastStored = await page.evaluate(() => localStorage.getItem('pdfnote.pdf.scale.last'))
  if (lastStored !== '1.2') problems.push(`最近缩放没有落盘：${lastStored}`)

  // 重新加载页面（等同关掉再打开 App），再打开同一本书应还是 120%。
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  await page.waitForTimeout(600)
  await openDoc()
  const restored = await readZoom()
  if (restored !== '120%') problems.push(`重开后没有保持缩放：${restored}`)

  // 恢复 100% 也要记住，不能被「上次的 120%」盖回来。
  await page.locator('.pdf-dock button', { hasText: '更多' }).click()
  await page.waitForSelector('.pdf-dock-menu', { timeout: 5000 })
  await page.locator('[data-testid="pdf-dock-zoom-reset"]').click()
  await page.waitForTimeout(400)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  await page.waitForTimeout(600)
  await openDoc()
  const reset = await readZoom()
  if (reset !== '100%') problems.push(`恢复 100% 后没有保持：${reset}`)

  if (process.env.SHOT) await page.screenshot({ path: '/tmp/pdf-zoom.png' })
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'zoom-memory', initial, zoomed, restored, reset, stored }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=insert-center：PDF 建卡后脑图刷新，新卡必须落在画布当前视口中心，
// 而不是固定原点 / 左下角。这里用脑图自己的「新建」验证同一条落点链路。
if (process.env.STEP === 'insert-center') {
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(1200)

  // 先把画布拖到别处，确保「视口中心」和默认视口不同。
  const pane = await page.locator('.react-flow__pane').first().boundingBox()
  if (!pane) {
    problems.push('画布不可见，无法平移')
  } else {
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2)
    await page.mouse.down()
    await page.mouse.move(pane.x + pane.width / 2 + 180, pane.y + pane.height / 2 + 140, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(500)
  }

  const center = await page.evaluate(() => {
    const host = document.querySelector('.mindmap-flow-host')
    const viewport = document.querySelector('.react-flow__viewport')
    const rect = host.getBoundingClientRect()
    const matrix = new DOMMatrix(getComputedStyle(viewport).transform)
    return {
      x: (rect.width / 2 - matrix.e) / matrix.a,
      y: (rect.height / 2 - matrix.f) / matrix.a,
      zoom: Number(matrix.a.toFixed(3)),
    }
  })

  const createCard = async (question) => {
    await page.locator('.mindmap-float-actions button', { hasText: '新建' }).first().click()
    await page.waitForSelector('.mindmap-editor', { timeout: 4000 })
    await page.locator('.mindmap-editor textarea').first().fill(question)
    await page.getByRole('button', { name: '创建卡片' }).click()
    await page.waitForTimeout(1000)
    const id = await page.evaluate(() => {
      const items = window.__cardState ?? []
      return items[items.length - 1]?.id ?? null
    })
    return page.evaluate((cardId) => {
      const rows = (window.__layoutState ?? []).filter((row) => row.card_id === cardId)
      return rows[rows.length - 1] ?? null
    }, id)
  }

  const first = await createCard('视口中心测试卡一')
  const second = await createCard('视口中心测试卡二')

  const expectX = center.x - 254 / 2
  const expectY = center.y - 190 / 2
  if (!first) problems.push('第一张新卡没有写入布局')
  if (!second) problems.push('第二张新卡没有写入布局')
  if (first) {
    if (Math.abs(first.x - expectX) > 3 || Math.abs(first.y - expectY) > 3) {
      problems.push(`新卡没有落在视口中心：期望 (${expectX.toFixed(0)}, ${expectY.toFixed(0)})，实际 (${first.x}, ${first.y})`)
    }
    if (first.x === 80 && first.y >= 80) problems.push('新卡仍在旧的固定坐标')
  }
  if (first && second) {
    if (Math.abs(second.x - first.x - 36) > 2) {
      problems.push(`连续建卡没有错开：${first.x} → ${second.x}`)
    }
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'insert-center', zoom: center.zoom, center, first, second }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=doc-canvas：这本 PDF 还没有自己的画布（新导入 / 旧版本数据）时，
// 打开应自动补建一张并选中，而不是落到全局 main（上一本书的 AI 拆书内容）。
if (process.env.STEP === 'doc-canvas') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('[data-testid="canvas-select"]', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const picker = page.locator('[data-testid="canvas-select"]').first()
  const ops = await page.evaluate(() => window.__canvasOps ?? [])
  const created = ops.filter((op) => op.kind === 'create' && op.document_id === 'doc1')
  if (created.length !== 1) {
    problems.push(`没有自动补建专属画布：${JSON.stringify(ops)}`)
  }
  const active = await picker.inputValue()
  if (!created.length || active !== created[0].id) {
    problems.push(`自动补建后没有选中新画布：active=${active}`)
  }
  if (created.length && created[0].name !== '测试教材') {
    problems.push(`画布没有用文档标题命名：${created[0].name}`)
  }
  const nodes = await page.locator('.mindmap-node').count()
  if (nodes !== 0) problems.push(`新画布应为空，实际 ${nodes} 个节点`)
  const stored = await page.evaluate(() => {
    try { return localStorage.getItem('pdfnote.mindmap.canvas.doc1') } catch { return null }
  })
  if (!created.length || stored !== created[0].id) {
    problems.push(`没有记住当前画布，下次打开无法自动关联：${stored}`)
  }

  // 回到资料库再打开同一本书：必须复用上次的画布，不能再新建一张。
  await page.getByRole('tab', { name: /资料库/ }).click()
  await page.waitForSelector('.document-card', { timeout: 15000 })
  await page.locator('.document-card').first().click()
  await page.waitForSelector('[data-testid="canvas-select"]', { timeout: 30000 })
  await page.waitForTimeout(1200)
  const opsAfter = await page.evaluate(() => (window.__canvasOps ?? []).filter((op) => op.kind === 'create'))
  const activeAfter = await picker.inputValue()
  if (opsAfter.length !== 1) problems.push(`重新打开文档又新建了画布：${JSON.stringify(opsAfter)}`)
  if (!created.length || activeAfter !== created[0].id) {
    problems.push(`重新打开文档没有关联上次的画布：${activeAfter}`)
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'doc-canvas', active, created, stored }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=textlayer：PDF 文字层必须按 run 渲染 —— 字号来自 PDF transform，
// 基线来自文字项 y；旧的「行高 × 0.86 + 整行拉伸」会让选区压不住字形。
if (process.env.STEP === 'textlayer') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-canvas', { timeout: 30000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: '文字', exact: true }).click()
  await page.waitForSelector('.pdf-text-run', { timeout: 60000 })
  await page.waitForTimeout(700)

  const info = await page.evaluate(() => {
    const layer = document.querySelector('.pdf-text-layer')
    const runs = [...document.querySelectorAll('.pdf-text-run')]
    const lines = [...document.querySelectorAll('.pdf-text-line')]
    return {
      layerHeight: layer ? layer.getBoundingClientRect().height : 0,
      runs: runs.length,
      lines: lines.length,
      linesWithoutRuns: lines.filter((line) => !line.querySelector('.pdf-text-run')).length,
      fontSizes: runs.slice(0, 4).map((run) => parseFloat(getComputedStyle(run).fontSize)),
      firstRunText: runs[0]?.textContent ?? '',
    }
  })

  // 测试 PDF 的正文是 12pt / 页高 792pt，渲染字号应精确等于这个比例（±2%）。
  const expectedRatio = 12 / 792
  const ratio = info.layerHeight > 0 ? info.fontSizes[0] / info.layerHeight : 0
  if (Math.abs(ratio - expectedRatio) > expectedRatio * 0.02) {
    problems.push(`文字层字号比例不符：${ratio.toFixed(5)}，期望 ${expectedRatio.toFixed(5)}`)
  }
  if (info.runs === 0 || info.linesWithoutRuns > 0) {
    problems.push(`文字层没有按 run 渲染：runs=${info.runs} 无 run 行=${info.linesWithoutRuns}`)
  }
  if (!info.firstRunText.includes('PDFNote')) {
    problems.push(`第一个 run 文本异常：${info.firstRunText}`)
  }

  const selection = await page.evaluate(() => {
    const run = document.querySelector('.pdf-text-run')
    const node = run?.querySelector('span')?.firstChild
    if (!node) return null
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, Math.min(4, (node.textContent ?? '').length))
    const current = window.getSelection()
    current?.removeAllRanges()
    current?.addRange(range)
    const rect = range.getBoundingClientRect()
    return { text: current?.toString() ?? '', height: rect.height, width: rect.width }
  })
  if (!selection || selection.text !== 'PDFN') {
    problems.push(`文字层选区异常：${JSON.stringify(selection)}`)
  } else if (selection.height < info.fontSizes[0] * 0.75 || selection.height > info.fontSizes[0] * 1.7) {
    // 选区框是行盒高度（略大于字号），只要覆盖字形即可，不要求等于字号。
    problems.push(`选区高度 ${selection.height.toFixed(1)} 与字号 ${info.fontSizes[0].toFixed(1)} 不匹配`)
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'textlayer', ratio, ...info, selection }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=textlayer：PDF 文字层必须按 run 渲染 —— 字号来自 PDF transform，
// 基线来自文字项 y；旧的「行高 × 0.86 + 整行拉伸」会让选区压不住字形。
if (process.env.STEP === 'textlayer') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-canvas', { timeout: 30000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: '文字', exact: true }).click()
  await page.waitForSelector('.pdf-text-run', { timeout: 60000 })
  await page.waitForTimeout(700)

  const info = await page.evaluate(() => {
    const layer = document.querySelector('.pdf-text-layer')
    const runs = [...document.querySelectorAll('.pdf-text-run')]
    const lines = [...document.querySelectorAll('.pdf-text-line')]
    return {
      layerHeight: layer ? layer.getBoundingClientRect().height : 0,
      runs: runs.length,
      lines: lines.length,
      linesWithoutRuns: lines.filter((line) => !line.querySelector('.pdf-text-run')).length,
      fontSizes: runs.slice(0, 4).map((run) => parseFloat(getComputedStyle(run).fontSize)),
      firstRunText: runs[0]?.textContent ?? '',
    }
  })

  // 测试 PDF 的正文是 12pt / 页高 792pt，渲染字号应精确等于这个比例（±2%）。
  const expectedRatio = 12 / 792
  const ratio = info.layerHeight > 0 ? info.fontSizes[0] / info.layerHeight : 0
  if (Math.abs(ratio - expectedRatio) > expectedRatio * 0.02) {
    problems.push(`文字层字号比例不符：${ratio.toFixed(5)}，期望 ${expectedRatio.toFixed(5)}`)
  }
  if (info.runs === 0 || info.linesWithoutRuns > 0) {
    problems.push(`文字层没有按 run 渲染：runs=${info.runs} 无 run 行=${info.linesWithoutRuns}`)
  }
  if (!info.firstRunText.includes('PDFNote')) {
    problems.push(`第一个 run 文本异常：${info.firstRunText}`)
  }

  const selection = await page.evaluate(() => {
    const run = document.querySelector('.pdf-text-run')
    const node = run?.querySelector('span')?.firstChild
    if (!node) return null
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, Math.min(4, (node.textContent ?? '').length))
    const current = window.getSelection()
    current?.removeAllRanges()
    current?.addRange(range)
    const rect = range.getBoundingClientRect()
    return { text: current?.toString() ?? '', height: rect.height, width: rect.width }
  })
  if (!selection || selection.text !== 'PDFN') {
    problems.push(`文字层选区异常：${JSON.stringify(selection)}`)
  } else if (Math.abs(selection.height - info.fontSizes[0]) > Math.max(2, info.fontSizes[0] * 0.2)) {
    problems.push(`选区高度 ${selection.height.toFixed(1)} 与字号 ${info.fontSizes[0].toFixed(1)} 不匹配`)
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'textlayer', ratio, ...info, selection }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=explain：AI 解析必须对每张有内容的卡片开放。
// 以前用 `card.question.trim() &&` 条件渲染，PDF 划重点建的卡（只有摘录）整条入口被滤掉。
if (process.env.STEP === 'explain') {
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(1500)

  const buttons = await page.evaluate(() => [...document.querySelectorAll('.mindmap-node')].map((node) => {
    const button = node.querySelector('.mindmap-explain-action')
    return {
      hasButton: Boolean(button),
      disabled: button ? button.disabled : null,
      title: button ? button.getAttribute('title') : null,
    }
  }))

  if (buttons.length < 3) problems.push(`卡片数量异常：${buttons.length}`)
  const missing = buttons.filter((item) => !item.hasButton).length
  if (missing) problems.push(`${missing} 张卡片没有 AI 解析入口`)
  // 第 1 张：无 question、有公式摘录 → 可解析，且提示文案指向摘录。
  if (buttons[0]?.disabled !== false) problems.push('只有摘录的卡片 AI 解析被禁用')
  if (!String(buttons[0]?.title ?? '').includes('摘录')) {
    problems.push(`无 question 的卡片提示文案没改：${buttons[0]?.title}`)
  }
  // 第 3 张：三者全空 → 按钮保留但禁用。
  if (buttons[2]?.disabled !== true) problems.push('空卡片的 AI 解析仍可点击')
  if (!String(buttons[2]?.title ?? '').includes('还没有内容')) {
    problems.push(`空卡片提示文案不对：${buttons[2]?.title}`)
  }

  const first = page.locator('.mindmap-node').first()
  await first.locator('.mindmap-explain-action').click()
  await page.waitForTimeout(1600)
  const note = await first.locator('.mindmap-field[data-field="note"] .mindmap-field-text').innerText()
  if (!note.includes('AI 解析')) {
    problems.push(`无 question 的卡片没有写回解析结果：${note.slice(0, 40)}`)
  }
  const errorNode = page.locator('.mindmap-error')
  if ((await errorNode.count()) > 0) {
    problems.push(`AI 解析报错：${await errorNode.first().innerText()}`)
  }

  if (process.env.SHOT) await first.screenshot({ path: '/tmp/pdfnote-explain.png' })
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'explain', buttons, noteChars: note.length }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=ink-erase：橡皮必须可调大小，圈到的笔迹就能擦掉（不必正好点在线上）。
if (process.env.STEP === 'ink-erase') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1500)

  // 进入墨迹工具
  await page.locator('.pdf-dock button', { hasText: '墨迹' }).first().click()
  await page.waitForSelector('.pdf-ink-palette', { timeout: 5000 })

  const svg = page.locator('.pdf-annotation-layer').first()
  const box = await svg.boundingBox()
  if (!box) {
    problems.push('找不到页面画布')
    await browser.close()
    console.log(JSON.stringify({ problems, step: 'ink-erase' }))
    process.exit(1)
  }

  // 画两条线：上面一条、下面一条
  const drawLine = async (y) => {
    await page.mouse.move(box.x + 110, box.y + y)
    await page.mouse.down()
    for (let index = 1; index <= 8; index += 1) {
      await page.mouse.move(box.x + 110 + index * 12, box.y + y)
    }
    await page.mouse.up()
    await page.waitForTimeout(200)
  }
  await drawLine(180)
  await drawLine(280)

  const inkCount = () => page.locator('.pdf-ink').count()
  if ((await inkCount()) !== 2) problems.push(`画两条线后应有 2 条墨迹，实际 ${await inkCount()}`)

  // 笔宽滑杆：浮在墨迹小菜单上方，可拖到两端
  await page.locator('[data-testid="ink-size-trigger-pen"]').click()
  await page.waitForSelector('[data-testid="ink-size-popover-pen"]', { timeout: 5000 })
  const penSlider = page.locator('[data-testid="ink-size-slider-pen"]')
  const penBounds = await penSlider.evaluate((input) => ({ min: Number(input.min), max: Number(input.max) }))
  if (!(penBounds.min === 0.0018 && penBounds.max === 0.0072)) {
    problems.push(`笔宽滑杆范围异常：${JSON.stringify(penBounds)}`)
  }
  await penSlider.focus()
  await page.keyboard.press('Home')
  await page.waitForTimeout(200)
  const penMin = await page.locator('[data-testid="ink-size-value-pen"]').innerText()
  if (!penMin.includes('1.8')) problems.push(`笔宽最小值不是「细」：${penMin}`)
  await page.keyboard.press('End')
  await page.waitForTimeout(200)
  const penMax = await page.locator('[data-testid="ink-size-value-pen"]').innerText()
  if (!penMax.includes('7.2')) problems.push(`笔宽最大值异常：${penMax}`)

  // 点橡皮：半径滑杆浮层出现，最小 = 小(8)，最大 = 特大(56)
  await page.locator('.pdf-ink-palette > button', { hasText: '橡皮' }).click()
  await page.locator('[data-testid="ink-size-trigger-eraser"]').click()
  await page.waitForSelector('[data-testid="ink-size-popover-eraser"]', { timeout: 5000 })
  const eraserSlider = page.locator('[data-testid="ink-size-slider-eraser"]')
  const eraserBounds = await eraserSlider.evaluate((input) => ({
    min: Number(input.min), max: Number(input.max), step: Number(input.step),
  }))
  if (!(eraserBounds.min === 8 && eraserBounds.max === 56 && eraserBounds.step === 1)) {
    problems.push(`橡皮半径滑杆范围异常：${JSON.stringify(eraserBounds)}`)
  }
  await eraserSlider.focus()
  await page.keyboard.press('Home')
  await page.waitForTimeout(150)
  const eraserMin = await page.locator('[data-testid="ink-size-value-eraser"]').innerText()
  if (!eraserMin.includes('8')) problems.push(`橡皮最小值不是「小」：${eraserMin}`)
  await page.keyboard.press('End')
  await page.waitForTimeout(200)
  const eraserMax = await page.locator('[data-testid="ink-size-value-eraser"]').innerText()
  if (!eraserMax.includes('56')) problems.push(`橡皮最大值不是「特大」：${eraserMax}`)
  if (process.env.SHOT) {
    // 元素截图会把浮层裁掉，必须截整个视口才能看到浮在菜单上方的滑杆。
    await page.screenshot({ path: '/tmp/pdfnote-eraser-palette.png' })
  }

  // 拖到最大后，页面上的光标圆圈半径要跟着变
  await page.mouse.move(box.x + 150, box.y + 180)
  await page.waitForTimeout(350)
  const cursor = await page.evaluate(() => {
    const circle = document.querySelector('.pdf-eraser-cursor')
    return circle ? Number.parseFloat(circle.getAttribute('r') ?? '0') : 0
  })
  if (!(cursor > 20)) problems.push(`特大橡皮的光标半径太小：${cursor}`)
  if (process.env.SHOT) {
    await svg.screenshot({ path: '/tmp/pdfnote-eraser-cursor.png' })
  }

  // 悬停命中：靠近上面那条线，它应该高亮
  await page.mouse.move(box.x + 150, box.y + 196)
  await page.waitForTimeout(300)
  const hovered = await page.locator('.pdf-ink.is-hover').count()
  if (hovered < 1) problems.push('悬停在笔迹附近时没有命中高亮')

  // 按住横穿两条线：特大橡皮一次擦掉
  await page.mouse.move(box.x + 150, box.y + 150)
  await page.mouse.down()
  for (let step = 0; step <= 10; step += 1) {
    await page.mouse.move(box.x + 150, box.y + 150 + step * 18)
    await page.waitForTimeout(60)
  }
  await page.mouse.up()
  await page.waitForTimeout(600)

  const after = await inkCount()
  const stored = await page.evaluate(() => (window.__inkState ?? []).length)
  if (after !== 0) problems.push(`拖动擦除后仍有 ${after} 条墨迹未删`)
  if (stored !== 0) problems.push(`后端还留着 ${stored} 条墨迹`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'ink-erase', penBounds, penMin, penMax, eraserBounds, eraserMin, eraserMax, cursor, hovered, after, stored }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=style：卡片右键菜单必须能打开样式面板，主题一键替换整套、
// 单项可自定义、选择按画布保存在本地。
if (process.env.STEP === 'style') {
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(1400)

  const node = page.locator('.react-flow__node').first()
  await node.click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 5000 })
  const styleItem = page.locator('.context-menu-item', { hasText: '卡片样式' })
  if (!(await styleItem.count())) problems.push('卡片右键菜单没有「卡片样式」入口')
  await styleItem.first().click()
  await page.waitForSelector('[data-testid="style-panel"]', { timeout: 5000 })
  await page.waitForTimeout(300)
  if (process.env.SHOT) {
    await page.locator('[data-testid="style-panel"]').screenshot({ path: '/tmp/pdfnote-style-panel.png' })
  }

  const readCard = () => page.evaluate(() => {
    const card = document.querySelector('.mindmap-node')
    const title = document.querySelector('.mindmap-node-header h3')
    const root = document.querySelector('.mindmap-workspace')
    return {
      bg: getComputedStyle(card).backgroundColor,
      radius: getComputedStyle(card).borderRadius,
      titleSize: title ? getComputedStyle(title).fontSize : null,
      theme: root?.dataset.mmTheme ?? null,
      surface: root?.dataset.mmSurface ?? null,
      density: root?.dataset.mmDensity ?? null,
      stored: localStorage.getItem('pdfnote.mindmap.style.main'),
    }
  })

  const before = await readCard()
  if (before.theme !== 'paper') problems.push(`默认主题不是 paper：${before.theme}`)
  if (before.bg !== 'rgb(255, 255, 255)') problems.push(`默认卡面不是白色：${before.bg}`)

  // 1) 一键换整套：墨色
  await page.locator('[data-testid="style-theme-ink"]').click()
  await page.waitForTimeout(400)
  const ink = await readCard()
  if (ink.theme !== 'ink') problems.push(`主题没有切到 ink：${ink.theme}`)
  if (ink.bg !== 'rgb(36, 41, 37)') problems.push(`墨色卡面没有生效：${ink.bg}`)
  if (!ink.stored || !ink.stored.includes('ink')) problems.push('样式没有写入本地偏好')

  // 2) 二十四节气色板：直接点色块换这张卡的颜色，不必再靠 Q 徽标循环
  const swatchCount = await page.locator('[data-testid^="style-swatch-"]').count()
  if (swatchCount !== 24) problems.push(`色板不是 24 色：${swatchCount}`)
  const readTone = () => page.evaluate(() => {
    const node = document.querySelector('.mindmap-node')
    return {
      bar: getComputedStyle(node).borderLeftColor,
      stored: localStorage.getItem('pdfnote.mindmap.tone'),
    }
  })
  const toneBefore = await readTone()
  await page.locator('[data-testid="style-swatch-5"]').click()
  await page.waitForTimeout(350)
  const tonePicked = await readTone()
  if (tonePicked.bar === toneBefore.bar) problems.push('点色块没有改变卡片颜色')
  if (!tonePicked.stored || !tonePicked.stored.includes('"c1"')) {
    problems.push(`手动配色没有落盘：${tonePicked.stored}`)
  }
  await page.locator('[data-testid="style-tone-auto"]').click()
  await page.waitForTimeout(350)
  const toneAuto = await readTone()
  if (toneAuto.bar === tonePicked.bar) problems.push('点「跟随子树」没有恢复自动配色')

  // 3) 单项自定义：大圆角 + 宽松密度
  await page.locator('[data-testid="style-radius-round"]').click()
  await page.waitForTimeout(250)
  await page.locator('[data-testid="style-density-roomy"]').click()
  await page.waitForTimeout(350)
  const custom = await readCard()
  if (custom.radius !== '14px') problems.push(`圆角没有变成 14px：${custom.radius}`)
  if (custom.titleSize !== '10.5px') problems.push(`密度没有变成宽松：字号 ${custom.titleSize}`)

  // 4) 换主题会清掉自定义覆盖
  await page.locator('[data-testid="style-theme-outline"]').click()
  await page.waitForTimeout(350)
  const outline = await readCard()
  if (outline.radius !== '2px') problems.push(`线框主题圆角应为 2px：${outline.radius}`)
  if (outline.titleSize !== '10px') problems.push(`换主题没有清掉密度覆盖：${outline.titleSize}`)

  // 5) 新增「色块」主题：实心标题栏 + 深墨连线（圆点、无箭头）+ 隐藏链接标签
  const readLook = () => page.evaluate(() => {
    const root = document.querySelector('.mindmap-workspace')
    const node = document.querySelector('.mindmap-node')
    const header = node?.querySelector('.mindmap-node-header')
    const title = node?.querySelector('.mindmap-node-header h3')
    const hexToRgb = (hex) => {
      const value = hex.replace('#', '')
      if (value.length !== 6) return ''
      const number = parseInt(value, 16)
      return `rgb(${(number >> 16) & 255}, ${(number >> 8) & 255}, ${number & 255})`
    }
    const luminance = (color) => {
      const [r, g, b] = (color.match(/\d+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number)
      const channel = (value) => {
        const srgb = value / 255
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }
    const contrast = (a, b) => {
      const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (light + 0.05) / (dark + 0.05)
    }
    const paths = [...document.querySelectorAll('.react-flow__edge-path')]
    // 关联链接是虚线（stroke-dasharray），层级连线是实线；用它区分最稳。
    const isLink = (path) => getComputedStyle(path).strokeDasharray !== 'none'
    const hierarchyPaths = paths.filter((path) => !isLink(path))
    const linkPaths = paths.filter((path) => isLink(path))
    const bar = node ? getComputedStyle(node).getPropertyValue('--tone-bar').trim() : ''
    const wash = node ? getComputedStyle(node).getPropertyValue('--tone-wash').trim() : ''
    return {
      theme: root?.dataset.mmTheme ?? null,
      headerAttr: root?.dataset.mmHeader ?? null,
      headerBg: header ? getComputedStyle(header).backgroundColor : null,
      barRgb: bar ? hexToRgb(bar) : '',
      washRgb: wash ? hexToRgb(wash) : '',
      titleContrast: title && header
        ? contrast(getComputedStyle(title).color, getComputedStyle(header).backgroundColor)
        : 0,
      stripe: node ? getComputedStyle(node).borderLeftWidth : null,
      strokes: hierarchyPaths.map((path) => getComputedStyle(path).stroke),
      markerEnds: hierarchyPaths.map((path) => path.getAttribute('marker-end')).filter(Boolean),
      linkStrokes: linkPaths.map((path) => getComputedStyle(path).stroke),
      linkLabels: document.querySelectorAll('.react-flow__edge-text, .react-flow__edge-textbg').length,
      dots: document.querySelectorAll('.react-flow__edge circle').length,
    }
  })

  await page.locator('[data-testid="style-theme-block"]').click()
  await page.waitForTimeout(500)
  const block = await readLook()
  if (block.theme !== 'block') problems.push(`主题没有切到 block：${block.theme}`)
  if (block.headerBg !== block.barRgb) problems.push(`实心头背景不是主色：${block.headerBg} vs ${block.barRgb}`)
  if (block.titleContrast < 4.5) problems.push(`实心头字色对比度不足：${block.titleContrast.toFixed(2)}`)
  if (block.stripe !== '0px') problems.push(`实心头应去掉左侧色条：${block.stripe}`)
  if (!block.strokes.length) problems.push('画布没有渲染连线')
  if (!block.strokes.every((stroke) => stroke === 'rgb(47, 58, 51)')) {
    problems.push(`层级连线不是深墨色：${block.strokes.slice(0, 3)}`)
  }
  if (block.markerEnds.length > 0) problems.push(`深墨连线不应有箭头：${block.markerEnds.length}`)
  if (block.dots < 2) problems.push(`连线端点圆点缺失：${block.dots}`)
  if (process.env.SHOT) {
    await page.locator('.mindmap-workspace').first().screenshot({ path: '/tmp/pdfnote-style-block-solid.png' })
  }
  if (process.env.STYLE_LINK === '1') {
    if (block.linkLabels !== 0) problems.push(`色块主题不应显示链接标签：${block.linkLabels}`)
    // 关联链接跟随源卡片色调（不是默认蓝灰 #7d9dab）。
    if (block.linkStrokes.length && block.linkStrokes.every((stroke) => stroke === 'rgb(125, 157, 171)')) {
      problems.push(`关联链接没有跟随色调：${block.linkStrokes.join(',')}`)
    }
  }

  // 6) 单项覆盖：标题栏改回淡底、链接标签打开（都不该被主题锁死）
  await page.locator('[data-testid="style-header-tint"]').click()
  await page.waitForTimeout(350)
  const tinted = await readLook()
  if (tinted.headerBg !== tinted.washRgb) problems.push(`标题栏没有回到淡底：${tinted.headerBg} vs ${tinted.washRgb}`)
  await page.locator('[data-testid="style-link-labels-on"]').click()
  await page.waitForTimeout(350)
  const labelled = await readLook()
  if (process.env.STYLE_LINK === '1' && labelled.linkLabels < 1) problems.push('打开「链接标签」后没有显示标签')

  // 7) 重载后仍然生效
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.app-shell')
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(1200)
  const after = await readCard()
  if (after.theme !== 'block') problems.push(`重载后主题丢失：${after.theme}`)
  if (after.radius !== '8px') problems.push(`重载后圆角丢失：${after.radius}`)

  if (process.env.SHOT) {
    await page.locator('.mindmap-workspace').first().screenshot({ path: '/tmp/pdfnote-style-block.png' })
  }
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'style', before, ink, custom, outline, block, tinted, labelled, after }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=tone：卡片必须按「子树根」分到二十四节气色，而不是一片同色。
// 配合 ARRANGE_FOREST=1 CARD_COUNT=26 跑（26 张互不相连的卡片 = 26 棵独立子树）。
if (process.env.STEP === 'tone') {
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(1500)

  const info = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.mindmap-node')]
    const toneOf = (node) => [...node.classList].find((name) => name.startsWith('mindmap-tone-')) ?? null
    const tones = nodes.map(toneOf)
    const bars = [...new Set(nodes.map((node) => getComputedStyle(node).getPropertyValue('--tone-bar').trim()))]
    const header = nodes[0]?.querySelector('.mindmap-node-header') ?? null
    return {
      total: nodes.length,
      missingTone: tones.filter((tone) => tone === null).length,
      distinct: new Set(tones).size,
      distinctBars: bars.length,
      sampleBars: bars.slice(0, 8),
      borderLeft: nodes[0] ? getComputedStyle(nodes[0]).borderLeftColor : null,
      headerBg: header ? getComputedStyle(header).backgroundColor : null,
      bodyBg: nodes[0] ? getComputedStyle(nodes[0]).backgroundColor : null,
    }
  })

  if (info.total < 20) problems.push(`卡片数量异常：${info.total}`)
  if (info.missingTone > 0) problems.push(`${info.missingTone} 个节点没有色调类`)
  if (info.distinct < 10) problems.push(`森林场景只有 ${info.distinct} 种色调，颜色仍然单调`)
  if (info.distinct !== info.distinctBars) {
    problems.push(`色调类与 CSS 变量不一致：${info.distinct} 类 / ${info.distinctBars} 色`)
  }
  if (info.bodyBg !== 'rgb(255, 255, 255)') problems.push(`卡片底不是白色：${info.bodyBg}`)

  // 点徽标 → 换下一个节气色，并写入本地偏好
  const firstNode = page.locator('.react-flow__node').first()
  const toneOfNode = () => firstNode.evaluate((element) =>
    [...element.querySelector('.mindmap-node').classList].find((name) => name.startsWith('mindmap-tone-')) ?? null)
  const before = await toneOfNode()
  await firstNode.locator('.mindmap-node-index').click()
  await page.waitForTimeout(500)
  const after = await toneOfNode()
  if (before === after) problems.push(`点击徽标没有换色：仍是 ${before}`)

  const stored = await page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('pdfnote.mindmap.tone') ?? 'null') } catch { return null }
  })
  if (!stored || Object.keys(stored).length === 0) problems.push('手动换色没有写入 localStore')
  if (after) {
    const index = Number(String(after).replace('mindmap-tone-', ''))
    const saved = Object.values(stored ?? {}).map(Number)
    if (!saved.includes(index)) problems.push(`本地偏好和画布颜色不一致：${saved} vs ${index}`)
  }

  // 森林场景整理成网格：26 棵树挤成一行时看不出配色层次。
  const arrange = page.getByRole('button', { name: '整理', exact: true })
  if (await arrange.count()) {
    await arrange.first().click()
    await page.waitForTimeout(1200)
  }
  await page.locator('.mindmap-workspace').first().screenshot({ path: '/tmp/tone-cards.png' })

  // 低缩放（lite）下颜色是唯一的辨认依据：节点必须保留各自的色调，不能退回一片灰。
  const pane = await page.locator('.react-flow__pane').first().boundingBox()
  let lite = null
  if (pane) {
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2)
    await page.keyboard.down('Meta')
    for (let index = 0; index < 10; index += 1) {
      await page.mouse.wheel(0, 300)
      await page.waitForTimeout(120)
    }
    await page.keyboard.up('Meta')
    await page.waitForTimeout(700)
    lite = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('.mindmap-node.is-lite')]
      return {
        count: nodes.length,
        withTone: nodes.filter((node) => [...node.classList].some((name) => name.startsWith('mindmap-tone-'))).length,
        distinctBars: new Set(nodes.map((node) => getComputedStyle(node).getPropertyValue('--tone-bar').trim())).size,
        backgrounds: new Set(nodes.map((node) => getComputedStyle(node).backgroundColor)).size,
      }
    })
    if (lite.count === 0) problems.push('低缩放没有进入 lite 模式')
    if (lite.withTone !== lite.count) problems.push(`lite 节点丢失色调：${lite.withTone}/${lite.count}`)
    if (lite.distinctBars < 3) problems.push(`lite 只剩 ${lite.distinctBars} 种颜色`)
    await page.locator('.mindmap-workspace').first().screenshot({ path: '/tmp/tone-lite.png' })
  }

  // 微缩导航图（独立视图才有 MiniMap）：色块必须跟随节气色调，不能一片同色。
  await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()
  await page.waitForTimeout(400)
  await page.locator('.app-segment', { hasText: '脑图' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForSelector('.react-flow__minimap-node', { timeout: 10000 }).catch(() => null)
  await page.waitForTimeout(800)
  const minimap = await page.evaluate(() => {
    // MiniMap 的 rect 用 style.fill 上色，computed style 归一成 rgb()，与 --tone-bar 的 hex 对齐。
    const toRgb = (hex) => {
      const value = hex.trim().replace('#', '')
      if (value.length !== 6) return ''
      const number = parseInt(value, 16)
      return `rgb(${(number >> 16) & 255}, ${(number >> 8) & 255}, ${number & 255})`
    }
    const bars = new Set(
      [...document.querySelectorAll('.mindmap-node')]
        .map((node) => toRgb(getComputedStyle(node).getPropertyValue('--tone-bar')))
        .filter(Boolean),
    )
    const rects = [...document.querySelectorAll('.react-flow__minimap-node')]
    const fills = rects.map((rect) => getComputedStyle(rect).fill)
    return {
      rectCount: rects.length,
      distinctFills: new Set(fills).size,
      offTone: fills.filter((fill) => !bars.has(fill)).length,
    }
  })
  if (minimap.rectCount === 0) problems.push('独立视图未渲染微缩导航图')
  if (minimap.distinctFills < 3) problems.push(`微缩图颜色单调：${minimap.distinctFills} 种`)
  if (minimap.offTone > 0) problems.push(`微缩图有 ${minimap.offTone} 个色块不跟随节点色调`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'tone', ...info, before, after, stored, lite, minimap }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=board：卡片盒按标签分栏、过滤、拖拽改标签。配合 BOARD=1 CARD_COUNT=8 跑。
if (process.env.STEP === 'board') {
  await page.locator('.app-segment', { hasText: '卡片盒' }).click()
  await page.waitForSelector('.board-columns', { timeout: 10000 })
  await page.waitForTimeout(300)

  const readBoard = () => page.evaluate(() => {
    const columns = [...document.querySelectorAll('.board-column')]
    return {
      labels: columns.map((column) => column.dataset.columnLabel),
      counts: Object.fromEntries(columns.map((column) => [
        column.dataset.columnId,
        column.querySelectorAll('.board-card').length,
      ])),
      total: document.querySelectorAll('.board-card').length,
    }
  })

  const initial = await readBoard()
  for (const label of ['#心内', '#药理', '未分组']) {
    if (!initial.labels.includes(label)) problems.push(`缺少分栏 ${label}：${initial.labels.join(',')}`)
  }
  if (!initial.labels.includes('#空标签')) problems.push('空标签列没有保留（拖拽需要落点）')
  if (initial.counts.__untagged__ !== 2) problems.push(`未分组应为 2 张：${initial.counts.__untagged__}`)
  // 多标签卡片会同时出现在两列：8 张卡共 10 个落位。
  if (initial.total !== 10) problems.push(`标签列卡片总数应为 10：${initial.total}`)

  // 标签过滤
  await page.locator('[data-testid="board-tag"]').selectOption('药理')
  await page.waitForTimeout(250)
  const byTag = await readBoard()
  if (byTag.counts['心内'] !== 2) problems.push(`按药理过滤后心内应为 2 张：${byTag.counts['心内']}`)
  if (byTag.counts.__untagged__ !== 0) problems.push(`按药理过滤后未分组应为 0：${byTag.counts.__untagged__}`)

  // 关键词过滤（先清标签筛选）
  await page.locator('[data-testid="board-tag"]').selectOption('')
  await page.locator('[data-testid="board-search"]').fill('概念卡片 2')
  await page.waitForTimeout(250)
  // 多标签卡片会同时出现在两列，命中数要按卡号去重，不能数 DOM 节点。
  const searchHits = await page.evaluate(() => new Set(
    [...document.querySelectorAll('.board-card')].map((element) => element.dataset.cardId),
  ).size)
  if (searchHits !== 1) problems.push(`搜索命中卡片数异常：${searchHits}`)
  await page.locator('[data-testid="board-search"]').fill('')
  await page.waitForTimeout(250)

  // 书目分组：只有 c1 有原文位置
  await page.locator('[data-testid="board-group-document"]').click()
  await page.waitForTimeout(250)
  const byDocument = await readBoard()
  if (!byDocument.labels.includes('测试教材')) problems.push(`书目分组缺少文档列：${byDocument.labels.join(',')}`)
  if (!byDocument.labels.includes('未关联文档')) problems.push('书目分组缺少未关联列')

  // 状态分组：固定三档
  await page.locator('[data-testid="board-group-state"]').click()
  await page.waitForTimeout(250)
  const byState = await readBoard()
  if (byState.labels.join(',') !== '新卡,学习中,复习中') problems.push(`状态分栏异常：${byState.labels.join(',')}`)
  if (byState.counts.new !== 2 || byState.counts.learning !== 3 || byState.counts.review !== 3) {
    problems.push(`状态分组数量异常：${JSON.stringify(byState.counts)}`)
  }

  // 拖拽：把只有「心内」的 c1 拖到空标签列
  await page.locator('[data-testid="board-group-tag"]').click()
  await page.waitForTimeout(300)
  await page.locator('.board-card[data-card-id="c1"]').first()
    .dragTo(page.locator('.board-column[data-column-id="空标签"]'))
  await page.waitForTimeout(700)
  const draggedTags = await page.evaluate(() => window.__cardState.find((item) => item.id === 'c1')?.tags ?? [])
  if (JSON.stringify(draggedTags) !== JSON.stringify(['空标签'])) {
    problems.push(`拖拽后标签应为 [空标签]：${JSON.stringify(draggedTags)}`)
  }
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(800)
  const undoneTags = await page.evaluate(() => window.__cardState.find((item) => item.id === 'c1')?.tags ?? [])
  if (JSON.stringify(undoneTags) !== JSON.stringify(['心内'])) {
    problems.push(`⌘Z 没有恢复标签：[${undoneTags}]`)
  }
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(800)
  const redoneTags = await page.evaluate(() => window.__cardState.find((item) => item.id === 'c1')?.tags ?? [])
  if (JSON.stringify(redoneTags) !== JSON.stringify(['空标签'])) {
    problems.push(`⇧⌘Z 没有重做标签：[${redoneTags}]`)
  }
  const afterDrag = await readBoard()
  if (afterDrag.counts['空标签'] !== 1) problems.push(`空标签列应有 1 张：${afterDrag.counts['空标签']}`)
  if (afterDrag.counts['心内'] !== 3) problems.push(`心内列应剩 3 张：${afterDrag.counts['心内']}`)

  if (process.env.SHOT) {
    await page.screenshot({ path: '/tmp/pdfnote-board.png' })
  }

  // 点卡片回原文：c1 有 source_ref，应打开文档工作台
  await page.locator('.board-card[data-card-id="c1"]').first().click()
  await page.waitForSelector('.study-workspace', { timeout: 30000 })
    .catch(() => problems.push('点卡片没有回到原文工作台'))

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'board', initial, byTag, byDocument, byState, afterDrag, draggedTags }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=recall：文档回忆要把手写与留白一起藏起来，退出后恢复。配合 RECALL_SEED=1 跑。
if (process.env.STEP === 'recall') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const readRecall = () => page.evaluate(() => ({
    inks: document.querySelectorAll('.pdf-ink').length,
    notes: document.querySelectorAll('.pdf-note').length,
    masks: document.querySelectorAll('.pdf-recall-mask').length,
  }))

  const before = await readRecall()
  if (before.inks < 1) problems.push(`预置手写没有渲染：${before.inks}`)
  if (before.notes < 1) problems.push(`预置留白没有渲染：${before.notes}`)

  await page.locator('button[title="文档遮挡回忆"]').first().click()
  await page.waitForTimeout(700)

  // AI 提示：选中遮挡块后在揭示前给出线索
  await page.locator('[data-mask-index="0"]').first().click()
  await page.waitForTimeout(400)
  const hintPanel = page.locator('[data-testid="pdf-recall-hint"]')
  if (await hintPanel.count() === 0) {
    problems.push('文档回忆没有 AI 提示入口')
  } else {
    await page.locator('[data-testid="pdf-hint-button"]').click()
    await page.waitForTimeout(700)
    const hintText = await hintPanel.innerText()
    if (!hintText.includes('不确定性')) problems.push(`文档回忆提示内容不对：${hintText}`)
    if (!hintText.includes('提示不写进卡片')) problems.push('文档回忆提示缺少说明')
    if (process.env.SHOT) await page.screenshot({ path: '/tmp/pdf-recall-hint.png' })
  }

  // 并排脑图必须被遮住（否则答案就摊在右边）
  const mask = page.locator('[data-testid="study-recall-mask"]')
  if (await mask.count() === 0) problems.push('回忆态没有遮住脑图分栏')
  const mindmapHidden = await page.evaluate(() => {
    const pane = document.querySelector('.mindmap-workspace')
    if (!pane) return null
    return getComputedStyle(pane).visibility
  })
  if (mindmapHidden !== 'hidden') problems.push(`脑图没有真正隐藏：${mindmapHidden}`)
  if (process.env.SHOT) await page.screenshot({ path: '/tmp/recall-mask.png' })

  const during = await readRecall()
  if (during.inks !== 0) problems.push(`回忆态仍显示手写：${during.inks}`)
  if (during.notes !== 0) problems.push(`回忆态仍显示留白：${during.notes}`)
  if (during.masks < 1) problems.push(`回忆态没有遮挡块：${during.masks}`)

  await page.locator('button[title="文档遮挡回忆"]').first().click()
  await page.waitForTimeout(500)
  if (await page.locator('[data-testid="study-recall-mask"]').count() !== 0) problems.push('退出回忆后遮罩仍在')
  const after = await readRecall()
  if (after.inks !== before.inks) problems.push(`退出回忆后手写没有恢复：${after.inks}/${before.inks}`)
  if (after.notes !== before.notes) problems.push(`退出回忆后留白没有恢复：${after.notes}/${before.notes}`)

  // 从遮罩上的按钮退出：不用回到工具坞
  await page.locator('button[title="文档遮挡回忆"]').first().click()
  await page.waitForTimeout(600)
  await page.locator('[data-testid="study-recall-mask-exit"]').click()
  await page.waitForTimeout(600)
  const maskExit = await page.evaluate(() => ({
    mask: document.querySelectorAll('[data-testid="study-recall-mask"]').length,
    visible: getComputedStyle(document.querySelector('.mindmap-workspace')).visibility,
    inks: document.querySelectorAll('.pdf-ink').length,
  }))
  if (maskExit.mask !== 0) problems.push('遮罩按钮没有退出回忆')
  if (maskExit.visible !== 'visible') problems.push(`遮罩退出后脑图仍隐藏：${maskExit.visible}`)
  if (maskExit.inks !== before.inks) problems.push(`遮罩退出后手写没有恢复：${maskExit.inks}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'recall', before, during, after, mindmapHidden, maskExit }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=cloze：文档回忆的挖空填空。配合 CLOZE_SEED=1 跑：
// c1（ann-1）是公式摘录 → 退化成整句回忆；c4（ann-3）有完整句子 → 生成 2 个空。
if (process.env.STEP === 'cloze') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)

  const toggleRecall = async () => {
    await page.locator('button[title="文档遮挡回忆"]').first().click()
    await page.waitForTimeout(600)
  }

  await toggleRecall()
  const masksBefore = await page.locator('.pdf-recall-mask').count()
  if (masksBefore < 3) problems.push(`遮挡块不足：${masksBefore}`)
  const toggleActive = await page.locator('[data-cloze-toggle]').first().evaluate((el) => el.classList.contains('is-active'))
  if (!toggleActive) problems.push('回忆态没有默认开启挖空')

  // 公式摘录：不硬挖空，给出「揭示这段摘录」，且未完成前不能显示整段原文。
  await page.locator('[data-mask-index="0"]').click()
  await page.waitForTimeout(300)
  const formula = await page.evaluate(() => ({
    fallback: document.querySelectorAll('.pdf-cloze-fallback').length,
    inputs: document.querySelectorAll('.pdf-cloze-input').length,
    reveal: document.querySelectorAll('.pdf-cloze-fallback button').length,
    text: document.querySelector('.pdf-cloze-fallback')?.textContent ?? '',
  }))
  if (formula.fallback !== 1) problems.push(`公式摘录没有退化成整句回忆：${formula.fallback}`)
  if (formula.inputs !== 0) problems.push(`公式摘录不应生成输入框：${formula.inputs}`)
  if (formula.reveal !== 1) problems.push('公式摘录没有提供揭示入口')
  if (!formula.text.includes('公式')) problems.push(`公式退化的说明不对：${formula.text}`)

  // 句子摘录：点开是输入框（c4 那句能挖出 2 个空）。
  await page.locator('[data-mask-index="2"]').click()
  await page.waitForTimeout(300)
  const blankCount = await page.locator('.pdf-cloze-input').count()
  if (blankCount !== 2) problems.push(`c4 那句应挖出 2 个空：${blankCount}`)
  // 记录本轮挖的词（aria-label 里带首字与字数），用来验证「再进一次会换空」。
  const readBlankHints = () => page.evaluate(() => [...document.querySelectorAll('.pdf-cloze-input')]
    .map((element) => element.getAttribute('aria-label') ?? ''))
  const firstHints = await readBlankHints()

  // 先故意答错：标红 + 给出正确答案，且不揭示遮罩、不出现评分。
  await page.locator('.pdf-cloze-input').first().fill('完全不对的答案')
  await page.locator('.pdf-cloze-actions button.is-primary').click()
  await page.waitForTimeout(300)
  const wrong = await page.evaluate(() => ({
    feedback: document.querySelector('[data-cloze-feedback]')?.textContent ?? '',
    wrongInputs: document.querySelectorAll('.pdf-cloze-input.is-wrong').length,
    masks: document.querySelectorAll('.pdf-recall-mask').length,
    rating: document.querySelectorAll('.pdf-rating-buttons button').length,
  }))
  if (!wrong.feedback.includes('应为')) problems.push(`答错没有给出正确答案：${wrong.feedback}`)
  if (wrong.wrongInputs < 1) problems.push('答错没有标红')
  if (wrong.masks !== masksBefore) problems.push(`答错不该揭示遮罩：${wrong.masks}/${masksBefore}`)
  if (wrong.rating !== 0) problems.push('未揭示就出现了评分按钮')

  // 清空后检查一次，把所有空的标准答案从反馈里读出来（按空顺序）。
  await page.locator('.pdf-cloze-actions button', { hasText: '重来' }).click()
  await page.waitForTimeout(200)
  await page.locator('.pdf-cloze-actions button.is-primary').click()
  await page.waitForTimeout(300)
  const emptyFeedback = await page.locator('[data-cloze-feedback]').textContent()
  const answers = [...emptyFeedback.matchAll(/(?:应为|答案是)「(.+?)」/g)].map((match) => match[1])
  if (answers.length !== blankCount) problems.push(`正确答案数量不匹配：${answers.length}/${blankCount}`)

  for (let index = 0; index < answers.length; index += 1) {
    await page.locator('.pdf-cloze-input').nth(index).fill(answers[index])
  }
  await page.locator('.pdf-cloze-actions button.is-primary').click()
  await page.waitForTimeout(500)
  // 文档工作区是左 PDF 右脑图（embedded），揭示后评分条浮在 PDF 右上角，而不是右侧检查器。
  const solved = await page.evaluate(() => ({
    masks: document.querySelectorAll('.pdf-recall-mask').length,
    rating: document.querySelectorAll('.pdf-recall-float button').length,
    cloze: document.querySelectorAll('[data-cloze-panel]').length,
    notice: document.querySelector('.pdf-operation-bar')?.textContent ?? '',
  }))
  if (solved.masks !== masksBefore - 1) problems.push(`全部答对后遮罩没有消失：${solved.masks}/${masksBefore}`)
  if (solved.rating !== 4) problems.push(`答对后没有出现评分：${solved.rating}`)
  if (solved.cloze !== 0) problems.push('答对后填空面板没有收起')
  if (!solved.notice.includes('全部补齐')) problems.push(`缺少完成提示：${solved.notice}`)

  // 关掉挖空：遮挡块回到「点击揭示」的整块回忆。
  await toggleRecall()
  await toggleRecall()
  // 第二次进入回忆应该换一批空（同一个 turn 内稳定，换了会话才轮换）。
  await page.locator('[data-mask-index="2"]').click()
  await page.waitForTimeout(300)
  const secondHints = await readBlankHints()
  if (secondHints.length !== firstHints.length) {
    problems.push(`换空后空数变了：${secondHints.length}/${firstHints.length}`)
  } else if (secondHints.join('|') === firstHints.join('|')) {
    problems.push(`再次进入回忆没有换空：${secondHints.join(' / ')}`)
  }
  await page.locator('[data-cloze-toggle]').first().click()
  await page.waitForTimeout(300)
  const offActive = await page.locator('[data-cloze-toggle]').first().evaluate((el) => el.classList.contains('is-active'))
  if (offActive) problems.push('关闭挖空后开关仍是激活态')
  await page.locator('[data-mask-index="2"]').click()
  await page.waitForTimeout(300)
  const plainReveal = await page.evaluate(() => ({
    masks: document.querySelectorAll('.pdf-recall-mask').length,
    panels: document.querySelectorAll('[data-cloze-panel]').length,
    rating: document.querySelectorAll('.pdf-recall-float button').length,
  }))
  if (plainReveal.masks !== masksBefore - 1) problems.push(`关闭挖空后点击没有直接揭示：${plainReveal.masks}`)
  if (plainReveal.panels !== 0) problems.push('关闭挖空后仍渲染填空面板')
  if (plainReveal.rating !== 4) problems.push('关闭挖空后揭示没有出现评分')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'cloze', masksBefore, blankCount, answers, firstHints, secondHints, wrong, solved, plainReveal }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=two-pass：粗读精读的阶段切换、粗读的工具门禁、自由召回与持久化。
if (process.env.STEP === 'two-pass') {
  // 资料库打开 PDF 不再有阶段条：两遍阅读的流程走「粗读精读」模块。
  const openDoc = async () => {
    await page.locator('.app-segment').filter({ hasText: '粗读精读' }).first().click()
    await page.waitForSelector('.close-reading-list', { timeout: 15000 })
    await page.locator('.close-reading-list button').first().click()
    await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
    await page.waitForTimeout(1200)
  }
  const dockDisabled = (label) => page.evaluate((text) => {
    const button = [...document.querySelectorAll('.pdf-dock button')].find((item) => item.textContent?.includes(text))
    return button ? button.disabled : null
  }, label)

  await openDoc()
  const initial = {
    pass: await page.getAttribute('[data-pass-bar]', 'data-pass'),
    bar: await page.locator('[data-pass-bar]').innerText(),
    finish: await page.locator('[data-testid="pdf-pass-finish"]').count(),
    rectangle: await dockDisabled('框架'),
    ink: await dockDisabled('墨迹'),
    text: await dockDisabled('文字'),
  }
  if (initial.pass !== '1') problems.push(`默认不是粗读：${initial.pass}`)
  if (!initial.bar.includes('粗读')) problems.push(`阶段条没有写「粗读」：${initial.bar}`)
  if (initial.finish !== 1) problems.push('粗读缺少「粗读完成」入口')
  if (!initial.rectangle || !initial.ink || !initial.text) {
    problems.push(`粗读没有收起细节工具：${JSON.stringify(initial)}`)
  }

  // 读完第一遍 → 写「我记得的」→ 自动进入第二遍
  await page.locator('[data-testid="pdf-pass-finish"]').click()
  await page.waitForSelector('[data-testid="pdf-recall-modal"]', { timeout: 5000 })
  await page.locator('[data-testid="pdf-recall-input"]').fill('第一章：三个机制、两个前提')
  await page.locator('[data-testid="pdf-recall-save"]').click()
  await page.waitForTimeout(800)
  const afterFinish = {
    pass: await page.getAttribute('[data-pass-bar]', 'data-pass'),
    bar: await page.locator('[data-pass-bar]').innerText(),
    note: await page.evaluate(() => window.__readingState?.().recallNote ?? ''),
    rectangle: await dockDisabled('框架'),
    modal: await page.locator('[data-testid="pdf-recall-modal"]').count(),
  }
  if (afterFinish.pass !== '2') problems.push(`保存召回后没有进入精读：${afterFinish.pass}`)
  if (!afterFinish.bar.includes('精读')) problems.push(`阶段条没有写「精读」：${afterFinish.bar}`)
  if (!afterFinish.bar.includes('看粗读笔记')) problems.push(`第二遍没有召回入口：${afterFinish.bar}`)
  if (afterFinish.note !== '第一章：三个机制、两个前提') problems.push(`召回没有写到后端：${afterFinish.note}`)
  if (afterFinish.rectangle !== false) problems.push('精读工具没有解锁')
  if (afterFinish.modal !== 0) problems.push('保存后弹窗没有关闭')

  // 回看召回
  await page.locator('[data-testid="pdf-pass-note"]').click()
  await page.waitForTimeout(300)
  const recalled = await page.locator('[data-testid="pdf-recall-input"]').inputValue()
  if (recalled !== '第一章：三个机制、两个前提') problems.push(`召回回看不一致：${recalled}`)
  await page.locator('.pdf-modal-actions button', { hasText: '稍后' }).click()
  await page.waitForTimeout(250)

  // 切回第一遍：工具重新收起
  await page.locator('[data-testid="pdf-pass-chip"]').click()
  await page.waitForTimeout(700)
  const backToFirst = {
    pass: await page.getAttribute('[data-pass-bar]', 'data-pass'),
    rectangle: await dockDisabled('框架'),
  }
  if (backToFirst.pass !== '1') problems.push(`切不回粗读：${backToFirst.pass}`)
  if (backToFirst.rectangle !== true) problems.push('回到粗读后细节工具没有收起')

  // 再切回第二遍，刷新页面后阶段与召回仍在（读的是后端状态而不是内存）
  await page.locator('[data-testid="pdf-pass-chip"]').click()
  await page.waitForTimeout(700)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.app-shell')
  await openDoc()
  const persisted = {
    pass: await page.getAttribute('[data-pass-bar]', 'data-pass'),
    bar: await page.locator('[data-pass-bar]').innerText(),
  }
  if (persisted.pass !== '2') problems.push(`刷新后阶段丢失：${persisted.pass}`)
  if (!persisted.bar.includes('看粗读笔记')) problems.push('刷新后召回入口丢失')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'two-pass', initial, afterFinish, backToFirst, persisted }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=closereading：独立菜单进入、专属画布、原有标记不混入、切回资料库仍在。
if (process.env.STEP === 'closereading') {
  await page.locator('.app-segment', { hasText: '粗读精读' }).click()
  await page.waitForSelector('.close-reading-list', { timeout: 10000 })
  const goal = await page.evaluate(() => ({
    clock: document.querySelector('[data-testid="reading-goal-clock"]')?.textContent ?? '',
    meta: document.querySelector('.close-reading-goal-meta')?.textContent ?? '',
    cta: document.querySelector('[data-testid="reading-goal-continue"]')?.textContent ?? '',
    fill: document.querySelector('[data-testid="reading-goal-fill"]')?.style.width ?? '',
  }))
  if (goal.clock !== '7:00') problems.push(`今日阅读时长不对：${goal.clock}`)
  if (!goal.meta.includes('今年 1 本')) problems.push(`年度阅读统计不对：${goal.meta}`)
  if (!goal.cta.includes('继续阅读')) problems.push(`缺少继续阅读入口：${goal.cta}`)
  if (goal.fill !== '100%') problems.push(`5 分钟目标下 420 秒应满格：${goal.fill}`)
  await page.locator('[data-testid="reading-goal-select"]').selectOption('10')
  await page.waitForTimeout(200)
  const goalSaved = await page.evaluate(() => localStorage.getItem('pdfnote.reading.goalMinutes'))
  if (goalSaved !== '10') problems.push(`阅读目标没有记住：${goalSaved}`)
  const books = await page.locator('.close-reading-list button').count()
  if (books < 1) problems.push(`粗读精读书单为空：${books}`)

  // 年度回顾：两个阅读日 3600 + 1800 秒，跨书汇总的写卡 3 / 复习 9。
  await page.locator('[data-testid="year-review-open"]').click()
  await page.waitForSelector('[data-testid="year-review"]', { timeout: 5000 })
  await page.waitForTimeout(700)
  const year = await page.evaluate(() => ({
    metrics: [...document.querySelectorAll('[data-testid="year-metrics"] > div')].map((item) => item.textContent ?? ''),
    bars: [...document.querySelectorAll('[data-testid="year-chart"] [data-month]')].map((bar) => Number(bar.getAttribute('data-seconds') ?? 0)),
    books: [...document.querySelectorAll('[data-testid="year-books"] li')].map((item) => item.textContent ?? ''),
    line: document.querySelector('.close-reading-year-line')?.textContent ?? '',
  }))
  const yearText = year.metrics.join('|')
  if (!yearText.includes('1:30:00')) problems.push(`年度总时长不对：${yearText}`)
  if (!yearText.includes('2阅读天数')) problems.push(`年度阅读天数不对：${yearText}`)
  if (!yearText.includes('2最长连续')) problems.push(`年度最长连续不对：${yearText}`)
  if (!yearText.includes('3写卡')) problems.push(`年度写卡数不对：${yearText}`)
  if (year.bars.length !== 12) problems.push(`年度柱状图应有 12 根：${year.bars.length}`)
  if (year.bars[2] !== 5400) problems.push(`三月时长不对：${year.bars[2]}`)
  if (year.books.length !== 1) problems.push(`年度书单条数不对：${year.books.length}`)
  if (!year.line.includes('复习 9 次')) problems.push(`年度复习次数不对：${year.line}`)
  // 导出分享图：竖版 PNG，写盘走 save_export_files
  await page.evaluate(() => { window.__saveDialogPath = '/tmp/pdfnote-year.png' })
  await page.locator('[data-testid="year-export"]').click()
  await page.waitForTimeout(1500)
  const yearExport = await page.evaluate(() => ({
    last: window.__exported?.at(-1) ?? null,
    note: document.querySelector('[data-testid="year-export-note"]')?.textContent ?? '',
  }))
  if (!yearExport.last || yearExport.last.files.length !== 1) problems.push(`年度图没有导出：${JSON.stringify(yearExport.last)}`)
  if (!yearExport.last?.destination.endsWith('.png')) problems.push(`年度图应存 PNG：${yearExport.last?.destination}`)
  if (!yearExport.last?.files[0]?.name.includes('年度回顾')) problems.push(`年度图文件名不对：${yearExport.last?.files[0]?.name}`)
  if (!yearExport.note.includes('已保存到')) problems.push(`年度图没有成功提示：${yearExport.note}`)
  if (process.env.SHOT) {
    const base64 = await page.evaluate(() => window.__lastExportBase64 ?? '')
    if (base64) {
      const { writeFileSync } = await import('node:fs')
      writeFileSync('/tmp/pdfnote-year-poster.png', Buffer.from(base64, 'base64'))
    }
  }

  await page.locator('[data-testid="year-review"] footer button', { hasText: '关闭' }).click()
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="year-review"]').count() !== 0) problems.push('年度回顾没有关闭')


  await page.locator('.close-reading-list button').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1800)

  const entered = await page.evaluate(() => ({
    docbar: document.querySelector('.close-reading-docbar')?.textContent ?? '',
    annotations: document.querySelectorAll('.pdf-annotation').length,
    masks: document.querySelectorAll('.pdf-recall-mask').length,
    canvases: (window.__canvasState ?? []).map((canvas) => canvas.name),
    membership: JSON.parse(JSON.stringify(window.__layoutMembership ?? {})),
  }))
  if (!entered.docbar.includes('专属画布')) problems.push(`没有标注专属画布：${entered.docbar}`)
  if (!entered.docbar.includes('精读 · ')) problems.push(`专属画布名字不对：${entered.docbar}`)
  if (entered.annotations !== 0) problems.push(`专属画布上混入了原有标注：${entered.annotations}`)
  if (entered.masks !== 0) problems.push(`专属画布上混入了原有遮挡：${entered.masks}`)

  // 阶段条在新入口里也在，默认粗读。
  const pass = await page.getAttribute('[data-pass-bar]', 'data-pass')
  if (pass !== '1') problems.push(`新入口默认不是粗读：${pass}`)

  // 精读阶段才有「按目录建骨架」；mini.pdf 没有内置书签时要老实说明，并转去粘贴目录。
  await page.locator('[data-testid="pdf-pass-chip"]').click()
  await page.waitForTimeout(700)
  await page.waitForSelector('[data-testid="toc-skeleton"]', { timeout: 5000 })
  await page.locator('[data-testid="toc-skeleton"]').click()
  await page.waitForTimeout(800)
  const toc = await page.evaluate(() => ({
    message: document.querySelector('.pdf-operation-bar')?.textContent ?? '',
    modal: document.querySelectorAll('[data-testid="toc-paste-modal"]').length,
    nodes: document.querySelectorAll('.mindmap-node').length,
    cardCount: Object.keys(window.__cardState ?? {}).length,
  }))
  if (!toc.message.includes('没有内置书签')) problems.push(`无书签时没有说明：${toc.message}`)
  if (toc.modal !== 1) problems.push('无书签时没有转到粘贴目录')
  if (toc.cardCount !== 3) problems.push(`无书签时不该造节点：${toc.cardCount}`)
  await page.locator('[data-testid="toc-paste-modal"] button', { hasText: '取消' }).click()
  await page.waitForTimeout(300)

  // 在粗读精读里点页码（脑图卡片的来源跳转）不能跳回资料库工作区、也不能换画布。
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('pdfnote:open-source', { detail: { documentId: 'doc1', page: 1 } }))
  })
  await page.waitForTimeout(900)
  const afterJump = await page.evaluate(() => ({
    closereading: document.querySelectorAll('.close-reading-study').length,
    docbar: document.querySelector('.close-reading-docbar')?.textContent ?? '',
    documentSegmentActive: document.querySelector('.app-segment.is-document')?.getAttribute('aria-selected') ?? '',
  }))
  if (afterJump.closereading !== 1) problems.push('点页码后离开了粗读精读工作区')
  if (!afterJump.docbar.includes('专属画布')) problems.push('点页码后画布说明丢了')
  if (afterJump.documentSegmentActive === 'true') problems.push('点页码后切到了文档工作区')

  // 回到资料库打开同一本书：原有标注必须还在（画布过滤没有误伤）。
  await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()
  await page.waitForSelector('.document-card', { timeout: 10000 })
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1800)
  const normal = await page.evaluate(() => document.querySelectorAll('.pdf-annotation').length)
  if (normal < 1) problems.push(`回到资料库后原有标注丢了：${normal}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'closereading', goal, year, books, entered, toc, afterJump, normal }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=toc-text：粘贴目录文本建骨架（扫描书没有内置书签的兜底路径）。
if (process.env.STEP === 'toc-text') {
  await page.locator('.app-segment').filter({ hasText: '粗读精读' }).first().click()
  await page.waitForSelector('.close-reading-list', { timeout: 10000 })
  await page.locator('.close-reading-list button').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1500)

  await page.locator('[data-testid="pdf-pass-chip"]').click()
  await page.waitForTimeout(700)
  await page.locator('[data-testid="toc-paste-open"]').click()
  await page.waitForSelector('[data-testid="toc-paste-modal"]', { timeout: 5000 })

  const tocText = [
    '目 录',
    '第一章 绪论 ........ 1',
    '1.1 研究背景 ........ 3',
    '1.2 研究问题 ........ 6',
    '第二章 方法 20',
    '这是一段说明文字',
  ].join('\n')
  await page.locator('[data-testid="toc-paste-input"]').fill(tocText)
  await page.waitForTimeout(250)
  const preview = await page.locator('[data-testid="toc-paste-preview"]').textContent()
  const skippedText = await page.locator('[data-testid="toc-paste-skipped"]').textContent()
  if (!preview.includes('识别到 4 条')) problems.push(`预览条数不对：${preview}`)
  if (!preview.includes('一级 2 / 二级 2')) problems.push(`预览层级不对：${preview}`)
  if (!preview.includes('1 行没认出页码')) problems.push(`预览没有提示没认出的行：${preview}`)
  if (!skippedText.includes('这是一段说明文字')) problems.push(`没把认不出的行列出来：${skippedText}`)

  await page.locator('[data-testid="toc-paste-build"]').click()
  await page.waitForTimeout(1600)

  const built = await page.evaluate(() => ({
    createInputs: (window.__createInputs ?? []).map((input) => ({ x: input.x, y: input.y, question: input.question })),
    cards: (window.__cardState ?? []).map((card) => ({
      id: card.id,
      question: card.question,
      parent: card.parent_id ?? null,
      page: card.source_ref?.page ?? null,
      canvas: card.canvas_id ?? null,
    })),
    nodes: document.querySelectorAll('.mindmap-node').length,
    notice: document.querySelector('.pdf-operation-bar')?.textContent ?? '',
    toc: window.__readingState?.()?.tocJson ?? '',
  }))
  const skeleton = built.cards.filter((card) => card.page !== null && card.id.startsWith('new-card-'))
  if (skeleton.length !== 4) problems.push(`骨架节点数量不对：${skeleton.length}`)
  const [ch1, s11, s12, ch2] = skeleton
  if (!ch1 || ch1.question !== '第一章 绪论' || ch1.page !== 1) problems.push(`第一章没建对：${JSON.stringify(ch1)}`)
  if (!s11 || s11.parent !== ch1?.id) problems.push(`1.1 没有挂到第一章：${JSON.stringify(s11)}`)
  if (!s12 || s12.parent !== ch1?.id) problems.push(`1.2 没有挂到第一章：${JSON.stringify(s12)}`)
  if (!ch2 || ch2.parent !== null || ch2.page !== 20) problems.push(`第二章应是根节点：${JSON.stringify(ch2)}`)
  if (built.nodes < 4) problems.push(`脑图没有渲染出骨架：${built.nodes}`)
  if (!built.notice.includes('已按目录建了 4 个骨架节点')) problems.push(`缺少建骨架提示：${built.notice}`)

  const tocMap = JSON.parse(built.toc || '{}')
  const canvasIds = Object.keys(tocMap)
  if (canvasIds.length !== 1) problems.push(`目录映射应按画布存一份：${canvasIds.length}`)
  if ((tocMap[canvasIds[0]] ?? []).length !== 4) problems.push('目录映射条数不对')
  if ((tocMap[canvasIds[0]] ?? [])[0]?.cardId !== ch1?.id) problems.push('目录映射没记住卡片 id')

  // 增量更新：目录多了一节、少了一节，只补新的，已有的卡片不动。
  const updatedText = [
    '第一章 绪论 ........ 1',
    '1.1 研究背景 ........ 3',
    '1.3 新增小节 ........ 9',
    '第二章 方法 20',
  ].join('\n')
  const pasteAndBuild = async (text) => {
    await page.locator('[data-testid="toc-paste-open"]').click()
    await page.waitForSelector('[data-testid="toc-paste-modal"]', { timeout: 5000 })
    await page.locator('[data-testid="toc-paste-input"]').fill(text)
    await page.waitForTimeout(200)
    await page.locator('[data-testid="toc-paste-build"]').click()
    await page.waitForTimeout(1200)
  }
  await pasteAndBuild(updatedText)
  const merged = await page.evaluate((countBefore) => ({
    newInputs: (window.__createInputs ?? []).slice(countBefore),
    cards: (window.__cardState ?? []).map((card) => ({ id: card.id, question: card.question, parent: card.parent_id ?? null })),
    notice: document.querySelector('.pdf-operation-bar')?.textContent ?? '',
    modal: document.querySelectorAll('[data-testid="toc-paste-modal"]').length,
    toc: window.__readingState?.()?.tocJson ?? '',
  }), built.createInputs.length)
  const added = merged.cards.filter((card) => card.question === '1.3 新增小节')
  if (added.length !== 1) problems.push(`新增小节没有建卡：${added.length}`)
  if (added[0]?.parent !== ch1?.id) problems.push(`新增小节没挂到第一章：${JSON.stringify(added[0])}`)
  if (merged.cards.length !== built.cards.length + 1) problems.push(`增量更新建多了卡：${merged.cards.length}/${built.cards.length + 1}`)
  // 首次建骨架不给坐标（交给树布局）；增量更新要给落点，否则会触发整张画布重排。
  if (built.createInputs.some((input) => input.x !== undefined || input.y !== undefined)) {
    problems.push(`首次建骨架不该手写坐标：${JSON.stringify(built.createInputs[0])}`)
  }
  const mergedInput = merged.newInputs[0]
  if (!mergedInput) problems.push('增量更新没有记录建卡入参')
  else if (typeof mergedInput.x !== 'number' || typeof mergedInput.y !== 'number') {
    problems.push(`增量更新没有给落点：${JSON.stringify(mergedInput)}`)
  }
  if (!merged.notice.includes('新增 1 节')) problems.push(`增量提示缺少新增数：${merged.notice}`)
  if (!merged.notice.includes('保留 3 节')) problems.push(`增量提示缺少保留数：${merged.notice}`)
  if (!merged.notice.includes('1 节不在新目录里')) problems.push(`没有提示被移除的节：${merged.notice}`)
  if (merged.modal !== 0) problems.push('增量更新后弹窗没有关掉')
  const mergedMap = JSON.parse(merged.toc || '{}')
  const mergedEntries = mergedMap[Object.keys(mergedMap)[0]] ?? []
  if (mergedEntries.length !== 4) problems.push(`更新后映射条数不对：${mergedEntries.length}`)
  if (mergedEntries.some((entry) => entry.title === '1.2 研究问题')) problems.push('被移除的节还留在映射里')

  // 再粘一次同样的目录：没有新增就不建卡。
  await pasteAndBuild(updatedText)
  const again = await page.evaluate(() => ({
    count: (window.__cardState ?? []).length,
    notice: document.querySelector('.pdf-operation-bar')?.textContent ?? '',
  }))
  if (again.count !== merged.cards.length) problems.push(`重复更新又建了卡：${again.count}/${merged.cards.length}`)
  if (!again.notice.includes('没有新增小节')) problems.push(`重复更新没有提示：${again.notice}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'toc-text', preview, skeleton, built, merged, again }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=section-progress：章节精读进度的空态、层级缩进、当前小节与跳页入口。
if (process.env.STEP === 'section-progress') {
  await page.locator('.app-segment').filter({ hasText: '粗读精读' }).first().click()
  await page.waitForSelector('.close-reading-list', { timeout: 10000 })
  await page.locator('.close-reading-list button').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1500)

  await page.locator('[data-testid="pdf-pass-chip"]').click()
  await page.waitForTimeout(700)
  const beforeBuild = await page.locator('[data-testid="section-progress-open"]').isDisabled()
  if (!beforeBuild) problems.push('没有骨架时「章节进度」应该是禁用态')

  await page.locator('[data-testid="toc-paste-open"]').click()
  await page.waitForSelector('[data-testid="toc-paste-modal"]', { timeout: 5000 })
  await page.locator('[data-testid="toc-paste-input"]').fill([
    '第一章 绪论 ........ 1',
    '1.1 研究背景 ........ 3',
    '1.2 研究问题 ........ 6',
    '第二章 方法 20',
  ].join('\n'))
  await page.waitForTimeout(200)
  await page.locator('[data-testid="toc-paste-build"]').click()
  await page.waitForTimeout(1500)

  await page.locator('[data-testid="section-progress-open"]').click()
  await page.waitForSelector('[data-testid="section-progress-modal"]', { timeout: 5000 })
  const progress = await page.evaluate(() => ({
    summary: document.querySelector('[data-testid="section-progress-summary"]')?.textContent ?? '',
    rows: [...document.querySelectorAll('[data-testid="section-progress-row"]')].map((row) => ({
      title: row.querySelector('.pdf-progress-title')?.textContent ?? '',
      level: row.getAttribute('data-level'),
      current: row.classList.contains('is-current'),
      stats: row.querySelector('.pdf-progress-stats')?.textContent ?? '',
    })),
    fill: document.querySelector('[data-testid="section-progress-fill"]')?.style.width ?? '',
  }))
  if (progress.rows.length !== 4) problems.push(`章节行数不对：${progress.rows.length}`)
  if (progress.rows.map((row) => row.title).join('|') !== '第一章 绪论|1.1 研究背景|1.2 研究问题|第二章 方法') {
    problems.push(`章节顺序不对：${progress.rows.map((row) => row.title).join('|')}`)
  }
  if (progress.rows.map((row) => row.level).join('|') !== '0|1|1|0') {
    problems.push(`章节层级不对：${progress.rows.map((row) => row.level).join('|')}`)
  }
  if (!progress.summary.includes('0/0')) problems.push(`空画布进度不对：${progress.summary}`)
  if (!progress.summary.includes('0/4 节已写卡')) problems.push(`已写卡节数不对：${progress.summary}`)
  if (progress.rows.some((row) => !row.stats.includes('还没写卡'))) problems.push('没有卡片时每行应写「还没写卡」')
  if (progress.fill !== '0%') problems.push(`空进度条不该有宽度：${progress.fill}`)
  const currentRows = progress.rows.filter((row) => row.current)
  if (currentRows.length !== 1 || currentRows[0].title !== '第一章 绪论') {
    problems.push(`当前小节标记不对：${JSON.stringify(currentRows)}`)
  }

  // 筛选：空画布时「没写卡」是 4 条、「已完成」是 0 条并给提示。
  await page.locator('[data-testid="section-filter-empty"]').click()
  await page.waitForTimeout(200)
  const emptyFiltered = await page.locator('[data-testid="section-progress-row"]').count()
  if (emptyFiltered !== 4) problems.push(`没写卡筛选应 4 条：${emptyFiltered}`)
  await page.locator('[data-testid="section-filter-done"]').click()
  await page.waitForTimeout(200)
  const doneFiltered = await page.locator('[data-testid="section-progress-row"]').count()
  const doneEmpty = await page.locator('[data-testid="section-progress-empty"]').textContent()
  if (doneFiltered !== 0) problems.push(`已完成筛选应为空：${doneFiltered}`)
  if (!doneEmpty.includes('复习完')) problems.push(`空筛选提示不对：${doneEmpty}`)
  await page.locator('[data-testid="section-filter-all"]').click()
  await page.waitForTimeout(200)
  const allFiltered = await page.locator('[data-testid="section-progress-row"]').count()
  if (allFiltered !== 4) problems.push(`全部筛选应 4 条：${allFiltered}`)

  // 本周复盘：mock 里第一章骨架卡 4 次（重来 2）、1.1 三次 → 7 次复习，第一章卡住。
  await page.locator('[data-testid="report-tab-weekly"]').click()
  await page.waitForTimeout(600)
  const weekly = await page.evaluate(() => ({
    metrics: [...document.querySelectorAll('[data-testid="report-metrics"] > div')].map((item) => item.textContent ?? ''),
    stuck: [...document.querySelectorAll('[data-testid="report-stuck-row"]')].map((item) => item.textContent ?? ''),
    empty: document.querySelector('[data-testid="report-empty"]')?.textContent ?? '',
    trend: [...document.querySelectorAll('[data-testid="report-trend-bar"]')].map((bar) => Number(bar.getAttribute('data-reviews') ?? 0)),
    rank: [...document.querySelectorAll('[data-testid="report-rank-slot"]')].map((slot) => slot.textContent ?? ''),
    rankGoal: document.querySelector('.pdf-rank-goal')?.textContent ?? '',
  }))
  const metricsText = weekly.metrics.join('|')
  if (!metricsText.includes('0本周写卡')) problems.push(`本周写卡不该算骨架：${metricsText}`)
  if (!metricsText.includes('7复习次数')) problems.push(`复习次数不对：${metricsText}`)
  if (!metricsText.includes('2复习卡片')) problems.push(`复习卡片数不对：${metricsText}`)
  if (!metricsText.includes('43%记得率')) problems.push(`记得率不对：${metricsText}`)
  if (weekly.stuck.length !== 1) problems.push(`卡住小节应只有第一章：${weekly.stuck.length}`)
  if (weekly.trend.length !== 2) problems.push(`趋势条应有 2 天：${weekly.trend.length}`)
  if (weekly.trend.join('|') !== '3|7') problems.push(`趋势条数值不对：${weekly.trend.join('|')}`)
  if (weekly.rank.length !== 3) problems.push(`排行应有 3 格：${weekly.rank.length}`)
  if (!weekly.rank[0]?.includes('测试教材')) problems.push(`排行第一本不对：${weekly.rank[0]}`)
  if (!weekly.rankGoal.includes('再读 11 本')) problems.push(`年度目标提示不对：${weekly.rankGoal}`)

  // 年度目标可配：设置保存后广播事件，报告里的「再读 N 本」应立即跟着变。
  await page.evaluate(() => {
    localStorage.setItem('pdfnote.reading.yearGoal', '20')
    window.dispatchEvent(new CustomEvent('pdfnote:reading-goal', { detail: 20 }))
  })
  await page.waitForTimeout(300)
  const customGoal = await page.evaluate(() => document.querySelector('.pdf-rank-goal')?.textContent ?? '')
  if (!customGoal.includes('再读 19 本') || !customGoal.includes('20 本的目标')) {
    problems.push(`自定义年度目标没有生效：${customGoal}`)
  }
  await page.evaluate(() => {
    localStorage.setItem('pdfnote.reading.yearGoal', '12')
    window.dispatchEvent(new CustomEvent('pdfnote:reading-goal', { detail: 12 }))
  })
  await page.waitForTimeout(200)
  if (!weekly.stuck[0]?.includes('第一章 绪论')) problems.push(`卡住小节不对：${weekly.stuck[0]}`)
  if (!weekly.stuck[0]?.includes('复习 7 次')) problems.push(`卡住明细不对：${weekly.stuck[0]}`)

  // 一键生成复习清单：本画布只有骨架卡，没有到期知识卡 → 空态提示。
  await page.locator('[data-testid="report-stuck-list"]').click()
  await page.waitForTimeout(300)
  const stuckEmpty = await page.locator('[data-testid="report-stuck-empty"]').count()
  if (stuckEmpty !== 1) problems.push('空清单没有给提示')

  // 跨书汇总：3 写卡 / 9 次复习 / 3 张 / 67% 记得率，按书拆两行。
  await page.locator('[data-testid="report-tab-books"]').click()
  await page.waitForTimeout(500)
  const overview = await page.evaluate(() => ({
    metrics: [...document.querySelectorAll('[data-testid="overview-metrics"] > div')].map((item) => item.textContent ?? ''),
    books: [...document.querySelectorAll('[data-testid="overview-books"] li')].map((item) => item.textContent ?? ''),
  }))
  const overviewText = overview.metrics.join('|')
  if (!overviewText.includes('3写卡')) problems.push(`跨书写卡数不对：${overviewText}`)
  if (!overviewText.includes('9复习次数')) problems.push(`跨书复习次数不对：${overviewText}`)
  if (!overviewText.includes('67%记得率')) problems.push(`跨书记得率不对：${overviewText}`)
  if (overview.books.length !== 2) problems.push(`按书拆分条数不对：${overview.books.length}`)
  if (!overview.books[0]?.includes('测试教材')) problems.push(`按书拆分第一行不对：${overview.books[0]}`)
  if (!overview.books[1]?.includes('未关联文档')) problems.push(`没有把无文档卡片单列：${overview.books[1]}`)
  await page.locator('[data-testid="report-tab-weekly"]').click()
  await page.waitForTimeout(300)

  // 点卡住的小节回到 PDF 并收起弹窗。
  await page.locator('[data-testid="report-stuck-row"]').click()
  await page.waitForTimeout(700)
  const afterJump = await page.evaluate(() => ({
    modal: document.querySelectorAll('[data-testid="section-progress-modal"]').length,
  }))
  if (afterJump.modal !== 0) problems.push('点章节后弹窗没有关闭')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'section-progress', beforeBuild, progress, emptyFiltered, doneFiltered, allFiltered, weekly, overview, afterJump }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=note-gutter：粗读精读的整页宽度下检查留白带排版。
if (process.env.STEP === 'note-gutter') {
  await page.locator('.app-segment').filter({ hasText: '粗读精读' }).first().click()
  await page.waitForSelector('.close-reading-list', { timeout: 10000 })
  await page.locator('.close-reading-list button').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const box = await page.locator('.pdf-page').first().boundingBox()
  await page.mouse.click(box.x + box.width * 0.35, box.y + 60, { button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 3000 })
  await page.locator('.context-menu-item', { hasText: '在此页添加留白' }).first().click()
  await page.waitForSelector('.pdf-note', { timeout: 3000 })
  await page.locator('.pdf-note textarea').fill('整页宽度下检查留白带')
  await page.locator('.pdf-note header').click()
  await page.waitForTimeout(400)

  await page.mouse.click(box.x + 40, box.y + 40, { button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 3000 })
  await page.locator('.context-menu-item').filter({ hasText: /留白嵌入页面/ }).first().click()
  await page.waitForTimeout(600)
  await page.locator('.pdf-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.waitForTimeout(300)

  const layout = await page.evaluate(() => {
    const page = document.querySelector('.pdf-page')
    const surface = page?.querySelector('.pdf-surface')
    const canvas = page?.querySelector('canvas')
    const aside = page?.querySelector('[data-testid="note-gutter"]')
    const rect = (el) => {
      if (!el) return null
      const box = el.getBoundingClientRect()
      return { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }
    }
    return {
      layout: page?.getAttribute('data-note-layout'),
      page: rect(page), surface: rect(surface), canvas: rect(canvas), aside: rect(aside),
      overlayNotes: page?.querySelectorAll('.pdf-note-layer .pdf-note').length ?? 0,
      stripNotes: aside?.querySelectorAll('.pdf-note').length ?? 0,
      scrollTop: Math.round(document.querySelector('.pdf-scroll')?.scrollTop ?? -1),
    }
  })
  if (layout.layout !== 'gutter') problems.push('整页视图下留白带没有生效')
  if (!layout.canvas || layout.canvas.w !== layout.surface.w) problems.push(`canvas 宽度没有跟随正文区：${JSON.stringify(layout)}`)
  if (!layout.aside || layout.aside.y < layout.surface.y + layout.surface.h - 2) {
    problems.push(`留白区没有排在正文下方：${JSON.stringify(layout)}`)
  }
  if (layout.aside && Math.abs(layout.aside.w - layout.surface.w) > 2) {
    problems.push(`留白区应与正文同宽：${layout.aside.w} / ${layout.surface.w}`)
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'note-gutter', layout }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=toc-ocr：目录页整页 OCR → 填进粘贴框 → 同一套建骨架。
if (process.env.STEP === 'toc-ocr') {
  await page.locator('.app-segment').filter({ hasText: '粗读精读' }).first().click()
  await page.waitForSelector('.close-reading-list', { timeout: 10000 })
  await page.locator('.close-reading-list button').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1500)

  await page.locator('[data-testid="pdf-pass-chip"]').click()
  await page.waitForTimeout(700)
  await page.locator('[data-testid="toc-paste-open"]').click()
  await page.waitForSelector('[data-testid="toc-paste-modal"]', { timeout: 5000 })

  const defaultPage = await page.locator('[data-testid="toc-ocr-page"]').inputValue()
  if (defaultPage !== '1') problems.push(`OCR 页码没有默认当前页：${defaultPage}`)

  // Vision 给的是乱序、标题与页码分开的框；前端要按 y/x 拼回一行。
  await page.evaluate(() => {
    window.__tocOcrLines = [
      { text: '第一章 绪论', x: 0.1, y: 0.1, width: 0.3, height: 0.02, confidence: 0.9 },
      { text: '1', x: 0.82, y: 0.104, width: 0.02, height: 0.012, confidence: 0.9 },
      { text: '3', x: 0.82, y: 0.144, width: 0.02, height: 0.012, confidence: 0.9 },
      { text: '1.1 研究背景', x: 0.1, y: 0.14, width: 0.3, height: 0.02, confidence: 0.9 },
      { text: '6', x: 0.82, y: 0.184, width: 0.02, height: 0.012, confidence: 0.9 },
      { text: '1.2 研究问题', x: 0.1, y: 0.18, width: 0.3, height: 0.02, confidence: 0.9 },
      { text: '第二章 方法', x: 0.1, y: 0.24, width: 0.3, height: 0.02, confidence: 0.9 },
      { text: '20', x: 0.8, y: 0.244, width: 0.04, height: 0.012, confidence: 0.9 },
    ]
  })
  await page.locator('[data-testid="toc-ocr-run"]').click()
  await page.waitForTimeout(900)

  const ocrText = await page.locator('[data-testid="toc-paste-input"]').inputValue()
  const ocrPreview = await page.locator('[data-testid="toc-paste-preview"]').textContent()
  if (!ocrText.includes('第一章 绪论 1')) problems.push(`OCR 文本没有拼回标题与页码：${ocrText}`)
  if (ocrText.split('\n').length !== 4) problems.push(`OCR 文本行数不对：${ocrText}`)
  if (!ocrPreview.includes('识别到 4 条')) problems.push(`OCR 后预览条数不对：${ocrPreview}`)
  if (!ocrPreview.includes('一级 2 / 二级 2')) problems.push(`OCR 后预览层级不对：${ocrPreview}`)

  await page.locator('[data-testid="toc-paste-build"]').click()
  await page.waitForTimeout(1500)
  const built = await page.evaluate(() => ({
    cards: (window.__cardState ?? []).map((card) => ({ id: card.id, question: card.question, page: card.source_ref?.page ?? null, parent: card.parent_id ?? null })),
    notice: document.querySelector('.pdf-operation-bar')?.textContent ?? '',
  }))
  // 只看这次 OCR 新建的骨架卡，别把种子卡片算进来。
  const skeleton = built.cards.filter((card) => card.id.startsWith('new-card-') && card.page !== null)
  if (skeleton.length !== 4) problems.push(`OCR 骨架数量不对：${skeleton.length}`)
  if (skeleton[0]?.question !== '第一章 绪论' || skeleton[0]?.page !== 1) {
    problems.push(`OCR 骨架第一条不对：${JSON.stringify(skeleton[0])}`)
  }
  if (skeleton[1]?.page !== 3 || skeleton[3]?.page !== 20) {
    problems.push(`OCR 骨架页码不对：${JSON.stringify(skeleton.map((card) => card.page))}`)
  }
  if (!built.notice.includes('已按目录建了 4 个骨架节点')) problems.push(`OCR 建骨架缺少提示：${built.notice}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'toc-ocr', defaultPage, ocrText, ocrPreview, skeleton }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=board-order：卡片盒同列拖拽排序（manual）+ ⌘Z。
if (process.env.STEP === 'board-order') {
  await page.locator('.app-segment', { hasText: '卡片盒' }).click()
  await page.waitForSelector('.board-columns', { timeout: 10000 })
  await page.waitForTimeout(400)

  const readColumn = (columnId) => page.evaluate((id) => [...document.querySelectorAll(`.board-column[data-column-id="${id}"] .board-card`)]
    .map((card) => card.dataset.cardId), columnId)

  const before = await readColumn('心内')
  if (before.length < 2) problems.push(`心内列卡片不足，无法测排序：${before.length}`)
  else {
    const [firstId, secondId] = before
    await page.evaluate(({ firstId, secondId }) => {
      const first = document.querySelector(`.board-card[data-card-id="${firstId}"]`)
      const second = document.querySelector(`.board-card[data-card-id="${secondId}"]`)
      if (!first || !second) return
      const data = new DataTransfer()
      second.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }))
      const rect = first.getBoundingClientRect()
      const clientY = rect.top + rect.height * 0.25
      first.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: data, clientY,
      }))
      first.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: data, clientY,
      }))
    }, { firstId, secondId })
    await page.waitForTimeout(700)

    const after = await readColumn('心内')
    if (after[0] !== secondId) problems.push(`拖到首张上方后顺序不对：${after.join(',')}`)

    const saves = await page.evaluate(() => window.__boardPositionSaves ?? [])
    const saved = saves.at(-1)?.[0]
    if (!saved) problems.push('排序没有写入后端')
    else if (saved.columnKey !== '心内' || saved.cardId !== secondId) {
      problems.push(`排序写入参数不对：${JSON.stringify(saved)}`)
    }

    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(600)
    const undone = await readColumn('心内')
    if (undone[0] !== firstId) problems.push(`撤销后顺序没有还原：${undone.join(',')}`)
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'board-order' }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=board-edit：卡片盒内编辑内容 + 排序规则记忆。
if (process.env.STEP === 'board-edit') {
  await page.locator('.app-segment').filter({ hasText: '卡片盒' }).first().click()
  await page.waitForSelector('.board-card', { timeout: 15000 })
  await page.waitForTimeout(500)

  await page.locator('.board-card').first().hover()
  await page.locator('[data-testid="board-card-edit"]').first().click()
  await page.waitForSelector('.mindmap-editor', { timeout: 5000 })
  await page.locator('.mindmap-editor textarea').first().fill('卡片盒里改过的标题')
  await page.getByRole('button', { name: '保存修改' }).click()
  await page.waitForTimeout(900)
  const edited = await page.evaluate(() => ({
    has: window.__cardState.some((card) => card.question === '卡片盒里改过的标题'),
    editorClosed: document.querySelectorAll('.mindmap-editor').length,
  }))
  if (!edited.has) problems.push('卡片盒编辑没有写回后端')
  if (edited.editorClosed !== 0) problems.push('保存后编辑器没有关闭')

  await page.locator('[data-testid="board-sort"]').selectOption('title')
  await page.waitForTimeout(400)
  const sorted = await page.evaluate(() => ({
    stored: localStorage.getItem('pdfnote.board.sort'),
    first: document.querySelector('.board-card h4')?.textContent ?? '',
  }))
  if (sorted.stored !== 'title') problems.push(`排序偏好没有记住：${sorted.stored}`)
  if (!edited.has) problems.push('排序后卡片丢失')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'board-edit', edited, sorted }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=outline-batch：多选 + 批量缩进 / 提升。
if (process.env.STEP === 'outline-batch') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /大纲/ }).first().click()
  await page.waitForSelector('.mindmap-outline-row', { timeout: 15000 })
  await page.waitForTimeout(400)

  const boxes = page.locator('[data-testid="outline-select"]')
  await boxes.nth(1).click()
  await boxes.nth(2).click({ modifiers: ['Shift'] })
  await page.waitForTimeout(300)
  const batchBar = await page.locator('[data-testid="outline-batch"]').innerText()
  if (!batchBar.includes('2')) problems.push(`批量工具条计数不对：${batchBar}`)

  await page.locator('[data-testid="outline-batch-indent"]').click()
  await page.waitForTimeout(900)
  const indented = await page.evaluate(() => window.__cardState
    .filter((card) => ['c2', 'c3'].includes(card.id))
    .map((card) => card.parent_id))
  if (indented.some((parent) => !parent)) problems.push(`批量缩进失败：${JSON.stringify(indented)}`)

  await page.locator('[data-testid="outline-batch-outdent"]').click()
  await page.waitForTimeout(900)
  const outdented = await page.evaluate(() => window.__cardState
    .filter((card) => ['c2', 'c3'].includes(card.id))
    .map((card) => card.parent_id))
  if (outdented.some((parent) => parent)) problems.push(`批量提升失败：${JSON.stringify(outdented)}`)

  await page.locator('[data-testid="outline-batch"] button', { hasText: '取消选择' }).click()
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="outline-batch"]').count() !== 0) problems.push('取消选择后工具条仍在')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'outline-batch', batchBar, indented, outdented }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=outline-canvas：大纲拖到画布 chip 的跨画布移动。
if (process.env.STEP === 'outline-canvas') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /大纲/ }).first().click()
  await page.waitForSelector('.mindmap-outline-row', { timeout: 20000 })
  await page.waitForTimeout(600)
  const picker = page.locator('[data-testid="canvas-select"]').first()
  const currentCanvas = await picker.count() ? await picker.inputValue() : ''

  // 拖起第一行：右上角应浮出其它画布
  await page.evaluate(() => {
    const row = document.querySelector('.mindmap-outline-row')
    if (!row) return
    window.__dragData = new DataTransfer()
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.__dragData }))
  })
  await page.waitForSelector('[data-testid="outline-canvas-drop"]', { timeout: 5000 })
  if (process.env.SHOT) await page.screenshot({ path: '/tmp/outline-canvas-drop.png' })
  const targets = await page.locator('[data-testid="outline-canvas-target"]').count()
  if (targets < 1) problems.push('拖起行后没有出现其它画布落点')

  // 优先选已经有成员的 B 画布：能看到「搬过去 + 原有卡片」同屏。
  const preferred = page.locator('[data-testid="outline-canvas-target"][data-canvas-id="book-canvas-b"]')
  const target = (await preferred.count()) ? preferred : page.locator('[data-testid="outline-canvas-target"]').first()
  const targetId = await target.getAttribute('data-canvas-id')
  if (!targetId || targetId === currentCanvas) problems.push(`画布落点不对：${targetId} / 当前 ${currentCanvas}`)

  await page.evaluate((id) => {
    const chip = document.querySelector(`[data-testid="outline-canvas-target"][data-canvas-id="${id}"]`)
    if (!chip || !window.__dragData) return
    chip.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__dragData }))
    chip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__dragData }))
  }, targetId)
  await page.waitForTimeout(1500)

  const moved = await page.evaluate(() => ({
    call: window.__canvasMove ?? null,
    notice: document.querySelector('.mindmap-notice')?.textContent ?? '',
  }))
  if (!moved.call) problems.push('跨画布拖动没有调用后端')
  if (moved.call && moved.call.canvasId !== targetId) problems.push(`移动目标画布不对：${moved.call?.canvasId}`)
  if (moved.call && moved.call.cardIds.length < 1) problems.push('跨画布移动的卡片为空')
  if (!moved.notice.includes('移到')) problems.push(`没有提示移动结果：${moved.notice}`)
  if (await page.locator('[data-testid="outline-canvas-drop"]').count() !== 0) problems.push('移动后落点面板没有收起')

  // 移完应切到目标画布，且能立即看到搬过去的卡片
  await page.waitForTimeout(1500)
  const afterMove = await page.evaluate((id) => ({
    selected: document.querySelector('[data-testid="canvas-select"]')?.value ?? '',
    nodes: document.querySelectorAll('.mindmap-node').length,
    expected: id,
  }), targetId)
  if (afterMove.selected !== targetId) problems.push(`移动后没有切到目标画布：${afterMove.selected}`)
  if (afterMove.nodes < 2) problems.push(`目标画布上应看到原有 + 搬过去的卡片，实际 ${afterMove.nodes}`)
  if (process.env.SHOT) await page.screenshot({ path: '/tmp/outline-canvas-after.png' })

  // ⌘Z 撤销：回到原画布并恢复卡片；⇧⌘Z 重做：再次回到目标画布
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(1500)
  const undone = await page.evaluate(() => ({
    selected: document.querySelector('[data-testid="canvas-select"]')?.value ?? '',
    nodes: document.querySelectorAll('.mindmap-node').length,
    restore: window.__placementRestore?.length ?? 0,
  }))
  if (undone.selected !== currentCanvas) problems.push(`撤销后没有回到原画布：${undone.selected}`)
  if (undone.nodes < 1) problems.push('撤销后原画布看不到卡片')
  if (undone.restore < 1) problems.push('撤销没有调用落位恢复')

  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(1500)
  const redone = await page.evaluate((id) => ({
    selected: document.querySelector('[data-testid="canvas-select"]')?.value ?? '',
    nodes: document.querySelectorAll('.mindmap-node').length,
    expected: id,
  }), targetId)
  if (redone.selected !== targetId) problems.push(`重做后没有回到目标画布：${redone.selected}`)
  if (redone.nodes < 2) problems.push(`重做后目标画布节点不足：${redone.nodes}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'outline-canvas', currentCanvas, targetId, moved, undone, redone }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=outline-batch-canvas：批量工具栏把选中行移到其它画布。
if (process.env.STEP === 'outline-batch-canvas') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /大纲/ }).first().click()
  await page.waitForSelector('.mindmap-outline-row', { timeout: 15000 })
  await page.waitForTimeout(400)
  const before = await page.locator('[data-testid="canvas-select"]').first().inputValue()

  const boxes = page.locator('[data-testid="outline-select"]')
  await boxes.nth(1).click()
  await boxes.nth(2).click({ modifiers: ['Shift'] })
  await page.waitForTimeout(300)

  const picker = page.locator('[data-testid="outline-batch-canvas"]')
  if (await picker.count() === 0) problems.push('批量工具栏没有「移到画布」下拉')
  else await picker.selectOption('book-canvas-b')
  await page.waitForTimeout(1600)

  const after = await page.evaluate(() => ({
    selected: document.querySelector('[data-testid="canvas-select"]')?.value ?? '',
    notice: document.querySelector('.mindmap-notice')?.textContent ?? '',
    move: window.__canvasMove ?? null,
  }))
  if (after.selected !== 'book-canvas-b') problems.push(`批量移动后没有切到目标画布：${after.selected}`)
  if (!after.notice.includes('移到')) problems.push(`批量移动缺少提示：${after.notice}`)
  if (!after.move || after.move.cardIds.length !== 2) problems.push(`批量移动的卡片数不对：${JSON.stringify(after.move)}`)

  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(1400)
  const undone = await page.locator('[data-testid="canvas-select"]').first().inputValue()
  if (undone !== before) problems.push(`批量移动撤销后没有回到原画布：${undone}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'outline-batch-canvas', before, after, undone }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=outline-load：超过 200 行时滚动自动追加。
if (process.env.STEP === 'outline-load') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: /大纲/ }).first().click()
  await page.waitForSelector('.mindmap-outline-row', { timeout: 20000 })
  await page.waitForTimeout(600)
  const first = await page.locator('.mindmap-outline-row').count()
  if (first !== 200) problems.push(`首屏应挂 200 行：${first}`)

  await page.evaluate(() => {
    const list = document.querySelector('.mindmap-outline-list')
    if (list) list.scrollTop = list.scrollHeight
  })
  await page.waitForTimeout(900)
  const after = await page.locator('.mindmap-outline-row').count()
  if (after <= 200) problems.push(`滚到底部没有自动加载：${after}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'outline-load', first, after }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=backlinks：入链角标、反向链接面板、取消链接后角标消失。
if (process.env.STEP === 'backlinks') {
  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(900)

  const badges = await page.locator('[data-testid="node-backlink-badge"]').count()
  if (badges !== 1) problems.push(`入链角标数量应为 1：${badges}`)
  const badgeText = await page.locator('[data-testid="node-backlink-badge"]').first().innerText()
  if (!badgeText.includes('1')) problems.push(`角标数字不对：${badgeText}`)

  await page.locator('[data-testid="node-backlink-badge"]').first().click()
  await page.waitForSelector('[data-testid="backlink-inbound-count"]', { timeout: 5000 })
  const panel = await page.evaluate(() => ({
    inbound: document.querySelector('[data-testid="backlink-inbound-count"]')?.textContent ?? '',
    outbound: document.querySelector('[data-testid="backlink-outbound-count"]')?.textContent ?? '',
    rows: [...document.querySelectorAll('[data-testid^="backlink-in-"]')].map((row) => row.textContent ?? ''),
  }))
  if (panel.inbound !== '1') problems.push(`被引用计数不对：${panel.inbound}`)
  if (panel.outbound !== '0') problems.push(`出链计数不对：${panel.outbound}`)
  if (!panel.rows.join(' ').includes('概念卡片 1')) problems.push(`来源卡片不对：${panel.rows.join(' / ')}`)

  // 打开来源卡：面板关闭并把视口对准它
  await page.locator('[data-testid="backlink-in-c1"] button', { hasText: '打开' }).click()
  await page.waitForTimeout(700)
  if (await page.locator('[data-testid="backlink-inbound-count"]').count() !== 0) problems.push('打开卡片后面板没有关闭')
  const focused = await page.evaluate(() => ({
    selected: document.querySelectorAll('.mindmap-node.is-selected').length,
  }))
  if (focused.selected !== 1) problems.push(`打开来源卡后没有选中：${focused.selected}`)

  // 再打开面板取消链接：角标应消失
  await page.locator('[data-testid="node-backlink-badge"]').first().click()
  await page.waitForSelector('[data-testid="backlink-inbound-count"]', { timeout: 5000 })
  await page.locator('[data-testid="backlink-in-c1"] button', { hasText: '取消链接' }).click()
  await page.waitForTimeout(800)
  const afterRemove = await page.evaluate(() => ({
    inbound: document.querySelector('[data-testid="backlink-inbound-count"]')?.textContent ?? '',
    links: window.__linkState.length,
  }))
  if (afterRemove.inbound !== '0') problems.push(`取消链接后入链计数应为 0：${afterRemove.inbound}`)
  if (afterRemove.links !== 0) problems.push(`取消链接后链接应清空：${afterRemove.links}`)
  await page.locator('.card-dialog footer button').click()
  await page.waitForTimeout(500)
  const badgesAfter = await page.locator('[data-testid="node-backlink-badge"]').count()
  if (badgesAfter !== 0) problems.push(`取消链接后角标仍存在：${badgesAfter}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'backlinks', badges, badgeText, panel, focused, afterRemove, badgesAfter }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=theme：浅色 / 深色切换、持久化与首帧生效。
if (process.env.STEP === 'theme') {
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  const initial = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    stored: localStorage.getItem('pdfnote.theme'),
  }))
  if (initial.theme !== 'light') problems.push(`默认应为浅色：${initial.theme}`)

  await page.locator('[data-testid="theme-toggle"]').click()
  await page.waitForTimeout(300)
  const dark = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    stored: localStorage.getItem('pdfnote.theme'),
    shell: getComputedStyle(document.querySelector('.app-shell')).backgroundColor,
    text: getComputedStyle(document.querySelector('.app-shell')).color,
  }))
  if (dark.theme !== 'dark') problems.push(`切换后不是深色：${dark.theme}`)
  if (dark.stored !== 'dark') problems.push(`深色偏好没有写入：${dark.stored}`)
  if (dark.shell !== 'rgb(14, 19, 16)') problems.push(`外壳背景没变深：${dark.shell}`)
  if (!dark.text.includes('221')) problems.push(`正文颜色没变浅：${dark.text}`)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  const persisted = await page.evaluate(() => document.documentElement.dataset.theme)
  if (persisted !== 'dark') problems.push(`刷新后没有保持深色：${persisted}`)

  await page.locator('[data-testid="theme-toggle"]').click()
  await page.waitForTimeout(300)
  const back = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    stored: localStorage.getItem('pdfnote.theme'),
  }))
  if (back.theme !== 'light') problems.push(`切回浅色失败：${back.theme}`)
  if (back.stored !== 'light') problems.push(`浅色偏好没有写入：${back.stored}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'theme', initial, dark, persisted, back }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=global-search：跨库搜索的文档跳转、无页码卡片与空结果。
if (process.env.STEP === 'global-search') {
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  await page.waitForTimeout(600)

  await page.keyboard.press('Meta+k')
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  await page.locator('[data-testid="global-search-input"]').fill('概念卡片')
  await page.waitForSelector('[data-testid="global-search-item"]', { timeout: 5000 })
  const cards = await page.evaluate(() => ({
    total: document.querySelectorAll('[data-testid="global-search-item"]').length,
    kinds: [...new Set([...document.querySelectorAll('[data-testid="global-search-item"]')].map((item) => item.getAttribute('data-kind')))],
  }))
  if (cards.total < 1) problems.push('跨库搜索没有搜到卡片')
  if (!cards.kinds.includes('card')) problems.push(`搜索结果缺少卡片分组：${cards.kinds}`)

  if (process.env.SHOT) await page.screenshot({ path: '/tmp/global-search.png' })
  // 文档结果：回车直接进文档工作区
  await page.locator('[data-testid="global-search-input"]').fill('测试教材')
  await page.waitForTimeout(500)
  await page.waitForSelector('[data-testid="global-search-item"][data-kind="document"]', { timeout: 5000 })
  await page.keyboard.press('Enter')
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  const opened = await page.evaluate(() => ({
    palette: document.querySelectorAll('[data-testid="global-search"]').length,
    segment: document.querySelector('.app-segment.is-document')?.textContent ?? '',
  }))
  if (opened.palette !== 0) problems.push('打开文档后面板没有关闭')
  if (!opened.segment.includes('测试教材')) problems.push(`没有打开目标文档：${opened.segment}`)

  // 空结果
  await page.keyboard.press('Meta+k')
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  await page.locator('[data-testid="global-search-input"]').fill('完全不存在的关键词')
  await page.waitForTimeout(500)
  const empty = await page.locator('[data-testid="global-search-results"]').innerText()
  if (!empty.includes('没有找到')) problems.push(`空结果提示不对：${empty.slice(0, 40)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)

  // 无页码卡片：切到脑图并选中
  await page.keyboard.press('Meta+k')
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  await page.locator('[data-testid="global-search-input"]').fill('概念卡片 2')
  await page.waitForTimeout(500)
  const cardItem = page.locator('[data-testid="global-search-item"][data-kind="card"]').first()
  await cardItem.click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 60000 })
  await page.waitForTimeout(800)
  const selected = await page.locator('.mindmap-node.is-selected').count()
  if (selected !== 1) problems.push(`无页码卡片没有在脑图中选中：${selected}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'global-search', cards, opened, empty: empty.slice(0, 30), selected }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=index-job-bg：关闭索引弹窗后任务继续，完成后有提示、重开能看到结果。
if (process.env.STEP === 'index-job-bg') {
  await page.waitForSelector('[data-testid="search-index-open"]', { timeout: 15000 })
  await page.locator('[data-testid="search-index-open"]').click()
  await page.waitForSelector('[data-testid="search-index-dialog"]', { timeout: 5000 })
  await page.evaluate(() => { window.__tocOcrLines = [{ text: '后台索引文字' }] })
  await page.locator('[data-testid="search-index-start"]').click()
  await page.waitForTimeout(400)
  await page.locator('[data-testid="search-index-close"]').click()
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="search-index-dialog"]').count() !== 0) problems.push('关闭后弹窗仍在')

  // 任务应继续跑：按钮出现「进行中」，随后自行结束
  const sawRunning = await page.locator('[data-testid="search-index-open"]').innerText()
  if (!sawRunning.includes('进行中') && !sawRunning.includes('搜索索引')) problems.push(`按钮文案异常：${sawRunning}`)
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-testid="search-index-open"]')
    return button && !button.textContent.includes('进行中')
  }, null, { timeout: 60000 })
  await page.waitForTimeout(500)
  const notice = await page.evaluate(() => document.body.textContent?.includes('搜索索引完成') ?? false)
  if (!notice) problems.push('后台索引完成后没有提示')

  await page.locator('[data-testid="search-index-open"]').click()
  await page.waitForSelector('[data-testid="search-index-dialog"]', { timeout: 5000 })
  const summary = await page.locator('[data-testid="search-index-summary"]').innerText()
  if (!summary.includes('索引完成')) problems.push(`重开弹窗看不到结果：${summary}`)
  await page.locator('[data-testid="search-index-close"]').click()

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'index-job-bg', sawRunning, summary }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=canvas-menu：右键「移到画布」。
if (process.env.STEP === 'canvas-menu') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)
  const before = await page.locator('[data-testid="canvas-select"]').first().inputValue()

  await page.locator('.mindmap-node').first().click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 5000 })
  const canvasItem = page.locator('.context-menu-item', { hasText: '本书脑图 B' }).first()
  if (await canvasItem.count() === 0) problems.push('右键菜单里没有「移到画布」选项')
  else await canvasItem.click()
  await page.waitForTimeout(1600)

  const after = await page.evaluate(() => ({
    selected: document.querySelector('[data-testid="canvas-select"]')?.value ?? '',
    notice: document.querySelector('.mindmap-notice')?.textContent ?? '',
  }))
  if (after.selected !== 'book-canvas-b') problems.push(`右键移动后没有切到目标画布：${after.selected}`)
  if (!after.notice.includes('移到')) problems.push(`右键移动缺少提示：${after.notice}`)

  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(1400)
  const undone = await page.locator('[data-testid="canvas-select"]').first().inputValue()
  if (undone !== before) problems.push(`右键移动撤销后没有回到原画布：${undone}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'canvas-menu', before, after, undone }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=search-history：最近搜索的保存、回填、去重与清空。
if (process.env.STEP === 'search-history') {
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  await page.waitForTimeout(500)

  const openPalette = async () => {
    await page.keyboard.press('Meta+k')
    await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  }

  await openPalette()
  await page.locator('[data-testid="global-search-input"]').fill('能量工厂')
  await page.waitForSelector('[data-testid="global-search-item"][data-kind="page"]', { timeout: 5000 })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(600)

  await openPalette()
  await page.waitForSelector('[data-testid="search-history"]', { timeout: 5000 })
  const first = await page.locator('[data-testid="search-history-item"]').first().innerText()
  if (first !== '能量工厂') problems.push(`历史首条不对：${first}`)

  // 点历史回填并重新出结果
  await page.locator('[data-testid="search-history-item"]').first().click()
  await page.waitForTimeout(500)
  const filled = await page.locator('[data-testid="global-search-input"]').inputValue()
  if (filled !== '能量工厂') problems.push(`历史回填失败：${filled}`)
  await page.waitForSelector('[data-testid="global-search-item"]', { timeout: 5000 })

  // 同词重复搜索只保留一条
  await page.locator('[data-testid="global-search-input"]').fill('能量工厂')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(600)
  await openPalette()
  const count = await page.locator('[data-testid="search-history-item"]', { hasText: '能量工厂' }).count()
  if (count !== 1) problems.push(`同一关键词应只有一条历史，实际 ${count}`)

  await page.locator('[data-testid="search-history-clear"]').click()
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="search-history"]').count() !== 0) problems.push('清空后历史仍在')
  const stored = await page.evaluate(() => window.localStorage.getItem('pdfnote.search.history'))
  if (stored && stored !== '[]') problems.push(`localStorage 未清空：${stored}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'search-history', first, filled, count }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=notebook-index：手写本 OCR 建索引，并从搜索跳回那一页。
if (process.env.STEP === 'notebook-index') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('手写索引本')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-editor', { timeout: 10000 })
  await page.waitForTimeout(500)

  const box = await page.locator('.notebook-page').first().boundingBox()
  if (box) {
    const startX = box.x + box.width * 0.3
    const startY = box.y + box.height * 0.25
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    for (let step = 1; step <= 10; step += 1) {
      await page.mouse.move(startX + step * 14, startY + step * 4, { steps: 1 })
    }
    await page.mouse.up()
    await page.waitForTimeout(400)
  }
  if ((await page.evaluate(() => window.__notebookInkState.length)) < 1) problems.push('没有画上第一笔')

  await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()
  await page.waitForSelector('[data-testid="search-index-open"]', { timeout: 10000 })
  await page.locator('[data-testid="search-index-open"]').click()
  await page.waitForSelector('[data-testid="search-index-dialog"]', { timeout: 5000 })
  await page.evaluate(() => {
    window.__tocOcrLines = [{ text: '扫描页上的文字' }]
  })
  await page.locator('[data-testid="search-index-start"]').click()
  await page.waitForSelector('[data-testid="search-index-summary"]', { timeout: 120000 })
  const summary = await page.locator('[data-testid="search-index-summary"]').innerText()
  if (!summary.includes('手写本 1 本')) problems.push(`手写本索引汇总不对：${summary}`)
  if (!summary.includes('识别 1 页')) problems.push(`手写本识别页数不对：${summary}`)

  const calls = await page.evaluate(() => window.__notebookIndexCalls ?? [])
  const indexedPage = calls.flatMap((call) => call.pages)[0]
  if (!indexedPage) problems.push('手写本页没有落库')
  else {
    if (!indexedPage.text.includes('扫描页上的文字')) problems.push(`手写本 OCR 文本不对：${indexedPage.text}`)
    if (!indexedPage.signature) problems.push('手写本页缺少笔迹指纹')
  }
  await page.locator('[data-testid="search-index-close"]').click()
  await page.waitForTimeout(300)

  // 从搜索跳回手写本那一页
  await page.keyboard.press('Meta+k')
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  await page.locator('[data-testid="global-search-input"]').fill('扫描页')
  await page.waitForSelector('[data-testid="global-search-item"][data-kind="page"]', { timeout: 5000 })
  const hitText = await page.locator('[data-testid="global-search-item"][data-kind="page"]').first().innerText()
  if (!hitText.includes('手写索引本')) problems.push(`手写本结果标题不对：${hitText}`)
  await page.locator('[data-testid="global-search-item"][data-kind="page"]').first().click()
  await page.waitForSelector('.notebook-editor', { timeout: 10000 })
  await page.waitForTimeout(700)
  const editorTitle = await page.locator('.notebook-editor').first().innerText()
  if (!editorTitle.includes('手写索引本')) problems.push('没有打开目标手写本')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook-index', summary, indexedPage, hitText }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=library-index：全库建索引，扫描页走 OCR。
if (process.env.STEP === 'library-index') {
  await page.waitForSelector('[data-testid="search-index-open"]', { timeout: 15000 })
  await page.locator('[data-testid="search-index-open"]').click()
  await page.waitForSelector('[data-testid="search-index-dialog"]', { timeout: 5000 })
  await page.waitForTimeout(400)
  const ocrChecked = await page.locator('[data-testid="search-index-ocr"]').isChecked()
  if (!ocrChecked) problems.push('OCR 选项默认应勾选')

  // 索引规模：正文字节数可显示；「清理孤儿索引」在没有孤儿时明确提示。
  const bytesText = await page.locator('[data-testid="search-index-bytes"]').innerText()
  if (bytesText === '—') problems.push('索引文本大小没有显示')
  await page.locator('[data-testid="search-index-cleanup"]').click()
  await page.waitForSelector('[data-testid="search-index-cleanup-result"]', { timeout: 5000 })
  const cleanupText = await page.locator('[data-testid="search-index-cleanup-result"]').innerText()
  if (!cleanupText.includes('没有孤儿索引')) problems.push(`无孤儿时提示不对：${cleanupText}`)
  const cleanupCalls = await page.evaluate(() => window.__cleanupCalls ?? 0)
  if (cleanupCalls !== 1) problems.push(`清理命令没有调用：${cleanupCalls}`)

  await page.evaluate(() => {
    window.__tocOcrLines = [{ text: '扫描页上的文字' }, { text: '第二行' }]
  })
  await page.locator('[data-testid="search-index-start"]').click()
  await page.waitForSelector('[data-testid="search-index-summary"]', { timeout: 120000 })
  const summary = await page.locator('[data-testid="search-index-summary"]').innerText()
  if (process.env.SHOT) await page.screenshot({ path: '/tmp/library-index.png' })
  if (!summary.includes('OCR 1 页')) problems.push(`OCR 页数不对：${summary}`)
  const bytesAfter = await page.locator('[data-testid="search-index-bytes"]').innerText()
  if (!bytesAfter || bytesAfter === '—') problems.push(`索引完成后大小没有更新：${bytesAfter}`)

  const calls = await page.evaluate(() => window.__pageIndexCalls ?? [])
  const ocrPage = calls.flatMap((call) => call.pages).find((page) => page.source === 'ocr')
  if (!ocrPage) problems.push('没有写入 source=ocr 的页索引')
  else if (!ocrPage.head.includes('扫描页上的文字')) problems.push(`OCR 文本不正确：${ocrPage.head}`)

  await page.locator('[data-testid="search-index-close"]').click()
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="search-index-dialog"]').count() !== 0) problems.push('关闭后弹窗仍在')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'library-index', summary, calls }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=global-search-ext：页内全文跳页与标签跳卡片盒。
if (process.env.STEP === 'global-search-ext') {
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  await page.waitForTimeout(600)

  await page.keyboard.press('Meta+k')
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  await page.locator('[data-testid="global-search-input"]').fill('能量工厂')
  await page.waitForSelector('[data-testid="global-search-item"][data-kind="page"]', { timeout: 5000 })
  const pageText = await page.locator('[data-testid="global-search-item"][data-kind="page"]').first().innerText()
  if (!pageText.includes('第 1 页')) problems.push(`页内结果标题不对：${pageText}`)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  const opened = await page.evaluate(() => ({
    palette: document.querySelectorAll('[data-testid="global-search"]').length,
    pill: document.querySelector('.pdf-page-pill')?.textContent ?? '',
  }))
  if (opened.palette !== 0) problems.push('页内结果打开后搜索面板没有关闭')
  if (!opened.pill.includes('第 1 /')) problems.push(`没有跳到命中页：${opened.pill}`)
  await page.waitForTimeout(1200)
  const indexed = await page.evaluate(() => window.__pageIndex ?? null)
  if (!indexed) problems.push('打开文档后没有建立页内索引')
  else if (!indexed.pages.some((page) => page.length > 0)) problems.push('索引页文本为空')

  await page.keyboard.press('Meta+k')
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  await page.locator('[data-testid="global-search-input"]').fill('心内')
  await page.waitForSelector('[data-testid="global-search-item"][data-kind="tag"]', { timeout: 5000 })
  const tagText = await page.locator('[data-testid="global-search-item"][data-kind="tag"]').first().innerText()
  if (!tagText.includes('张卡片')) problems.push(`标签结果缺少数量：${tagText}`)
  await page.locator('[data-testid="global-search-item"][data-kind="tag"]').first().click()
  await page.waitForSelector('.board-search input', { timeout: 10000 })
  await page.waitForTimeout(600)
  const boardQuery = await page.locator('[data-testid="board-search"]').inputValue()
  if (boardQuery !== '心内') problems.push(`标签没有带到卡片盒筛选：${boardQuery}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'global-search-ext', pageText, opened, tagText, boardQuery, indexed }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=mindmap-arrange-collapsed：折叠后的章节卡整理仍按可见节点对齐。
if (process.env.STEP === 'mindmap-arrange-collapsed') {
  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    const cards = window.__cardState
    const first = cards.find((card) => card.id === 'c1')
    const second = cards.find((card) => card.id === 'c2')
    const third = cards.find((card) => card.id === 'c3')
    if (first) first.title = '章节一'
    if (second) { second.parent_id = 'c1'; second.sort_order = 0 }
    if (third) { third.parent_id = 'c1'; third.sort_order = 1 }
    if (first) first.collapsed = true
    window.dispatchEvent(new CustomEvent('pdfnote:mindmap-changed'))
  })
  await page.waitForTimeout(900)
  const visible = await page.locator('.mindmap-node').count()
  if (visible !== 1) problems.push(`折叠后应只剩 1 个可见节点，实际 ${visible}`)
  await page.locator('button', { hasText: '整理' }).last().click()
  await page.waitForTimeout(1000)
  const rows = await page.evaluate(() => Object.fromEntries(
    (window.__layoutState ?? []).map((row) => [row.card_id, { x: row.x, y: row.y }]),
  ))
  if (!rows.c1) problems.push('章节卡没有写回坐标')
  else if (Math.abs(rows.c1.y - 80) > 1) problems.push(`折叠章节卡没有落在首行：${rows.c1.y}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'mindmap-arrange-collapsed', visible, rows }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=mindmap-hint：脑图主动回忆里的 AI 提示。
if (process.env.STEP === 'mindmap-hint') {
  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(900)

  await page.getByRole('button', { name: '主动回忆' }).first().click()
  await page.waitForTimeout(600)
  const hidden = await page.locator('.mindmap-node-content').count()
  if (hidden !== 0) problems.push(`回忆态不应显示答案：${hidden}`)

  await page.locator('[data-testid="mindmap-hint-button"]').first().click()
  await page.waitForSelector('[data-testid="mindmap-recall-hint"]', { timeout: 5000 })
  const hintText = await page.locator('[data-testid="mindmap-recall-hint"]').first().innerText()
  if (!hintText.includes('不确定性')) problems.push(`脑图提示内容不对：${hintText}`)
  if (process.env.SHOT) await page.screenshot({ path: '/tmp/mindmap-hint.png' })
  if (await page.locator('.mindmap-node-content').count() !== 0) problems.push('给提示后答案被提前显示')

  await page.locator('.mindmap-reveal-answer').first().click()
  await page.waitForTimeout(400)
  if (await page.locator('.mindmap-node-content').count() === 0) problems.push('揭示后没有显示答案')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'mindmap-hint', hidden, hintText }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=dark-audit：深色模式补充审计（回收站 / 备份 / 键位表 / 标签弹窗 / 挖空面板）。
if (process.env.STEP === 'dark-audit') {
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'dark') {
    await page.locator('[data-testid="theme-toggle"]').click()
    await page.waitForTimeout(400)
  }

  await page.locator('[data-testid="library-trash"]').click()
  await page.waitForSelector('[data-testid="library-trash-modal"]', { timeout: 5000 })
  await page.screenshot({ path: '/tmp/dark-trash.png' })
  // 回收站弹窗没有关闭按钮，点背景关闭。
  await page.mouse.click(6, 6)
  await page.waitForTimeout(400)

  await page.locator('.app-segment-action[aria-label="备份与恢复"]').click()
  await page.waitForTimeout(900)
  await page.screenshot({ path: '/tmp/dark-backup.png' })

  await page.keyboard.press('Shift+/')
  await page.waitForSelector('[data-testid="shortcuts-modal"]', { timeout: 5000 })
  await page.screenshot({ path: '/tmp/dark-shortcuts.png' })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 60000 })
  await page.waitForTimeout(700)
  await page.locator('.mindmap-node').first().click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 5000 })
  await page.locator('.context-menu-item', { hasText: '标签' }).first().click()
  await page.waitForTimeout(500)
  await page.screenshot({ path: '/tmp/dark-tag-dialog.png' })
  await page.mouse.click(6, 6)
  await page.waitForTimeout(400)

  await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)
  await page.locator('button[title="文档遮挡回忆"]').first().click()
  await page.waitForTimeout(700)
  await page.locator('[data-mask-index="0"]').first().click()
  await page.waitForTimeout(600)
  await page.screenshot({ path: '/tmp/dark-cloze.png' })

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'dark-audit' }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=dark-shots：深色模式逐视图截图（人工目检用）。
if (process.env.STEP === 'dark-shots') {
  await page.waitForSelector('.app-shell', { timeout: 15000 })
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'dark') {
    await page.locator('[data-testid="theme-toggle"]').click()
    await page.waitForTimeout(400)
  }
  const auditBright = async (label) => {
    const items = await page.evaluate(() => {
      const excluded = '.pdf-page, .notebook-page, .pdf-thumb, .document-cover, canvas, img'
      const rows = []
      for (const el of document.querySelectorAll('*')) {
        if (!(el instanceof HTMLElement) || el.closest(excluded)) continue
        const rect = el.getBoundingClientRect()
        if (rect.width < 36 || rect.height < 18 || rect.bottom < 0 || rect.top > innerHeight) continue
        const css = getComputedStyle(el)
        if (css.visibility === 'hidden' || css.display === 'none' || Number(css.opacity) < 0.5) continue
        const match = css.backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/)
        if (!match) continue
        const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])]
        const alpha = match[4] === undefined ? 1 : Number(match[4])
        if (alpha < 0.5) continue
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
        if (luminance < 200) continue
        rows.push({
          tag: el.tagName.toLowerCase(),
          cls: (el.className || '').toString().slice(0, 70),
          bg: css.backgroundColor,
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        })
      }
      return rows.slice(0, 20)
    })
    if (items.length) console.log('DARK_BRIGHT', label, JSON.stringify(items))
  }
  await page.waitForSelector('.document-card', { timeout: 10000 })
  await page.screenshot({ path: '/tmp/dark-library.png' })
  await auditBright('library')

  await page.locator('.app-segment').filter({ hasText: '卡片盒' }).first().click()
  await page.waitForSelector('.board-card', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: '/tmp/dark-board.png' })
  await auditBright('board')
  await page.locator('.app-segment').filter({ hasText: '复习' }).first().click()
  await page.waitForTimeout(700)
  await page.screenshot({ path: '/tmp/dark-review.png' })
  await auditBright('review')

  await page.locator('.app-segment').filter({ hasText: '笔记本' }).first().click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: '/tmp/dark-notebook.png' })
  await auditBright('notebook')

  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(900)
  await page.screenshot({ path: '/tmp/dark-mindmap.png' })
  await auditBright('mindmap')
  console.log(JSON.stringify(await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const css = getComputedStyle(el)
      return { bg: css.backgroundColor, color: css.color, cls: el.className?.toString().slice(0, 60) }
    }
    return {
      theme: document.documentElement.dataset.theme,
      workspace: pick('.mindmap-workspace'),
      canvas: pick('.mindmap-workspace .react-flow'),
      node: pick('.mindmap-node'),
      header: pick('.mindmap-node-header'),
    }
  })))

  await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)
  await page.screenshot({ path: '/tmp/dark-pdf.png' })
  await auditBright('pdf')

  await page.locator('.app-segment-action[aria-label="设置"]').click()
  await page.waitForSelector('.settings-dialog', { timeout: 5000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: '/tmp/dark-settings.png' })
  await auditBright('settings')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'dark-shots' }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=thumbnails：缩略图侧栏、虚拟列表、当前页高亮、点缩略图跳页。
// THUMB_PAGES=24 用现场生成的多页 PDF 验证「只挂窗口内的行」；默认 1 页跑基础路径。
if (process.env.STEP === 'thumbnails') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)

  await page.locator('[data-testid="pdf-thumbs-open"]').click()
  await page.waitForSelector('[data-testid="pdf-thumbs"]', { timeout: 5000 })
  await page.waitForTimeout(1200)
  const readThumbs = () => page.evaluate(() => {
    const pill = document.querySelector('.pdf-page-pill span')?.textContent ?? ''
    const total = Number(pill.match(/\/\s*(\d+)/u)?.[1] ?? 0)
    const spacer = document.querySelector('[data-testid="pdf-thumbs-spacer"]')
    return {
      total,
      mounted: document.querySelectorAll('[data-testid="pdf-thumb"]').length,
      spacerHeight: spacer ? Math.round(spacer.getBoundingClientRect().height) : 0,
      images: document.querySelectorAll('.pdf-thumb img').length,
      active: document.querySelector('.pdf-thumb.is-active')?.getAttribute('data-thumb-page') ?? '',
      pages: [...document.querySelectorAll('[data-thumb-page]')]
        .map((node) => Number(node.getAttribute('data-thumb-page'))),
    }
  })
  const opened = await readThumbs()
  if (opened.mounted > opened.total) problems.push(`挂载的缩略图比页数还多：${opened.mounted}/${opened.total}`)
  if (opened.images < 1) problems.push(`缩略图没有渲染出来：${opened.images}`)
  if (opened.active !== '1') problems.push(`初始当前页高亮不对：${opened.active}`)
  if (opened.total >= 10) {
    if (opened.mounted >= opened.total) problems.push(`缩略图没有虚拟化：挂载 ${opened.mounted}/${opened.total}`)
    if (opened.mounted > 24) problems.push(`窗口内挂载了太多行：${opened.mounted}`)
    if (Math.abs(opened.spacerHeight - opened.total * 190) > 2) {
      problems.push(`占位高度应与页数一致：${opened.spacerHeight} vs ${opened.total * 190}`)
    }
  }

  // 先测点击跳页：列表还在顶部、目标行就在视口里，避免和后面的平滑滚动抢位置。
  // mini.pdf 只有一页时退化为「点当前页仍停在第一页」。
  const target = opened.total >= 2 ? 2 : 1
  await page.locator(`[data-thumb-page="${target}"]`).click()
  await page.waitForFunction((page) => {
    const pill = document.querySelector('.pdf-page-pill span')?.textContent ?? ''
    return pill.includes(`第 ${page} /`)
  }, target, { timeout: 15000 })
  await page.waitForTimeout(400)
  const jumped = await page.evaluate(() => ({
    active: document.querySelector('.pdf-thumb.is-active')?.getAttribute('data-thumb-page') ?? '',
    pill: document.querySelector('.pdf-page-pill span')?.textContent ?? '',
  }))
  if (jumped.active !== String(target)) problems.push(`点击缩略图后高亮不对：${jumped.active}`)
  if (!jumped.pill.includes(`第 ${target}`)) problems.push(`点击缩略图没有跳页：${jumped.pill}`)

  let scrolled = null
  let autoScrolled = null
  if (opened.total >= 10) {
    // 滚到底：最后一行才被挂载出来，说明窗口跟着滚动走。
    await page.locator('.pdf-thumbs-rail').evaluate((rail) => { rail.scrollTop = rail.scrollHeight })
    await page.waitForTimeout(700)
    scrolled = await readThumbs()
    if (!scrolled.pages.includes(opened.total)) {
      problems.push(`滚到底后最后一行没有挂载：${JSON.stringify(scrolled.pages)}`)
    }

    // 回顶部后用页码跳转：当前页在窗口外，侧栏应自动滚过去并挂载它。
    // 嵌入工作台没有顶栏，跳页在工具坞「更多」菜单里。
    await page.locator('.pdf-thumbs-rail').evaluate((rail) => { rail.scrollTop = 0 })
    await page.waitForTimeout(500)
    await page.locator('.pdf-dock button', { hasText: '更多' }).click()
    await page.waitForSelector('.pdf-dock-menu', { timeout: 5000 })
    await page.locator('.pdf-dock-menu input[aria-label="跳转页码"]').fill(String(opened.total))
    await page.locator('.pdf-dock-menu button', { hasText: '前往' }).click()
    // 跳页是平滑滚动，长距离要等它停稳再断言，否则读到的是动画中间页。
    await page.waitForFunction((page) => {
      const pill = document.querySelector('.pdf-page-pill span')?.textContent ?? ''
      return pill.includes(`第 ${page} /`)
    }, opened.total, { timeout: 15000 })
    await page.waitForTimeout(600)
    await page.locator('.pdf-dock button', { hasText: '更多' }).click()
    autoScrolled = await readThumbs()
    if (autoScrolled.active !== String(opened.total)) {
      problems.push(`跳页后当前页高亮不对：${autoScrolled.active}`)
    }
    if (!autoScrolled.pages.includes(opened.total)) {
      problems.push(`跳页后侧栏没有滚到当前页：${JSON.stringify(autoScrolled.pages)}`)
    }
  }

  if (process.env.SHOT) await page.screenshot({ path: '/tmp/pdf-thumbs.png' })
  await page.locator('[data-testid="pdf-thumbs-close"]').click()
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="pdf-thumbs"]').count() !== 0) problems.push('缩略图侧栏没有关闭')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'thumbnails', opened, scrolled, autoScrolled, jumped }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=underline：下划线工具建卡、按行几何、按行渲染；高亮路径不受影响。
if (process.env.STEP === 'underline') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)

  // 预置的两行下划线：只画两条线，矩形只做命中区。
  const seeded = await page.evaluate(() => ({
    marks: document.querySelectorAll('.pdf-annotation.is-underline').length,
    lines: document.querySelectorAll('.pdf-annotation.is-underline .pdf-underline-mark line').length,
    rects: document.querySelectorAll('.pdf-annotation.is-underline rect').length,
  }))
  if (seeded.marks !== 1) problems.push(`预置下划线没有渲染：${seeded.marks}`)
  if (seeded.lines !== 2) problems.push(`下划线应按行画 2 条线：${seeded.lines}`)
  if (seeded.rects !== 2) problems.push(`下划线每行应有独立命中区：${seeded.rects}`)

  // 先进入文字模式拿到真实行盒，再把拖拽范围对准正文两行——否则可能划过空白区，
  // 拿不到摘录、也没法验证「按行落笔」。
  await page.getByRole('button', { name: '文字', exact: true }).click()
  await page.waitForSelector('.pdf-text-line', { timeout: 60000 })
  await page.waitForTimeout(600)
  const area = await page.evaluate(() => {
    const surface = document.querySelector('.pdf-surface')?.getBoundingClientRect()
    const lines = [...document.querySelectorAll('.pdf-text-line')]
      .filter((line) => (line.textContent ?? '').trim().length > 1)
    if (!surface || lines.length === 0) return null
    const boxes = lines.slice(0, 2).map((line) => line.getBoundingClientRect())
    const left = Math.min(...boxes.map((box) => box.left))
    const top = Math.min(...boxes.map((box) => box.top))
    const right = Math.min(surface.right, Math.max(...boxes.map((box) => box.right)))
    const bottom = Math.min(surface.bottom, Math.max(...boxes.map((box) => box.bottom)))
    return {
      x: (left - surface.left) / surface.width,
      y: (top - surface.top) / surface.height,
      width: (right - left) / surface.width,
      height: (bottom - top) / surface.height,
      lineCount: boxes.length,
    }
  })

  const tool = page.locator('[data-testid="pdf-dock-underline"]')
  if (await tool.isDisabled()) problems.push('下划线工具不可用（不应受粗读限制）')
  await tool.click()
  await page.waitForTimeout(300)
  const pressed = await tool.getAttribute('aria-pressed')
  if (pressed !== 'true') problems.push(`下划线工具没有选中：${pressed}`)

  const surface = page.locator('.pdf-surface').first()
  const box = await surface.boundingBox()
  let created = null
  if (!box || !area) {
    problems.push(`找不到 PDF 页面或正文行，无法测试下划线拖拽（area=${JSON.stringify(area)}）`)
  } else {
    const drag = async (fromX, fromY, toX, toY) => {
      await page.mouse.move(box.x + box.width * fromX, box.y + box.height * fromY)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * toX, box.y + box.height * toY, { steps: 6 })
      await page.mouse.up()
    }
    // 四周各收 1px 内缩，确保起点落在行内、不擦到行盒边缘。
    await drag(area.x + 0.002, area.y + 0.002, area.x + area.width - 0.002, area.y + area.height - 0.002)
    await page.waitForFunction(() => (window.__createInputs?.length ?? 0) > 0, null, { timeout: 15000 })
    created = await page.evaluate(() => {
      const input = window.__createInputs.at(-1)
      return {
        kind: input?.annotation?.kind ?? '',
        rects: input?.annotation?.geometry?.rects?.length ?? 0,
        excerpt: input?.excerpt ?? '',
      }
    })
    if (created.kind !== 'underline') problems.push(`下划线工具建卡类型不对：${created.kind}`)
    if (created.rects < 1) problems.push(`下划线标注没有几何：${created.rects}`)
    if (area.lineCount >= 2 && created.rects < 2) {
      problems.push(`下划线应按行拆成多块几何：覆盖 ${area.lineCount} 行，实际 ${created.rects} 块`)
    }
    if (!created.excerpt) problems.push('下划线建卡没有摘录文字（文字层应命中）')
    if (await page.locator('.pdf-draft').count() !== 0) problems.push('拖拽结束后草稿没有清掉')

    // 建卡后重新拉标注：预置 1 条 + 新建 1 条，各 2 行 → 2 个 group、4 条线。
    await page.waitForTimeout(700)
    const afterCreate = await page.evaluate(() => ({
      marks: document.querySelectorAll('.pdf-annotation.is-underline').length,
      lines: document.querySelectorAll('.pdf-annotation.is-underline .pdf-underline-mark line').length,
    }))
    if (afterCreate.marks !== 2) problems.push(`新建下划线没有回到画布：${afterCreate.marks} 条`)
    if (afterCreate.lines !== 4) problems.push(`新建下划线没有按行渲染：${afterCreate.lines} 条线`)

    // 换回高亮：同一套拖拽仍应建高亮卡，不能被新分支带偏。
    // 嵌入工作台没有顶栏工具条，只有底部工具坞（高亮按钮的文案是「颜色」）。
    await page.locator('.pdf-dock button', { hasText: '颜色' }).first().click()
    await page.waitForTimeout(200)
    await drag(area.x + 0.002, area.y + 0.002, area.x + area.width - 0.002, area.y + area.height - 0.002)
    await page.waitForFunction(() => (window.__createInputs?.length ?? 0) > 1, null, { timeout: 15000 })
    const highlighted = await page.evaluate(() => window.__createInputs.at(-1)?.annotation?.kind ?? '')
    if (highlighted !== 'highlight') problems.push(`高亮工具建卡类型不对：${highlighted}`)
  }

  if (process.env.SHOT) await page.screenshot({ path: '/tmp/pdf-underline.png' })
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'underline', seeded, created }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=table-recognize：表格识别的入口在标注右键菜单；结果先预览，取消不写、确认才写。
if (process.env.STEP === 'table-recognize') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1000)
  const readCard = () => page.evaluate(() => {
    const card = window.__cardState.find((item) => item.id === 'c1')
    return { excerpt: card?.excerpt ?? '', note: card?.user_note ?? '' }
  })
  const before = await readCard()

  const recognize = async () => {
    await page.locator('[data-annotation-id="ann-1"]').click({ button: 'right' })
    await page.waitForSelector('.context-menu', { timeout: 5000 })
    const item = page.locator('.context-menu-item', { hasText: '识别表格' })
    if (await item.count() !== 1) problems.push('标注右键菜单缺少「识别表格」')
    await item.first().click()
    await page.waitForSelector('[data-testid="table-recognize-dialog"]', { timeout: 8000 })
    const text = await page.locator('[data-testid="table-recognize-textarea"]').inputValue()
    if (!text.includes('| 列A |')) problems.push(`识别结果没有进预览框：${text}`)
    return page.locator('[data-testid="table-recognize-textarea"]')
  }

  // 取消：预览期间和取消后都不能动原卡片。
  await recognize()
  if ((await readCard()).excerpt !== before.excerpt) problems.push('预览阶段就覆盖了摘录')
  await page.locator('[data-testid="table-recognize-cancel"]').click()
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="table-recognize-dialog"]').count() !== 0) problems.push('取消后弹窗没关')
  const afterCancel = await readCard()
  if (afterCancel.excerpt !== before.excerpt || afterCancel.note !== before.note) {
    problems.push(`取消后卡片被改动：${JSON.stringify(afterCancel)}`)
  }

  // 追加到笔记：摘录保留，表格落到笔记末尾。
  await recognize()
  await page.locator('[data-testid="table-recognize-append"]').click()
  await page.waitForTimeout(800)
  const appended = await readCard()
  if (appended.excerpt !== before.excerpt) problems.push(`追加到笔记不应改摘录：${appended.excerpt}`)
  if (!appended.note.includes('| 列A |')) problems.push(`表格没有追加到笔记：${appended.note}`)

  // 替换摘录：原文被 Markdown 表格替换。
  await recognize()
  await page.locator('[data-testid="table-recognize-replace"]').click()
  await page.waitForTimeout(800)
  const replaced = await readCard()
  if (!replaced.excerpt.includes('| 列A |')) problems.push(`替换摘录没有写入表格：${replaced.excerpt}`)
  if (!replaced.note.includes('| 列A |')) problems.push('替换摘录不应清掉已追加的笔记')

  // 表格写入进撤销栈：撤销只回退替换，追加的笔记仍在；重做再写回。
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(700)
  const undone = await readCard()
  if (undone.excerpt !== before.excerpt) problems.push(`撤销表格替换没有恢复摘录：${undone.excerpt}`)
  if (!undone.note.includes('| 列A |')) problems.push('撤销替换不应清掉追加的笔记')
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(700)
  const redone = await readCard()
  if (!redone.excerpt.includes('| 列A |')) problems.push('重做表格替换没有写回摘录')

  if (process.env.SHOT) await page.screenshot({ path: '/tmp/table-recognize.png' })
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'table-recognize', before, appended, replaced }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=text-annotation：PDF 文本框创建与编辑。
if (process.env.STEP === 'text-annotation') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(800)

  await page.locator('[data-testid="pdf-dock-note"]').click()
  const box = await page.locator('.pdf-page').first().boundingBox()
  if (!box) problems.push('没有找到 PDF 页面')
  else {
    const x = box.x + box.width * 0.32
    const y = box.y + box.height * 0.42
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + box.width * 0.22, y + box.height * 0.1, { steps: 8 })
    await page.mouse.up()
  }
  await page.waitForSelector('[data-testid="pdf-note-dialog"]', { timeout: 5000 })
  await page.locator('[data-testid="pdf-note-input"]').fill('这是文本框')
  await page.locator('[data-testid="pdf-note-save"]').click()
  await page.waitForTimeout(800)

  const created = await page.evaluate(() => {
    const card = window.__cardState.find((item) => item.excerpt === '这是文本框')
    const annotation = window.__createdAnnotations?.find((item) => item.card_id === card?.id)
    return { cardId: card?.id ?? '', kind: annotation?.kind ?? '', rects: annotation?.geometry?.rects?.length ?? 0 }
  })
  if (!created.cardId) problems.push('文本框没有创建卡片')
  if (created.kind !== 'text') problems.push(`文本框标注 kind 不对：${created.kind}`)
  if (created.rects !== 1) problems.push(`文本框几何数量不对：${created.rects}`)
  if (!(await page.locator('.pdf-annotation.is-text').count())) problems.push('页面上没有渲染文本框')
  if (!(await page.locator('.pdf-text-note-body').first().innerText()).includes('这是文本框')) {
    problems.push('文本框没有显示输入的文字')
  }

  await page.locator('.pdf-annotation.is-text').first().click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 5000 })
  const edit = page.locator('.context-menu-item', { hasText: '编辑文本' })
  if ((await edit.count()) !== 1) problems.push('文本框右键缺少「编辑文本」')
  await edit.first().click()
  await page.waitForSelector('[data-testid="pdf-note-input"]', { timeout: 5000 })
  await page.locator('[data-testid="pdf-note-input"]').fill('改过的文本框')
  await page.locator('[data-testid="pdf-note-save"]').click()
  await page.waitForTimeout(700)
  const edited = await page.evaluate(() => window.__cardState.find((item) => item.id === window.__cardState.at(-1)?.id)?.excerpt ?? '')
  if (edited !== '改过的文本框') problems.push(`文本框编辑没有写回：${edited}`)
  if (!(await page.locator('.pdf-text-note-body').first().innerText()).includes('改过的文本框')) {
    problems.push('编辑后页面文字没有更新')
  }
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(600)
  if ((await page.locator('.pdf-text-note-body').first().innerText()).includes('改过的文本框')) {
    problems.push('撤销文本编辑没有恢复旧文字')
  }
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(600)
  if (!(await page.locator('.pdf-text-note-body').first().innerText()).includes('改过的文本框')) {
    problems.push('重做文本编辑没有写回')
  }

  if (process.env.SHOT) await page.screenshot({ path: '/tmp/text-annotation.png' })
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'text-annotation', created }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=ai-dialogs：AI 问答面板 + 出题建卡。
if (process.env.STEP === 'ai-dialogs') {
  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(700)
  const node = page.locator('.mindmap-node').first()

  await node.click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 5000 })
  await page.locator('.context-menu-item', { hasText: 'AI 问答' }).first().click()
  await page.waitForSelector('[data-testid="ai-ask-input"]', { timeout: 5000 })
  await page.locator('[data-testid="ai-ask-input"]').fill('熵和能量有什么区别？')
  await page.locator('[data-testid="ai-ask-submit"]').click()
  await page.waitForTimeout(600)
  const asked = await page.evaluate(() => ({
    user: document.querySelector('[data-testid="ai-ask-user"]')?.textContent ?? '',
    ai: document.querySelector('[data-testid="ai-ask-ai"]')?.textContent ?? '',
  }))
  if (!asked.user.includes('熵和能量')) problems.push('问答没有显示我的问题')
  if (!asked.ai.includes('不确定性')) problems.push(`问答没有显示答案：${asked.ai}`)
  if (process.env.SHOT) await page.screenshot({ path: '/tmp/ai-ask.png' })
  await page.locator('.card-dialog footer button').click()
  await page.waitForTimeout(300)
  const before = await page.evaluate(() => window.__cardState.length)
  await node.click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 5000 })
  await page.locator('.context-menu-item', { hasText: 'AI 出题' }).first().click()
  await page.waitForSelector('[data-testid="ai-generate-list"]', { timeout: 8000 })
  const drafts = await page.locator('.card-ai-draft').count()
  if (drafts !== 2) problems.push(`出题草稿数量不对：${drafts}`)
  const firstCount = await page.evaluate(() => window.__questionCounts?.at(-1) ?? null)
  if (firstCount !== 4) problems.push(`首次出题数量应为默认 4：${firstCount}`)

  // 数量偏好：改成 6 后点「重新出题」，传给后端的是 6，并记住到 localStorage。
  await page.locator('[data-testid="ai-generate-count"]').fill('6')
  await page.locator('.card-dialog footer button', { hasText: '重新出题' }).click()
  await page.waitForFunction(() => (window.__questionCounts?.length ?? 0) > 1, null, { timeout: 8000 })
  await page.waitForTimeout(400)
  const secondCount = await page.evaluate(() => window.__questionCounts?.at(-1) ?? null)
  if (secondCount !== 6) problems.push(`改数量后出题数量不对：${secondCount}`)
  const savedCount = await page.evaluate(() => localStorage.getItem('pdfnote.ai.questionCount'))
  if (savedCount !== '6') problems.push(`出题数量没有记住：${savedCount}`)
  if (process.env.SHOT) await page.screenshot({ path: '/tmp/ai-generate.png' })
  await page.locator('[data-testid="ai-generate-create"]').click()
  await page.waitForTimeout(1200)
  const created = await page.evaluate(() => ({
    count: window.__cardState.length,
    first: window.__cardState.find((card) => card.question === '熵的物理意义是什么？') ?? null,
  }))
  if (created.count !== before + 2) problems.push(`出题没有建卡：${before} → ${created.count}`)
  if (!created.first) problems.push('出题卡片内容没有写回')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'ai-dialogs', asked, drafts, before, created }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=pdf-search：全书搜索、命中高亮、键盘跳下一处。
if (process.env.STEP === 'pdf-search') {
  await page.locator('.document-card').first().click()
  await page.waitForSelector('.pdf-annotation-layer', { timeout: 30000 })
  await page.waitForTimeout(1200)

  await page.locator('[data-testid="pdf-search-open"]').first().click()
  await page.waitForSelector('[data-testid="pdf-search-input"]', { timeout: 5000 })
  await page.locator('[data-testid="pdf-search-input"]').fill('line')
  // 等索引跑完：计数从「N/M 页」变成「N 处」。
  await page.waitForFunction(() => {
    const text = document.querySelector('[data-testid="pdf-search-count"]')?.textContent ?? ''
    return /\d+ 处/u.test(text)
  }, null, { timeout: 90000 })

  const search = await page.evaluate(() => ({
    count: document.querySelector('[data-testid="pdf-search-count"]')?.textContent ?? '',
    hits: document.querySelectorAll('[data-testid="pdf-search-results"] li button').length,
    firstPage: document.querySelector('[data-testid="pdf-search-results"] button')?.getAttribute('data-search-page') ?? '',
    firstText: document.querySelector('[data-testid="pdf-search-results"] button')?.textContent ?? '',
  }))
  if (search.hits < 1) problems.push(`没有搜到 line：${JSON.stringify(search)}`)
  if (!search.firstText.toLowerCase().includes('line')) problems.push(`命中文本不对：${search.firstText}`)

  await page.locator('[data-testid="pdf-search-results"] button').first().click()
  await page.waitForTimeout(500)
  const highlighted = await page.evaluate(() => {
    const span = document.querySelector('[data-testid="pdf-search-layer"] span')
    const surface = document.querySelector('.pdf-surface')
    return {
      rects: document.querySelectorAll('[data-testid="pdf-search-layer"] span').length,
      active: document.querySelectorAll('[data-testid="pdf-search-results"] button.is-active').length,
      style: span ? { left: span.style.left, top: span.style.top, width: span.style.width, height: span.style.height } : null,
      surface: surface ? { w: Math.round(surface.getBoundingClientRect().width), h: Math.round(surface.getBoundingClientRect().height) } : null,
    }
  })
  if (highlighted.rects < 1) problems.push('命中后页面没有高亮层')
  if (highlighted.active !== 1) problems.push('命中后结果项没有选中态')

  // 回车跳下一处：仍然只保留一个高亮层。
  await page.locator('[data-testid="pdf-search-input"]').press('Enter')
  await page.waitForTimeout(400)
  const afterEnter = await page.evaluate(() => ({
    rects: document.querySelectorAll('[data-testid="pdf-search-layer"] span').length,
    active: document.querySelectorAll('[data-testid="pdf-search-results"] button.is-active').length,
  }))
  if (afterEnter.rects < 1) problems.push('回车跳转后高亮消失')
  if (afterEnter.active !== 1) problems.push('回车跳转后没有保持一个选中项')

  // 关闭后面板消失、高亮清空。
  await page.locator('[data-testid="pdf-search-input"]').press('Escape')
  await page.waitForTimeout(300)
  const closed = await page.evaluate(() => ({
    panel: document.querySelectorAll('[data-testid="pdf-search"]').length,
    rects: document.querySelectorAll('[data-testid="pdf-search-layer"] span').length,
  }))
  if (closed.panel !== 0) problems.push('Esc 没有关闭搜索面板')
  if (closed.rects !== 0) problems.push('关闭搜索后高亮仍在')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'pdf-search', search, highlighted, afterEnter, closed }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=rename-tag：文档重命名 + 标签改名/删除。
if (process.env.STEP === 'rename-tag') {
  page.on('dialog', (dialog) => void dialog.accept())
  await page.waitForSelector('.document-card', { timeout: 10000 })

  await page.locator('.document-card').first().click({ button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 3000 })
  await page.locator('.context-menu-item', { hasText: '重命名…' }).first().click()
  await page.waitForSelector('[data-testid="library-rename-input"]', { timeout: 3000 })
  await page.locator('[data-testid="library-rename-input"]').fill('重命名后的书名')
  await page.locator('[data-testid="library-rename-save"]').click()
  await page.waitForTimeout(700)
  const renamed = await page.evaluate(() => ({
    title: window.__documentTitle?.() ?? '',
    card: document.querySelector('.document-card .document-cover-title')?.textContent ?? '',
  }))
  if (renamed.card !== '重命名后的书名') problems.push(`列表没有显示新书名：${renamed.card}`)
  if (renamed.title !== '重命名后的书名') problems.push(`后端书名没有更新：${renamed.title}`)

  await page.locator('.app-segment').filter({ hasText: '卡片盒' }).first().click()
  await page.waitForSelector('[data-testid="board-tag-manage"]', { timeout: 10000 })
  await page.locator('[data-testid="board-tag-manage"]').click()
  await page.waitForSelector('[data-testid="tag-manager"]', { timeout: 5000 })
  await page.waitForTimeout(400)
  const before = await page.evaluate(() => ({
    rows: document.querySelectorAll('[data-testid="tag-manager-list"] li').length,
    first: document.querySelector('[data-testid="tag-manager-list"] li')?.textContent ?? '',
    tags: [...new Set(window.__cardState.flatMap((card) => card.tags ?? []))],
  }))
  if (before.rows < 1) problems.push('标签管理没有列出标签')

  await page.locator('[data-testid="tag-manager-rename"]').first().click()
  await page.locator('[data-testid="tag-manager-input"]').fill('改过的标签')
  await page.locator('[data-testid="tag-manager-input"]').press('Enter')
  await page.waitForTimeout(900)
  const renamedTag = await page.evaluate(() => ({
    stats: [...document.querySelectorAll('[data-testid="tag-manager-list"] li')].map((item) => item.textContent ?? ''),
    tags: [...new Set(window.__cardState.flatMap((card) => card.tags ?? []))],
  }))
  if (!renamedTag.tags.includes('改过的标签')) problems.push(`标签没有改名：${JSON.stringify(renamedTag.tags)}`)
  if (renamedTag.tags.includes(before.tags[0])) problems.push('旧标签仍然存在')

  const targetRow = page.locator('[data-testid="tag-manager-list"] li', { hasText: '改过的标签' }).first()
  await targetRow.locator('[data-testid="tag-manager-delete"]').click()
  await page.waitForTimeout(900)
  const deleted = await page.evaluate(() => ({
    tags: [...new Set(window.__cardState.flatMap((card) => card.tags ?? []))],
    rows: document.querySelectorAll('[data-testid="tag-manager-list"] li').length,
  }))
  if (deleted.tags.includes('改过的标签')) problems.push('标签没有删除')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'rename-tag', renamed, before, renamedTag, deleted }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=doc-trash：整本文档进回收站、恢复、彻底删除。
if (process.env.STEP === 'doc-trash') {
  await page.waitForSelector('.document-card', { timeout: 10000 })
  page.on('dialog', (dialog) => void dialog.accept())

  const removeDoc = async () => {
    await page.locator('.document-actions button[title="删除文档"]').first().click()
    await page.waitForSelector('.library-modal', { timeout: 5000 })
    const checked = await page.locator('.library-modal .library-option').first().getAttribute('class')
    if (!checked?.includes('is-selected')) problems.push('删除对话框默认不是「移入回收站」')
    await page.locator('.library-modal-actions button', { hasText: '移入回收站' }).click()
    await page.waitForTimeout(800)
  }

  await removeDoc()
  const afterTrash = await page.evaluate(() => ({
    cards: document.querySelectorAll('.document-card').length,
    trash: window.__docTrash.length,
  }))
  if (afterTrash.cards !== 0) problems.push(`移入回收站后资料库仍有文档：${afterTrash.cards}`)
  if (afterTrash.trash !== 1) problems.push(`文档没有进回收站：${afterTrash.trash}`)

  await page.locator('[data-testid="library-trash"]').click()
  await page.waitForSelector('[data-testid="library-trash-modal"]', { timeout: 5000 })
  await page.waitForTimeout(400)
  const trashRows = await page.locator('[data-testid="library-trash-list"] li').count()
  if (trashRows !== 1) problems.push(`文档回收站条数不对：${trashRows}`)
  await page.locator('[data-testid="library-trash-restore"]').first().click()
  await page.waitForTimeout(900)
  const restored = await page.evaluate(() => ({
    cards: document.querySelectorAll('.document-card').length,
    trash: window.__docTrash.length,
    empty: document.querySelectorAll('[data-testid="library-trash-empty"]').length,
  }))
  if (restored.cards !== 1) problems.push(`恢复后资料库没有文档：${restored.cards}`)
  if (restored.trash !== 0) problems.push('恢复后回收站没有清空')
  if (restored.empty !== 1) problems.push('恢复后没有显示空回收站')

  // 再删一次，这次彻底删除：文档与 PDF 副本一起消失。
  await page.locator('[data-testid="library-trash-modal"] .library-modal-actions button').click()
  await removeDoc()
  await page.locator('[data-testid="library-trash"]').click()
  await page.waitForSelector('[data-testid="library-trash-list"]', { timeout: 5000 })
  await page.locator('[data-testid="library-trash-purge"]').first().click()
  await page.waitForTimeout(900)
  const purged = await page.evaluate(() => ({
    cards: document.querySelectorAll('.document-card').length,
    trash: window.__docTrash.length,
    empty: document.querySelectorAll('[data-testid="library-trash-empty"]').length,
  }))
  if (purged.cards !== 0) problems.push(`彻底删除后资料库仍有文档：${purged.cards}`)
  if (purged.trash !== 0) problems.push('彻底删除后回收站仍有记录')
  if (purged.empty !== 1) problems.push('彻底删除后没有显示空回收站')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'doc-trash', afterTrash, trashRows, restored, purged }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=undo-create：新建卡片进撤销栈（撤销 = 进回收站，重做 = 取回）。
if (process.env.STEP === 'undo-create') {
  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(600)
  if (process.env.SHOT) {
    await page.screenshot({ path: '/tmp/ai-ask.png' })
    console.log(JSON.stringify(await page.evaluate(() => {
      const pick = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }
      }
      return { dialog: pick('.card-dialog'), thread: pick('[data-testid="ai-ask-thread"]'), ai: pick('[data-testid="ai-ask-ai"]') }
    })))
  }
  const before = await page.evaluate(() => window.__cardState.length)

  await page.getByRole('button', { name: '＋ 新建卡片' }).first().click()
  await page.waitForSelector('.mindmap-editor', { timeout: 5000 })
  await page.locator('.mindmap-editor textarea').first().fill('撤销测试卡片')
  await page.getByRole('button', { name: '创建卡片' }).click()
  await page.waitForTimeout(900)
  const created = await page.evaluate(() => ({
    cards: window.__cardState.length,
    has: window.__cardState.some((card) => card.question === '撤销测试卡片'),
  }))
  if (created.cards !== before + 1 || !created.has) problems.push(`新建卡片没有落库：${JSON.stringify(created)}`)

  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(900)
  const undone = await page.evaluate(() => ({
    cards: window.__cardState.length,
    trash: window.__trashState.length,
    nodes: document.querySelectorAll('.mindmap-node').length,
  }))
  if (undone.cards !== before) problems.push(`⌘Z 没有撤销新建：${undone.cards}/${before}`)
  if (undone.trash !== 1) problems.push(`撤销新建应放进回收站：${undone.trash}`)

  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(900)
  const redone = await page.evaluate(() => ({
    cards: window.__cardState.length,
    has: window.__cardState.some((card) => card.question === '撤销测试卡片'),
    trash: window.__trashState.length,
  }))
  if (redone.cards !== before + 1 || !redone.has) problems.push(`⇧⌘Z 没有重做新建：${JSON.stringify(redone)}`)
  if (redone.trash !== 0) problems.push(`重做后回收站应清空：${redone.trash}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'undo-create', before, created, undone, redone }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=trash：删除进回收站、撤销条、回收站恢复与彻底删除。
if (process.env.STEP === 'trash') {
  const deleteFirstCard = async () => {
    await page.locator('.mindmap-node').first().hover()
    await page.locator('.mindmap-delete-action').first().click({ force: true })
    await page.locator('.mindmap-confirm button', { hasText: '移到回收站' }).click()
    await page.waitForTimeout(800)
  }

  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(400)
  if (process.env.SHOT) {
    await page.screenshot({ path: '/tmp/ai-ask.png' })
    console.log(JSON.stringify(await page.evaluate(() => {
      const pick = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }
      }
      return { dialog: pick('.card-dialog'), thread: pick('[data-testid="ai-ask-thread"]'), ai: pick('[data-testid="ai-ask-ai"]') }
    })))
  }
  const before = await page.evaluate(() => window.__cardState.length)

  await deleteFirstCard()
  const deleted = await page.evaluate(() => ({
    cards: window.__cardState.length,
    trash: window.__trashState.length,
    toast: document.querySelectorAll('[data-testid="undo-toast"]').length,
    nodes: document.querySelectorAll('.mindmap-node').length,
  }))
  if (deleted.cards !== before - 1) problems.push(`删除后卡片数不对：${deleted.cards}/${before}`)
  if (deleted.trash !== 1) problems.push(`删除没有进回收站：${deleted.trash}`)
  if (deleted.toast !== 1) problems.push('删除后没有出现撤销条')

  // ⌘Z 撤销：卡片回到列表，回收站清空。
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(900)
  const undone = await page.evaluate(() => ({
    cards: window.__cardState.length,
    trash: window.__trashState.length,
    toast: document.querySelectorAll('[data-testid="undo-toast"]').length,
  }))
  if (undone.cards !== before) problems.push(`⌘Z 没有恢复卡片：${undone.cards}/${before}`)
  if (undone.trash !== 0) problems.push(`⌘Z 后回收站应清空：${undone.trash}`)
  if (undone.toast !== 0) problems.push('⌘Z 后撤销条没有消失')

  // 再删一次，去卡片盒的回收站里恢复。
  await deleteFirstCard()
  await page.locator('.app-segment').filter({ hasText: '卡片盒' }).first().click()
  await page.waitForSelector('[data-testid="board-trash"]', { timeout: 10000 })
  await page.locator('[data-testid="board-trash"]').click()
  await page.waitForSelector('[data-testid="board-trash-modal"]', { timeout: 5000 })
  await page.waitForTimeout(600)
  const trashList = await page.locator('[data-testid="board-trash-list"] li').count()
  if (trashList !== 1) problems.push(`回收站列表条数不对：${trashList}`)
  await page.locator('[data-testid="board-trash-restore"]').first().click()
  await page.waitForTimeout(900)
  const restored = await page.evaluate(() => ({
    cards: window.__cardState.length,
    trash: window.__trashState.length,
    empty: document.querySelectorAll('[data-testid="board-trash-empty"]').length,
  }))
  if (restored.cards !== before) problems.push(`回收站恢复后卡片数不对：${restored.cards}/${before}`)
  if (restored.trash !== 0) problems.push('恢复后回收站没有清空')
  if (restored.empty !== 1) problems.push('恢复后没有显示空回收站')

  // 彻底删除：先回脑图删一张，再从回收站清掉。
  await page.locator('[data-testid="board-trash-modal"] header button').click()
  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForTimeout(800)
  await deleteFirstCard()
  await page.locator('.app-segment').filter({ hasText: '卡片盒' }).first().click()
  await page.waitForSelector('[data-testid="board-trash"]', { timeout: 10000 })
  await page.locator('[data-testid="board-trash"]').click()
  await page.waitForSelector('[data-testid="board-trash-list"]', { timeout: 5000 })
  await page.locator('[data-testid="board-trash-purge"]').first().click()
  await page.waitForTimeout(900)
  const purged = await page.evaluate(() => ({
    cards: window.__cardState.length,
    trash: window.__trashState.length,
    empty: document.querySelectorAll('[data-testid="board-trash-empty"]').length,
  }))
  if (purged.cards !== before - 1) problems.push(`彻底删除后卡片数不对：${purged.cards}/${before - 1}`)
  if (purged.trash !== 0) problems.push('彻底删除后回收站还有记录')
  if (purged.empty !== 1) problems.push('彻底删除后没有显示空回收站')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'trash', before, deleted, undone, trashList, restored, purged }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=search：脑图搜索定位、全局快捷键与键位表。
if (process.env.STEP === 'search') {
  await page.locator('.app-segment').filter({ hasText: '脑图' }).first().click()
  await page.waitForSelector('[data-testid="mindmap-search"]', { timeout: 15000 })
  const input = page.locator('[data-testid="mindmap-search"] input').first()
  await input.fill('概念卡片')
  await page.waitForTimeout(300)
  const first = await page.locator('[data-testid="mindmap-search-count"]').first().innerText()
  if (!/^1\/\d+$/.test(first)) problems.push(`搜索计数不对：${first}`)

  await page.getByRole('button', { name: '下一个匹配' }).first().click()
  await page.waitForTimeout(300)
  const second = await page.locator('[data-testid="mindmap-search-count"]').first().innerText()
  if (second === first) problems.push(`下一个匹配没有前进：${first} -> ${second}`)

  await input.focus()
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(250)
  const backToFirst = await page.locator('[data-testid="mindmap-search-count"]').first().innerText()
  if (backToFirst !== first) problems.push(`Shift+Enter 没有回到上一个：${backToFirst}`)

  await input.fill('不存在的关键词')
  await page.waitForTimeout(250)
  const emptyCount = await page.locator('[data-testid="mindmap-search-count"]').first().innerText()
  if (emptyCount !== '0/0') problems.push(`无结果计数不对：${emptyCount}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  if ((await input.inputValue()) !== '') problems.push('Escape 没有清空搜索')

  // ⌘1 回资料库，⌘K 打开跨库搜索，? 打开键位表。
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+1')
  await page.waitForTimeout(500)
  if (await page.locator('[data-testid="mindmap-search"]').count() !== 0) problems.push('⌘1 没有切回资料库')
  await page.keyboard.press('Meta+k')
  await page.waitForSelector('[data-testid="global-search"]', { timeout: 5000 })
  if (await page.locator('[data-testid="global-search-input"]').count() !== 1) problems.push('⌘K 没有打开跨库搜索')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
  if (await page.locator('[data-testid="global-search"]').count() !== 0) problems.push('Esc 没有关闭跨库搜索')

  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Shift+/')
  await page.waitForTimeout(300)
  if (await page.locator('[data-testid="shortcuts-modal"]').count() !== 1) problems.push('? 没有打开键位表')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  if (await page.locator('[data-testid="shortcuts-modal"]').count() !== 0) problems.push('Escape 没有关闭键位表')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'search', first, second, emptyCount }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=notebook：手写本创建、无限页、多图层、隐藏、橡皮、纸样切换、删除。
// STEP=notebook-clear：套索删除选中、Delete 键删除、清空当前页与撤销（保留原 id）。
if (process.env.STEP === 'notebook-clear') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('清空页回归')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(400)
  const box = await page.locator('.notebook-page').first().boundingBox()
  if (!box) problems.push('没有笔记本页面')
  else {
    const draw = async (fx, fy) => {
      const x = box.x + box.width * fx
      const y = box.y + box.height * fy
      await page.mouse.move(x, y)
      await page.mouse.down()
      for (let step = 1; step <= 6; step += 1) await page.mouse.move(x + step * 10, y, { steps: 1 })
      await page.mouse.up()
      await page.waitForTimeout(350)
    }
    await draw(0.22, 0.22)
    await draw(0.62, 0.22)
  }
  const state = () => page.evaluate(() => ({
    count: window.__notebookInkState?.length ?? 0,
    ids: (window.__notebookInkState ?? []).map((ink) => ink.id).sort(),
  }))
  let current = await state()
  if (current.count !== 2) problems.push(`初始笔迹数不对：${current.count}`)
  const originalIds = current.ids

  await page.locator('[data-testid="notebook-select"]').click()
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.16)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.3, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  if ((await page.locator('.notebook-ink-surface path.is-selected').count()) !== 1) problems.push('套索未选中 1 笔')
  await page.keyboard.press('Delete')
  await page.waitForTimeout(500)
  current = await state()
  if (current.count !== 1) problems.push(`Delete 后笔迹数不对：${current.count}`)
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(500)
  current = await state()
  if (JSON.stringify(current.ids) !== JSON.stringify(originalIds)) {
    problems.push(`撤销删除未按原 id 恢复：${JSON.stringify(current.ids)} vs ${JSON.stringify(originalIds)}`)
  }

  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.16)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.3, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  await page.locator('[data-testid="notebook-selection-delete"]').click()
  await page.waitForTimeout(500)
  current = await state()
  if (current.count !== 1) problems.push(`删除选中后笔迹数不对：${current.count}`)
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(500)
  current = await state()
  if (JSON.stringify(current.ids) !== JSON.stringify(originalIds)) {
    problems.push(`撤销删除选中未恢复：${JSON.stringify(current.ids)}`)
  }

  await page.locator('[data-testid="notebook-page-clear"]').click()
  await page.waitForSelector('[data-testid="notebook-page-clear-confirm"]', { timeout: 3000 })
  await page.locator('[data-testid="notebook-page-clear-confirm-btn"]').click()
  await page.waitForTimeout(600)
  current = await state()
  if (current.count !== 0) problems.push(`清空页后仍有笔迹：${current.count}`)
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(600)
  current = await state()
  if (JSON.stringify(current.ids) !== JSON.stringify(originalIds)) {
    problems.push(`撤销清空页未恢复原 id：${JSON.stringify(current.ids)}`)
  }
  await page.locator('[data-testid="notebook-redo"]').click()
  await page.waitForTimeout(600)
  current = await state()
  if (current.count !== 0) problems.push(`重做清空页后仍有笔迹：${current.count}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook-clear', originalIds, current }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=notebook-lasso：套索框选与整组移动。
if (process.env.STEP === 'notebook-lasso') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('套索回归')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(400)
  const box = await page.locator('.notebook-page').first().boundingBox()
  if (!box) problems.push('没有笔记本页面')
  else {
    const x = box.x + box.width * 0.3
    const y = box.y + box.height * 0.25
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let step = 1; step <= 8; step += 1) await page.mouse.move(x + step * 12, y, { steps: 1 })
    await page.mouse.up()
    await page.waitForTimeout(400)
  }
  await page.locator('[data-testid="notebook-select"]').click()
  const startX = box.x + box.width * 0.15
  const startY = box.y + box.height * 0.18
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.32, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  const selected = await page.locator('.notebook-ink-surface path.is-selected').count()
  if (selected !== 1) problems.push(`套索应选中 1 笔，实际 ${selected}`)
  const before = await page.evaluate(() => window.__notebookInkState[0]?.bbox?.x ?? -1)

  const moveX = box.x + box.width * 0.3
  const moveY = box.y + box.height * 0.25
  await page.mouse.move(moveX, moveY)
  await page.mouse.down()
  await page.mouse.move(moveX + box.width * 0.12, moveY + box.height * 0.04, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(700)
  const moved = await page.evaluate(() => window.__notebookInkState[0]?.bbox?.x ?? -1)
  if (moved <= before + 0.05) problems.push(`整组移动没有写回：${before} → ${moved}`)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(700)
  const undone = await page.evaluate(() => window.__notebookInkState[0]?.bbox?.x ?? -1)
  if (Math.abs(undone - before) > 0.001) problems.push(`撤销移动没有恢复：${undone} vs ${before}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook-lasso', selected, before, moved, undone }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=notebook-layer-move：套索选中后把整笔移到另一图层。
if (process.env.STEP === 'notebook-layer-move') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('换层回归')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.waitForSelector('.notebook-layers', { timeout: 5000 })
  await page.locator('.notebook-layers header button').click()
  await page.waitForTimeout(300)
  const layerIds = await page.evaluate(() => [...document.querySelectorAll('.notebook-layer')].map((node) => node.getAttribute('data-layer-id')))

  const box = await page.locator('.notebook-page').first().boundingBox()
  if (!box) problems.push('没有笔记本页面')
  else {
    const x = box.x + box.width * 0.3
    const y = box.y + box.height * 0.25
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let step = 1; step <= 8; step += 1) await page.mouse.move(x + step * 12, y, { steps: 1 })
    await page.mouse.up()
    await page.waitForTimeout(400)
  }
  const originalLayer = await page.evaluate(() => window.__notebookInkState[0]?.layer_id ?? '')
  const targetLayer = layerIds.find((id) => id !== originalLayer) ?? layerIds[0]
  await page.locator('[data-testid="notebook-select"]').click()
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.18)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.32, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  await page.waitForSelector('[data-testid="notebook-selection-bar"]', { timeout: 3000 })
  await page.locator('[data-testid="notebook-move-layer"]').selectOption(targetLayer)
  await page.waitForTimeout(600)
  const moved = await page.evaluate(() => window.__notebookInkState[0]?.layer_id ?? '')
  if (moved !== targetLayer) problems.push(`换层没有写回：${moved} vs ${targetLayer}`)
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(600)
  const undone = await page.evaluate(() => window.__notebookInkState[0]?.layer_id ?? '')
  if (undone !== originalLayer) problems.push(`撤销换层没有恢复：${undone} vs ${originalLayer}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook-layer-move', targetLayer, moved, undone }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=notebook-highlight：荧光笔画线与撤销。
if (process.env.STEP === 'notebook-highlight') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('荧光笔回归')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.locator('[data-testid="notebook-highlighter"]').click()
  const box = await page.locator('.notebook-page').first().boundingBox()
  if (!box) problems.push('没有笔记本页面')
  else {
    const x = box.x + box.width * 0.25
    const y = box.y + box.height * 0.22
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let step = 1; step <= 10; step += 1) {
      await page.mouse.move(x + step * 18, y + step * 2, { steps: 1 })
    }
    await page.mouse.up()
    await page.waitForTimeout(500)
  }
  const read = () => page.evaluate(() => {
    const ink = window.__notebookInkState?.[0]
    const path = document.querySelector('.notebook-page svg path')
    return {
      highlight: ink?.style?.highlight === true,
      width: ink?.style?.width ?? 0,
      opacity: path?.getAttribute('opacity') ?? '',
      count: window.__notebookInkState?.length ?? 0,
    }
  })
  let current = await read()
  if (!current.highlight) problems.push('荧光笔没有写 highlight 样式')
  if (current.opacity !== '0.32') problems.push(`荧光笔透明度不对：${current.opacity}`)
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(600)
  current = await read()
  if (current.count !== 0) problems.push(`撤销荧光笔后仍有笔迹：${current.count}`)
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(600)
  current = await read()
  if (current.count !== 1 || !current.highlight) problems.push(`重做荧光笔失败：${JSON.stringify(current)}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook-highlight', current }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=notebook-layers：图层拖拽排序与撤销。
if (process.env.STEP === 'notebook-layers') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('图层排序回归')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(500)
  await page.locator('.notebook-layers header button').click()
  await page.waitForTimeout(300)
  for (let i = 0; i < 2; i += 1) {
    await page.locator('.notebook-layers header button').click()
    await page.waitForTimeout(250)
  }
  const ids = () => page.evaluate(() => [...document.querySelectorAll('.notebook-layer')]
    .map((node) => node.getAttribute('data-layer-id')))
  const before = await ids()
  if (before.length !== 3) problems.push(`图层数不对：${before.length}`)
  await page.locator('.notebook-layer').nth(2).dragTo(page.locator('.notebook-layer').nth(0))
  await page.waitForTimeout(600)
  const after = await ids()
  if (after[0] !== before[2]) problems.push(`拖拽后顺序不对：${before} → ${after}`)
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(600)
  const undone = await ids()
  if (JSON.stringify(undone) !== JSON.stringify(before)) problems.push(`撤销排序没有恢复：${undone}`)
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(600)
  const redone = await ids()
  if (JSON.stringify(redone) !== JSON.stringify(after)) problems.push(`重做排序没有恢复：${redone}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook-layers', before, after, undone, redone }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=startup-no-cards：启动到资料库不预加载卡片，进入卡片盒后才按需加载。
if (process.env.STEP === 'startup-no-cards') {
  await page.waitForSelector('.document-card', { timeout: 15000 })
  await page.waitForTimeout(500)
  const initial = await page.evaluate(() => window.__listCardsCalls ?? 0)
  if (initial !== 0) problems.push(`资料库首屏不应全量加载卡片：${initial}`)
  await page.locator('.app-segment', { hasText: '卡片盒' }).click()
  await page.waitForSelector('.board-card', { timeout: 10000 })
  const afterBoard = await page.evaluate(() => window.__listCardsCalls ?? 0)
  if (afterBoard < 1) problems.push('进入卡片盒后没有加载卡片')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'startup-no-cards', initial, afterBoard }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=notebook-pages：插页、删页、移动页与撤销。
if (process.env.STEP === 'notebook-pages') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })
  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('页管理回归')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(500)

  const drawOn = async (index, offsetY) => {
    const box = await page.locator('.notebook-page').nth(index).boundingBox()
    if (!box) return false
    const x = box.x + box.width * 0.3
    const y = box.y + box.height * offsetY
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(x + step * 14, y + step * 4, { steps: 1 })
    }
    await page.mouse.up()
    await page.waitForTimeout(400)
    return true
  }
  const state = () => page.evaluate(() => ({
    count: window.__notebookState[0]?.page_count ?? 0,
    inks: window.__notebookInkState.map((ink) => ink.page).sort((a, b) => a - b),
    indicator: document.querySelector('[data-testid="notebook-page-indicator"]')?.textContent ?? '',
  }))

  if ((await page.locator('.notebook-page').count()) !== 4) problems.push('初始页数不是 4')
  if (!(await drawOn(0, 0.25))) problems.push('第一页画不了')

  await page.locator('[data-testid="notebook-page-insert"]').click()
  await page.waitForTimeout(600)
  let current = await state()
  if (current.count !== 5) problems.push(`插页后页数不对：${current.count}`)
  if (!current.indicator.includes('2 / 5')) problems.push(`插页后当前页不对：${current.indicator}`)
  if (!(await drawOn(1, 0.3))) problems.push('插入页画不了')
  current = await state()
  if (JSON.stringify(current.inks) !== '[1,2]') problems.push(`插页后墨迹页不对：${current.inks}`)

  await page.locator('[data-testid="notebook-page-up"]').click()
  await page.waitForTimeout(600)
  current = await state()
  if (!current.indicator.includes('1 / 5')) problems.push(`上移后当前页不对：${current.indicator}`)
  if (JSON.stringify(current.inks) !== '[1,2]') problems.push(`上移后墨迹页不对：${current.inks}`)

  await page.locator('[data-testid="notebook-page-delete"]').click()
  await page.waitForSelector('[data-testid="notebook-page-confirm"]', { timeout: 3000 })
  await page.locator('[data-testid="notebook-page-delete-confirm"]').click()
  await page.waitForTimeout(700)
  current = await state()
  if (current.count !== 4) problems.push(`删页后页数不对：${current.count}`)
  if (current.inks.length !== 1) problems.push(`删页后墨迹没清掉：${current.inks}`)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(800)
  current = await state()
  if (current.count !== 5) problems.push(`撤销删页后页数不对：${current.count}`)
  if (current.inks.length !== 2) problems.push(`撤销删页后墨迹没恢复：${current.inks}`)

  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(800)
  current = await state()
  if (current.count !== 4) problems.push(`重做删页后页数不对：${current.count}`)
  if (current.inks.length !== 1) problems.push(`重做删页后墨迹没清掉：${current.inks}`)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(800)
  current = await state()
  if (current.count !== 5 || current.inks.length !== 2) {
    problems.push(`二次撤销后没有恢复：${JSON.stringify(current)}`)
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook-pages', current }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (process.env.STEP === 'notebook') {
  await page.locator('.app-segment', { hasText: '笔记本' }).click()
  await page.waitForSelector('.notebook-shelf', { timeout: 10000 })

  await page.locator('.notebook-primary').click()
  await page.locator('[data-testid="notebook-title"]').fill('回归演草本')
  await page.locator('[data-testid="notebook-create"]').click()
  await page.waitForSelector('.notebook-editor', { timeout: 10000 })
  await page.waitForSelector('.notebook-page', { timeout: 10000 })
  await page.waitForTimeout(500)

  const drawStroke = async (offsetY) => {
    const box = await page.locator('.notebook-page').first().boundingBox()
    if (!box) return false
    const startX = box.x + box.width * 0.3
    const startY = box.y + box.height * offsetY
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    for (let step = 1; step <= 10; step += 1) {
      await page.mouse.move(startX + step * 14, startY + step * 4, { steps: 1 })
    }
    await page.mouse.up()
    await page.waitForTimeout(400)
    return true
  }

  const pageCount = await page.locator('.notebook-page').count()
  if (pageCount !== 4) problems.push(`初始页数应为 4：${pageCount}`)

  if (!(await drawStroke(0.25))) problems.push('没有找到第一页')
  const afterFirst = await page.evaluate(() => window.__notebookInkState.length)
  if (afterFirst !== 1) problems.push(`第一笔没有落库：${afterFirst}`)
  if ((await page.locator('.notebook-page').first().locator('path').count()) < 1) problems.push('第一笔没有渲染')

  // 撤销 / 重做：落笔一步，按钮与 ⌘Z 共用同一个栈。
  if (await page.locator('[data-testid="notebook-undo"]').isDisabled()) problems.push('落笔后撤销按钮应可用')
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(500)
  if ((await page.evaluate(() => window.__notebookInkState.length)) !== 0) problems.push('撤销后笔迹没有删除')
  if ((await page.locator('[data-testid="notebook-redo"]').isDisabled())) problems.push('撤销后重做按钮应可用')
  await page.locator('[data-testid="notebook-redo"]').click()
  await page.waitForTimeout(500)
  if ((await page.evaluate(() => window.__notebookInkState.length)) !== 1) problems.push('重做后笔迹没有恢复')

  // 新图层 → 第二笔画进新层
  await page.locator('.notebook-layers header button').click()
  await page.waitForTimeout(350)
  if ((await page.locator('.notebook-layer').count()) !== 2) problems.push('没有新增图层')
  const secondLayerId = await page.locator('.notebook-layer').nth(1).getAttribute('data-layer-id')

  // 新建图层也可撤销；重做必须还原同一个 id，否则后续笔迹会引用到不存在的图层。
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(500)
  if ((await page.locator('.notebook-layer').count()) !== 1) problems.push('撤销新建图层后列表没减少')
  await page.locator('[data-testid="notebook-redo"]').click()
  await page.waitForTimeout(500)
  if ((await page.locator('.notebook-layer').count()) !== 2) problems.push('重做新建图层后列表没恢复')
  const restoredLayerId = await page.locator('.notebook-layer').nth(1).getAttribute('data-layer-id')
  if (restoredLayerId !== secondLayerId) problems.push(`重做新建图层没有保留 id：${restoredLayerId} vs ${secondLayerId}`)

  if (!(await drawStroke(0.42))) problems.push('第二笔没有画布')
  const afterSecond = await page.evaluate(() => window.__notebookInkState.map((ink) => ink.layer_id))
  if (afterSecond[1] !== secondLayerId) problems.push(`第二笔没有写进新图层：${afterSecond[1]} vs ${secondLayerId}`)

  // 隐藏第二层：只剩一条可见笔迹
  await page.locator('.notebook-layer').nth(1).locator('button[title="隐藏图层"]').click()
  await page.waitForTimeout(400)
  if ((await page.locator('.notebook-page').first().locator('path').count()) !== 1) {
    problems.push('隐藏图层后笔迹没有减少')
  }
  await page.locator('.notebook-layer').nth(1).locator('button[title="显示图层"]').click()
  await page.waitForTimeout(400)

  // 橡皮擦掉第一笔（第一层）
  await page.locator('.notebook-tool-group button[title="橡皮"]').click()
  // 与 PDF 墨迹一致：浮动半径滑杆，拖到最大（特大 56px）
  await page.locator('[data-testid="ink-size-trigger-eraser"]').click()
  await page.waitForSelector('[data-testid="ink-size-popover-eraser"]', { timeout: 5000 })
  const notebookSlider = page.locator('[data-testid="ink-size-slider-eraser"]')
  const notebookBounds = await notebookSlider.evaluate((input) => ({ min: Number(input.min), max: Number(input.max) }))
  if (!(notebookBounds.min === 8 && notebookBounds.max === 56)) {
    problems.push(`笔记本橡皮滑杆范围与墨迹不一致：${JSON.stringify(notebookBounds)}`)
  }
  await notebookSlider.focus()
  await page.keyboard.press('End')
  await page.waitForTimeout(200)
  {
    const box = await page.locator('.notebook-page').first().boundingBox()
    if (box) {
      const x = box.x + box.width * 0.34
      await page.mouse.move(x, box.y + box.height * 0.22)
      await page.mouse.down()
      for (let step = 1; step <= 8; step += 1) {
        await page.mouse.move(x + step * 3, box.y + box.height * 0.22 + step * 8, { steps: 1 })
      }
      await page.mouse.up()
      await page.waitForTimeout(600)
    }
  }
  const afterErase = await page.evaluate(() => window.__notebookInkState.length)
  if (afterErase !== 1) problems.push(`橡皮后应剩 1 笔：${afterErase}`)

  // 删除图层 → 撤销恢复图层与墨迹 → 重做再删 → 再撤销，最终保留内容。
  const deletedLayerId = await page.locator('.notebook-layer').nth(1).getAttribute('data-layer-id')
  await page.locator('.notebook-layer').nth(1).locator('button[title="删除图层"]').click()
  await page.locator('.notebook-layer-confirm button.is-danger').click()
  await page.waitForTimeout(500)
  if ((await page.locator('.notebook-layer').count()) !== 1) problems.push('删除图层后列表没减少')
  if ((await page.evaluate(() => window.__notebookInkState.length)) !== 0) problems.push('删除图层后墨迹没清掉')
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(900)
  if ((await page.locator('.notebook-layer').count()) !== 2) problems.push('撤销删层后图层没恢复')
  if ((await page.evaluate(() => window.__notebookInkState.length)) !== 1) problems.push('撤销删层后墨迹没恢复')
  const restoredDeletedId = await page.locator('.notebook-layer').nth(1).getAttribute('data-layer-id')
  if (restoredDeletedId !== deletedLayerId) problems.push(`撤销删层没有保留 id：${restoredDeletedId} vs ${deletedLayerId}`)
  const restoredInkIds = await page.evaluate(() => window.__notebookInkState.map((ink) => ink.id))
  if (!restoredInkIds.includes('nink-2')) problems.push(`撤销删层没有恢复原墨迹 id：${JSON.stringify(restoredInkIds)}`)
  await page.locator('[data-testid="notebook-redo"]').click()
  await page.waitForTimeout(700)
  if ((await page.locator('.notebook-layer').count()) !== 1) problems.push('重做删层后图层没删掉')
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(900)
  if ((await page.locator('.notebook-layer').count()) !== 2) problems.push('二次撤销后图层没恢复')

  // 图层改名也可撤销。
  const firstName = await page.locator('.notebook-layer-name span').first().innerText()
  await page.locator('.notebook-layer-name').first().dblclick()
  await page.locator('.notebook-layer-rename').fill('改名图层')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  if (!(await page.locator('.notebook-layer-name span').first().innerText()).includes('改名图层')) {
    problems.push('图层改名没有生效')
  }
  await page.locator('[data-testid="notebook-undo"]').click()
  await page.waitForTimeout(500)
  if (!(await page.locator('.notebook-layer-name span').first().innerText()).includes(firstName)) {
    problems.push('撤销改名没有恢复原名')
  }

  // 纸样切换
  await page.locator('.notebook-paper select').selectOption('grid')
  await page.waitForTimeout(400)
  if (!(await page.locator('.notebook-page.is-grid').count())) problems.push('切换纸样后页面没有变网格')
  const paperSaved = await page.evaluate(() => window.__notebookState[0]?.paper)
  if (paperSaved !== 'grid') problems.push(`纸样没有写回：${paperSaved}`)

  // 无限纸张：滚到底部自动加页
  const beforeScroll = await page.locator('.notebook-page').count()
  await page.evaluate(() => {
    const scroller = document.querySelector('.notebook-scroll')
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  })
  await page.waitForTimeout(800)
  const afterScroll = await page.locator('.notebook-page').count()
  if (afterScroll <= beforeScroll) problems.push(`滚到底部没有加纸：${beforeScroll} → ${afterScroll}`)

  if (process.env.SHOT) {
    await page.evaluate(() => {
      const scroller = document.querySelector('.notebook-scroll')
      if (scroller) scroller.scrollTop = 0
    })
    await page.waitForTimeout(400)
    await page.screenshot({ path: '/tmp/pdfnote-notebook.png' })
  }

  // 导出：当前页单张 PNG、整本打 zip（可见图层才进图）
  await page.evaluate(() => {
    const scroller = document.querySelector('.notebook-scroll')
    if (scroller) scroller.scrollTop = 0
    window.__saveDialogPath = '/tmp/pdfnote-notebook-page.png'
  })
  await page.waitForTimeout(400)
  await page.locator('[data-testid="notebook-export-open"]').click()
  await page.waitForSelector('[data-testid="notebook-export"]', { timeout: 5000 })
  await page.locator('[data-testid="notebook-export-page"]').click()
  await page.waitForTimeout(1500)
  const pageExport = await page.evaluate(() => window.__exported?.at(-1) ?? null)
  if (!pageExport || pageExport.files.length !== 1) problems.push(`当前页导出不对：${JSON.stringify(pageExport)}`)
  if (!pageExport?.destination.endsWith('.png')) problems.push(`当前页应存 PNG：${pageExport?.destination}`)
  if (!pageExport?.files[0]?.name.includes('第 1 页')) problems.push(`当前页文件名不对：${pageExport?.files[0]?.name}`)
  if ((pageExport?.files[0]?.size ?? 0) < 2000) problems.push(`导出的 PNG 太小：${pageExport?.files[0]?.size}`)
  if (process.env.SHOT) {
    const base64 = await page.evaluate(() => window.__lastExportBase64 ?? '')
    if (base64) {
      const { writeFileSync } = await import('node:fs')
      writeFileSync('/tmp/pdfnote-notebook-page.png', Buffer.from(base64, 'base64'))
    }
  }

  await page.evaluate(() => { window.__saveDialogPath = '/tmp/pdfnote-notebook.zip' })
  await page.locator('[data-testid="notebook-export-open"]').click()
  await page.waitForSelector('[data-testid="notebook-export"]', { timeout: 5000 })
  const pagesToExport = await page.locator('.notebook-page').count()
  await page.locator('[data-testid="notebook-export-all"]').click()
  await page.waitForTimeout(2500)
  const allExport = await page.evaluate(() => window.__exported?.at(-1) ?? null)
  if (!allExport || allExport.files.length !== pagesToExport) {
    problems.push(`整本导出页数不对：${allExport?.files.length} / ${pagesToExport}`)
  }
  if (!allExport?.destination.endsWith('.zip')) problems.push(`整本应存 zip：${allExport?.destination}`)
  // 补零宽度跟页数位数走：6 页时是「第 1 页」，两位数页数才补成「第 01 页」。
  if (!allExport?.files[0]?.name.startsWith('第 ')) problems.push(`整本文件名不对：${allExport?.files[0]?.name}`)
  if (!allExport?.files[0]?.name.endsWith('.png')) problems.push(`整本文件扩展名不对：${allExport?.files[0]?.name}`)

  // 整本 PDF：页数对齐、目标是 .pdf、每页都有真实 JPEG 与不可见文字层
  await page.evaluate(() => {
    window.__saveDialogPath = '/tmp/pdfnote-notebook.pdf'
    window.__tocOcrLines = [{ text: '手写笔记', x: 0.12, y: 0.2, width: 0.5, height: 0.05 }]
  })
  await page.locator('[data-testid="notebook-export-open"]').click()
  await page.waitForSelector('[data-testid="notebook-export"]', { timeout: 5000 })
  const textLayerChecked = await page.locator('[data-testid="notebook-export-text-layer"]').isChecked()
  if (!textLayerChecked) problems.push('PDF 文字层选项默认应勾选')
  await page.locator('[data-testid="notebook-export-pdf"]').click()
  await page.waitForTimeout(3000)
  const pdfExport = await page.evaluate(() => window.__pdfExport ?? null)
  if (!pdfExport) problems.push('PDF 导出没有调用后端')
  if (pdfExport?.pages.length !== pagesToExport) problems.push(`PDF 页数不对：${pdfExport?.pages.length} / ${pagesToExport}`)
  if (!pdfExport?.destination.endsWith('.pdf')) problems.push(`PDF 目标扩展名不对：${pdfExport?.destination}`)
  if (pdfExport?.pages.some((page) => page.size < 2000)) problems.push('PDF 页面图片太小，可能没有渲染')
  if (pdfExport?.pages.some((page) => page.width !== 2000 || page.height !== 2828)) {
    problems.push(`PDF 页面尺寸不对：${JSON.stringify(pdfExport?.pages[0])}`)
  }
  if (pdfExport?.pages.some((page) => page.lineCount !== 1)) {
    problems.push(`PDF 文字层行数不对：${JSON.stringify(pdfExport?.pages.map((page) => page.lineCount))}`)
  }
  if (!pdfExport?.pages[0]?.lines.includes('手写笔记')) {
    problems.push(`PDF 文字层内容不对：${JSON.stringify(pdfExport?.pages[0]?.lines)}`)
  }
  if (pdfExport?.pages[0]?.lineWords?.[0] !== 4) {
    problems.push(`PDF 词盒没有写入：${JSON.stringify(pdfExport?.pages[0]?.lineWords)}`)
  }

  // 返回书架并删除
  await page.locator('.notebook-back').click()
  await page.waitForSelector('.notebook-shelf', { timeout: 5000 })
  if (!(await page.locator('.notebook-card').count())) problems.push('返回后没有笔记本卡片')
  await page.locator('.notebook-card .notebook-actions button', { hasText: '删除' }).first().click()
  await page.locator('[data-testid="notebook-delete-confirm"]').click()
  await page.waitForTimeout(400)
  if (await page.locator('.notebook-card').count()) problems.push('删除后仍显示笔记本卡片')

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'notebook', pageCount, afterFirst, afterSecond, afterErase, paperSaved, beforeScroll, afterScroll }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=outline-edit：大纲行内改标题、回车建同级、Tab/Shift+Tab 缩进、拖拽成子级。
if (process.env.STEP === 'outline-edit') {
  await page.locator('.document-card').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(900)
  await page.getByRole('button', { name: /大纲/ }).first().click()
  await page.waitForSelector('.mindmap-outline-list', { timeout: 10000 })
  await page.waitForTimeout(300)

  const readCards = () => page.evaluate(() => window.__cardState.map((card) => ({
    id: card.id,
    parent_id: card.parent_id,
    sort_order: card.sort_order,
    question: card.question,
  })))

  // 1) 行内改标题 → 回车建同级
  await page.locator('.mindmap-outline-title').first().click()
  await page.locator('[data-testid="outline-input"]').waitFor()
  await page.locator('[data-testid="outline-input"]').fill('改过的一级标题')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(900)

  const afterEnter = await readCards()
  const renamed = afterEnter.find((card) => card.id === 'c1')
  if (renamed?.question !== '改过的一级标题') problems.push(`行内标题没有写回问题字段：${renamed?.question}`)
  const created = afterEnter.find((card) => card.id.startsWith('new-card-'))
  if (!created) problems.push('回车没有新建卡片')
  const orderAfterEnter = await page.evaluate(() => window.__lastOrder ?? [])
  if (!orderAfterEnter.some((item) => item.id === created?.id && item.parent_id === null && item.sort_order === 1)) {
    problems.push(`回车后新卡没有排到同级第二位：${JSON.stringify(orderAfterEnter)}`)
  }
  if (!(await page.locator('[data-testid="outline-input"]').count())) problems.push('新建后没有进入编辑态')

  // 2) Tab 缩进为上一项（c1）的子级
  await page.locator('[data-testid="outline-input"]').fill('子项标题')
  const draftBeforeTab = await page.locator('[data-testid="outline-input"]').inputValue()
  if (draftBeforeTab !== '子项标题') problems.push(`Tab 前输入框内容异常：${draftBeforeTab}`)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(900)
  const afterIndent = await readCards()
  const indented = afterIndent.find((card) => card.id === created?.id)
  if (indented?.parent_id !== 'c1') problems.push(`Tab 后父级应为 c1：${indented?.parent_id}`)
  if (indented?.question !== '子项标题') problems.push(`Tab 前没有保存标题：${indented?.question}`)
  const depthOfCreated = await page
    .locator(`.mindmap-outline-row[data-card-id="${created?.id}"]`)
    .getAttribute('data-depth')
  if (depthOfCreated !== '1') problems.push(`Tab 后大纲深度应为 1：${depthOfCreated}`)

  // 3) ⌘Z 撤销缩进 → 回到顶层；⇧⌘Z 重做 → 又回到 c1 下。
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
  await page.waitForTimeout(300)
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(1000)
  const afterUndo = await readCards()
  const undone = afterUndo.find((card) => card.id === created?.id)
  if (undone?.parent_id !== null) problems.push(`⌘Z 没有撤销缩进：${undone?.parent_id}`)
  const depthAfterUndo = await page
    .locator(`.mindmap-outline-row[data-card-id="${created?.id}"]`)
    .getAttribute('data-depth')
  if (depthAfterUndo !== '0') problems.push(`撤销后深度应回到 0：${depthAfterUndo}`)

  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(1000)
  const afterRedo = await readCards()
  const redone = afterRedo.find((card) => card.id === created?.id)
  if (redone?.parent_id !== 'c1') problems.push(`⇧⌘Z 没有重做缩进：${redone?.parent_id}`)

  // 撤销/重做后输入框已经失焦：重新进入编辑态，后面的 Shift+Tab 才有落点。
  await page.locator(`.mindmap-outline-row[data-card-id="${created?.id}"] .mindmap-outline-title`).click()
  await page.locator('[data-testid="outline-input"]').waitFor()
  await page.waitForTimeout(200)
  if (process.env.SHOT) {
    await page.locator('.mindmap-outline').screenshot({ path: '/tmp/pdfnote-outline-edit.png' })
  }

  // 3) Shift+Tab 提升回顶层，排在原父节点后面
  await page.keyboard.press('Shift+Tab')
  await page.waitForTimeout(900)
  const afterOutdent = await readCards()
  const outdented = afterOutdent.find((card) => card.id === created?.id)
  if (outdented?.parent_id !== null) problems.push(`Shift+Tab 后父级应为空：${outdented?.parent_id}`)
  if (outdented?.sort_order !== 1) problems.push(`提升后应排第 2：${outdented?.sort_order}`)

  // 4) 拖到另一行中间：成为它的子级
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  await page.locator('.mindmap-outline-row[data-card-id="c3"]')
    .dragTo(page.locator('.mindmap-outline-row[data-card-id="c2"]'))
  await page.waitForTimeout(900)
  const afterDrag = await readCards()
  const dragged = afterDrag.find((card) => card.id === 'c3')
  if (dragged?.parent_id !== 'c2') problems.push(`拖拽后 c3 的父级应为 c2：${dragged?.parent_id}`)

  // 5) 同级 sort_order 不能重复
  const orderMap = afterDrag.reduce((acc, item) => {
    const key = item.parent_id ?? 'root'
    acc[key] = [...(acc[key] ?? []), item.sort_order]
    return acc
  }, {})
  const duplicated = Object.entries(orderMap)
    .filter(([, orders]) => new Set(orders).size !== orders.length)
  if (duplicated.length) problems.push(`同级出现重复 sort_order：${JSON.stringify(duplicated)}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: 'outline-edit', draftBeforeTab, afterEnter, afterIndent, afterOutdent, afterDrag }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// STEP=canvas-ink：画布涂鸦（世界坐标）+ 脑图分层（墨迹与卡片一起显隐）。
if (process.env.STEP === 'canvas-ink') {
  await page.locator('.app-segment', { hasText: '脑图' }).click()
  await page.waitForSelector('.mindmap-flow-host', { timeout: 30000 })
  await page.waitForFunction(() => document.querySelectorAll('.mindmap-node').length > 0, null, { timeout: 120000 })
  await page.waitForTimeout(900)

  const pane = await page.locator('.react-flow__pane').boundingBox()
  if (!pane) {
    problems.push('找不到画布 pane')
    await browser.close()
    console.log(JSON.stringify({ problems, step: 'canvas-ink' }, null, 2))
    process.exit(1)
  }

  const drawStroke = async (offsetY) => {
    const startX = pane.x + pane.width * 0.28
    const startY = pane.y + pane.height * offsetY
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    for (let step = 1; step <= 10; step += 1) {
      await page.mouse.move(startX + step * 14, startY + step * 3, { steps: 1 })
    }
    await page.mouse.up()
    await page.waitForTimeout(400)
  }

  const inkCount = () => page.evaluate(() => window.__canvasInkState.length)
  const pathCount = () => page.locator('[data-testid="mindmap-ink-svg"] path').count()

  // 1) 进入涂鸦、画第一笔
  await page.locator('[data-testid="mindmap-ink-toggle"]').click()
  await page.waitForSelector('[data-testid="mindmap-ink-overlay"]', { timeout: 5000 })
  await drawStroke(0.25)
  if ((await inkCount()) !== 1) problems.push(`第一笔没有落库：${await inkCount()}`)
  if ((await pathCount()) !== 1) problems.push(`第一笔没有渲染：${await pathCount()}`)
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(800)
  if ((await inkCount()) !== 0) problems.push(`⌘Z 没有撤销笔迹：${await inkCount()}`)
  if ((await pathCount()) !== 0) problems.push(`⌘Z 后画布仍有笔迹：${await pathCount()}`)
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForTimeout(900)
  if ((await inkCount()) !== 1) problems.push(`⇧⌘Z 没有重做笔迹：${await inkCount()}`)
  if ((await pathCount()) !== 1) problems.push(`重做后画布没有恢笔迹：${await pathCount()}`)

  // 2) 退出涂鸦后平移：世界坐标笔迹必须跟着视口一起移动
  await page.locator('[data-testid="mindmap-ink-toggle"]').click()
  const pathBefore = await page.locator('[data-testid="mindmap-ink-svg"] path').first().boundingBox()
  await page.mouse.move(pane.x + pane.width * 0.6, pane.y + pane.height * 0.5)
  await page.mouse.wheel(0, 160)
  await page.waitForTimeout(500)
  const pathAfter = await page.locator('[data-testid="mindmap-ink-svg"] path').first().boundingBox()
  if (!pathBefore || !pathAfter || Math.abs(pathAfter.y - pathBefore.y) < 40) {
    problems.push(`平移后墨迹没有跟随世界坐标：${JSON.stringify({ pathBefore, pathAfter })}`)
  }

  // 3) 新图层 → 第二笔画进新层
  await page.locator('[data-testid="mindmap-ink-toggle"]').click()
  await page.locator('[data-testid="mindmap-layer-toggle"]').click()
  await page.waitForSelector('[data-testid="mindmap-layer-panel"]', { timeout: 5000 })
  await page.locator('[data-testid="mindmap-layer-add"]').click()
  await page.waitForTimeout(350)
  const rows = await page.locator('.mindmap-layer-row').count()
  if (rows !== 2) problems.push(`新建图层后应有 2 层：${rows}`)
  const secondLayerId = await page.locator('.mindmap-layer-row').nth(1).getAttribute('data-layer-id')
  await drawStroke(0.65)
  const secondInk = await page.evaluate(() => window.__canvasInkState[1]?.layer_id)
  if (secondInk !== secondLayerId) problems.push(`第二笔没有写进新层：${secondInk} vs ${secondLayerId}`)

  // 4) 隐藏第二层：只剩第一笔
  await page.locator(`.mindmap-layer-row[data-layer-id="${secondLayerId}"] button[title="隐藏图层"]`).click()
  await page.waitForTimeout(400)
  if ((await pathCount()) !== 1) problems.push(`隐藏图层后笔迹没有减少：${await pathCount()}`)

  // 5) 把选中卡片归入隐藏层 → 该卡片也应消失
  await page.locator('[data-testid="mindmap-ink-toggle"]').click()
  await page.locator('.react-flow__node').first().click()
  await page.waitForTimeout(350)
  await page.locator('[data-testid="mindmap-layer-assign"]').click()
  await page.waitForTimeout(400)
  const assigned = await page.evaluate(() => window.__layerMemberState.length)
  if (assigned < 1) problems.push(`卡片没有归入图层：${assigned}`)
  const hiddenNode = await page.locator('.react-flow__node[data-id="c1"]').count()
  if (hiddenNode !== 0) problems.push('隐藏图层后归入该层的卡片仍然显示')

  // 恢复显示：墨迹与卡片一起回来
  await page.locator(`.mindmap-layer-row[data-layer-id="${secondLayerId}"] button[title="显示图层"]`).click()
  await page.waitForTimeout(450)
  if ((await pathCount()) !== 2) problems.push(`恢复图层后应有 2 笔：${await pathCount()}`)
  if ((await page.locator('.react-flow__node[data-id="c1"]').count()) !== 1) problems.push('恢复图层后卡片没有回来')

  // 6) 橡皮（半径滑杆拖到最大）擦掉第一笔
  await page.locator('[data-testid="mindmap-ink-toggle"]').click()
  await page.locator('[data-testid="mindmap-ink-eraser"]').click()
  await page.locator('[data-testid="ink-size-trigger-eraser"]').click()
  const eraserSlider = page.locator('[data-testid="ink-size-slider-eraser"]')
  await eraserSlider.focus()
  await page.keyboard.press('End')
  await page.waitForTimeout(200)
  const firstPath = await page.locator('[data-testid="mindmap-ink-svg"] path').first().boundingBox()
  if (firstPath) {
    const cx = firstPath.x + firstPath.width / 2
    const cy = firstPath.y + firstPath.height / 2
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    for (let step = 1; step <= 6; step += 1) await page.mouse.move(cx + step * 4, cy + step * 2, { steps: 1 })
    await page.mouse.up()
    await page.waitForTimeout(600)
  }
  if ((await inkCount()) !== 1) problems.push(`橡皮后应剩 1 笔：${await inkCount()}`)

  if (process.env.SHOT) {
    await page.screenshot({ path: '/tmp/pdfnote-canvas-ink.png' })
  }

  const inkLeft = await inkCount()
  await browser.close()
  console.log(JSON.stringify({ problems, step: 'canvas-ink', rows, secondInk, assigned, inkLeft }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// 打开资料库里的文档 → 左 PDF 右脑图
const card = page.locator('.document-card').first()
if (await card.count()) {
  await card.click()
} else {
  problems.push('未渲染文档卡片')
}
await page.waitForTimeout(3500)

const crash = await page.locator('.app-crash').count()
const nodes = await page.locator('.mindmap-node').count()
const pages = await page.locator('.pdf-page').count()
const study = await page.locator('.study-workspace').count()
const bodyText = (await page.locator('body').innerText()).slice(0, 400)

// 拖拽节点：受控 nodes 在拖拽过程中的 position 回调最容易触发循环。
const firstNode = page.locator('.mindmap-node').first()
const box = await firstNode.boundingBox()
const beforeDrag = box
if (box) {
  await page.mouse.move(box.x + box.width / 2, box.y + 16)
  await page.mouse.down()
  for (let step = 0; step < 12; step += 1) {
    await page.mouse.move(box.x + box.width / 2 + step * 6, box.y + 16 + step * 4, { steps: 2 })
    await page.waitForTimeout(40)
  }
  await page.mouse.up()
  await page.waitForTimeout(600)
  const afterDrag = await firstNode.boundingBox()
  if (beforeDrag && afterDrag
    && Math.abs(afterDrag.x - beforeDrag.x) < 4
    && Math.abs(afterDrag.y - beforeDrag.y) < 4) {
    problems.push('拖拽后节点位置没有变化')
  }
} else {
  problems.push('未找到可拖拽的节点')
}

// 反复改变窗口尺寸：触发 React Flow 重新测量节点。
for (const width of [1200, 1000, 1400, 900, 1300]) {
  await page.setViewportSize({ width, height: 900 })
  await page.waitForTimeout(400)
}

const STEP = process.env.STEP ?? 'all'

if (STEP === 'math') {
  await page.waitForTimeout(1200)
  const katexCount = await page.locator('.mindmap-node .katex').count()
  const displayCount = await page.locator('.mindmap-node .katex-display').count()
  if (katexCount < 1) problems.push('脑图卡片没有渲染 LaTeX')
  if (displayCount < 1) problems.push('块级公式没有按 display 模式渲染')
  const formulaText = await page.locator('.mindmap-node .katex').first().innerText().catch(() => '')
  if (!formulaText.includes('H')) problems.push(`公式内容异常：${formulaText.slice(0, 40)}`)

  // 字体是否真正加载（打包后 woff2 走 assets，缺字体会显示成方框）
  const fontLoaded = await page.evaluate(() => document.fonts.check('16px KaTeX_Main'))
  if (!fontLoaded) problems.push('KaTeX 字体未加载')

  // 公式卡片的截图必须隐藏（与渲染结果重复，还会把公式挤出卡片）；
  // 纯图片卡片仍要保留截图。
  // 公式不能被段落 line-clamp 或容器高度裁切
  const clipping = await page.evaluate(() => {
    const display = document.querySelector('.mindmap-node .katex-display')
    const paragraph = display?.closest('p')
    const node = display?.closest('.mindmap-node')
    return {
      paragraph: paragraph ? { client: paragraph.clientHeight, scroll: paragraph.scrollHeight } : null,
      display: display ? { client: display.clientHeight, scroll: display.scrollHeight, width: display.clientWidth, scrollWidth: display.scrollWidth } : null,
      node: node ? { client: node.clientHeight, scroll: node.scrollHeight } : null,
    }
  })
  if (clipping.paragraph && clipping.paragraph.scroll > clipping.paragraph.client + 1) {
    problems.push(`公式段落被截断：${JSON.stringify(clipping.paragraph)}`)
  }
  if (clipping.node && clipping.node.scroll > clipping.node.client + 1) {
    problems.push(`卡片高度截断公式：${JSON.stringify(clipping.node)}`)
  }
  if (!clipping.display) problems.push('未找到块级公式容器')
  if (clipping.display && clipping.display.scrollWidth > clipping.display.width + 2) {
    problems.push(`公式横向溢出：${clipping.display.scrollWidth} > ${clipping.display.width}`)
  }

  const formulaNodeImages = await page.locator('.mindmap-node').first().locator('.mindmap-node-image').count()
  const totalImages = await page.locator('.mindmap-node-image').count()
  if (formulaNodeImages !== 0) problems.push(`公式卡片仍显示截图：${formulaNodeImages}`)
  if (totalImages < 1) problems.push('无公式的图片卡片被误隐藏')

  if (process.env.SHOT) {
    await page.locator('.mindmap-node').first().screenshot({ path: '/tmp/formula-card.png' })
  }
  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, katexCount, displayCount, fontLoaded, clipping, formulaNodeImages, totalImages }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'pan') {
  await page.waitForTimeout(1200)
  const viewport = page.locator('.react-flow__viewport')
  const before = await viewport.getAttribute('style')
  const pane = await page.locator('.react-flow__pane').boundingBox()
  if (!pane) {
    problems.push('画布不可见')
  } else {
    // 左键从空白处拖动：应立即平移画布（旧版本左键是框选，画布不动）
    const startX = pane.x + pane.width * 0.62
    const startY = pane.y + pane.height * 0.72
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(startX - step * 9, startY - step * 5, { steps: 2 })
    }
    await page.mouse.up()
    await page.waitForTimeout(300)
  }
  const after = await viewport.getAttribute('style')
  if (before === after) problems.push(`左键拖拽空白未平移画布：${before}`)

  // 触控板双指滑动（wheel）也应平移
  const beforeWheel = await viewport.getAttribute('style')
  if (pane) {
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2)
    await page.mouse.wheel(0, 160)
    await page.waitForTimeout(300)
  }
  const afterWheel = await viewport.getAttribute('style')
  if (beforeWheel === afterWheel) problems.push('滚动/双指滑动未平移画布')

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, before, after, beforeWheel, afterWheel }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'arrange') {
  await page.waitForTimeout(1400)
  // 顶部完整工具栏只在独立脑图视图出现：先关文档再进脑图。
  // 顶栏格子数量会随工作区增加；按文案定位，别用索引（0.34.0 加「卡片盒」后索引整体错位）。
  const nav = page.locator('.app-segment')
  if (await nav.count() >= 4) {
    await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()
    await page.waitForTimeout(700)
    await page.locator('.app-segment', { hasText: '脑图' }).click()
    await page.waitForTimeout(1500)
  }
  const arrange = page.locator('.mindmap-toolbar-actions button', { hasText: '自动整理' })
  if (!(await arrange.count())) {
    problems.push('缺少「自动整理」按钮')
  } else {
    await arrange.click()
    await page.waitForTimeout(1100)
  }
  const layout = await page.evaluate(() => window.__layoutState ?? [])
  const saved = layout.slice(-Number(process.env.CARD_COUNT ?? 3))
  if (saved.length < Number(process.env.CARD_COUNT ?? 3)) {
    problems.push(`自动整理未保存全部坐标：${saved.length}`)
  }
  if (saved.length) {
    const xs = saved.map((item) => item.x)
    const ys = saved.map((item) => item.y)
    const width = Math.max(...xs) - Math.min(...xs) + 254
    const height = Math.max(...ys) - Math.min(...ys) + 190
    if (height > 2600 || height / width > 1.5) {
      problems.push(`整理后仍是细长竖条：${Math.round(width)}×${Math.round(height)}`)
    }
    // 旧实现把根节点纵向堆成数千像素，fitView 后缩放会小到看不清卡片。
    const transform = await page.locator('.react-flow__viewport').first().getAttribute('style').catch(() => '')
    const zoom = Number(/scale\(([\d.]+)\)/.exec(transform ?? '')?.[1] ?? 0)
    if (zoom < 0.2) problems.push(`整理后视图未对齐，缩放过小：${zoom}`)
  }
  const calls = await page.evaluate(() => window.__calls.slice(-12))
  if (!calls.includes('save_mindmap_layout')) problems.push('整理未保存布局')
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT })

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, savedCount: saved.length, layout: saved.slice(0, 3) }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'clear') {
  await page.waitForTimeout(1400)
  // 顶栏格子数量会随工作区增加；按文案定位，别用索引（0.34.0 加「卡片盒」后索引整体错位）。
  const nav = page.locator('.app-segment')
  if (await nav.count() >= 4) {
    await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()
    await page.waitForTimeout(700)
    await page.locator('.app-segment', { hasText: '脑图' }).click()
    await page.waitForTimeout(1500)
  }
  const clearButton = page.locator('.mindmap-toolbar-actions button', { hasText: '清空卡片' })
  if (!(await clearButton.count())) {
    problems.push('缺少「清空卡片」按钮')
  } else {
    await clearButton.click()
    await page.waitForSelector('.mindmap-confirm.clear-cards', { timeout: 3000 })
    const text = await page.locator('.mindmap-confirm.clear-cards').innerText()
    for (const label of ['仅清空脑图', '彻底删除', String(process.env.CARD_COUNT ?? 3)]) {
      if (!text.includes(label)) problems.push(`清空对话框缺少内容：${label}`)
    }
    // 先验证较安全的 remove：卡片仍在，但画布与统计都清空。
    await page.locator('.mindmap-confirm.clear-cards button', { hasText: '仅清空脑图' }).click()
    await page.waitForTimeout(800)
    const nodesAfterRemove = await page.locator('.mindmap-node').count()
    const state = await page.evaluate(() => ({
      total: window.__cardState.length,
      visible: window.__cardState.filter((card) => card.surface_mindmap).length,
    }))
    if (nodesAfterRemove !== 0) problems.push(`仅清空脑图后仍有节点：${nodesAfterRemove}`)
    if (state.total < 1 || state.visible !== 0) problems.push(`仅清空脑图语义错误：${JSON.stringify(state)}`)

    // 恢复投影后刷新，再走「彻底删除」这条不可逆路径。
    await page.evaluate(() => {
      for (const card of window.__cardState) card.surface_mindmap = true
    })
    await page.locator('.mindmap-toolbar-actions button', { hasText: '刷新' }).click()
    await page.waitForTimeout(800)
    await clearButton.click()
    await page.waitForSelector('.mindmap-confirm.clear-cards', { timeout: 3000 })
    await page.locator('.mindmap-confirm.clear-cards button', { hasText: '彻底删除' }).click()
    await page.waitForTimeout(800)
    const finalNodes = await page.locator('.mindmap-node').count()
    const remaining = await page.evaluate(() => window.__cardState.length)
    if (finalNodes !== 0 || remaining !== 0) {
      problems.push(`彻底删除后仍有残留：nodes=${finalNodes}, cards=${remaining}`)
    }
  }
  const modes = await page.evaluate(() => window.__clearModes ?? [])
  if (!modes.includes('remove') || !modes.includes('delete')) {
    problems.push(`两种清空模式未都调用：${JSON.stringify(modes)}`)
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, modes }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'canvas') {
  await page.waitForTimeout(1400)
  const picker = page.locator('[data-testid="canvas-select"]').first()
  const expected = Number(process.env.CARD_COUNT ?? 3)
  if (!(await picker.count())) {
    problems.push('缺少画布选择器')
  } else {
    const initialCanvas = await picker.inputValue()
    if (initialCanvas !== 'book-canvas-b') {
      problems.push(`没有偏好时应打开本书最新的画布 book-canvas-b，实际 ${initialCanvas}`)
    }
    const initialNodes = await page.locator('.mindmap-node').count()
    if (initialNodes !== 1) {
      problems.push(`本书最新画布应只有 1 张卡片，实际 ${initialNodes}`)
    }
    const options = await picker.locator('option').allTextContents()
    if (options.length < 3) problems.push(`画布下拉选项不足：${JSON.stringify(options)}`)

    // 画布常驻红线：切换画布不允许卸载并重建 React Flow。
    await page.evaluate(() => {
      document.querySelector('.react-flow')?.setAttribute('data-canvas-probe', 'kept')
    })
    await picker.selectOption('doc-canvas')
    await page.waitForTimeout(1100)
    const marksOnA = await page.evaluate(() => document.querySelectorAll('.pdf-annotation').length)
    if (marksOnA !== 1) problems.push(`切到含 c1 的画布后标注应显示 1 条，实际 ${marksOnA}`)
    const nodesOnA = await page.locator('.mindmap-node').count()
    if (nodesOnA !== 2) problems.push(`本书脑图 A 应只有 2 张卡片，实际 ${nodesOnA}`)
    const probe = await page.locator('.react-flow').first().getAttribute('data-canvas-probe').catch(() => null)
    if (probe !== 'kept') problems.push('切换画布时 React Flow 被卸载重建')

    await picker.selectOption('book-canvas-b')
    await page.waitForTimeout(900)
    const marksOnB = await page.evaluate(() => document.querySelectorAll('.pdf-annotation').length)
    if (marksOnB !== 0) problems.push(`切到不含 c1 的画布后标注应隐藏，实际 ${marksOnB}`)
    const nodesOnB = await page.locator('.mindmap-node').count()
    if (nodesOnB !== 1) problems.push(`本书脑图 B 应只有 1 张卡片，实际 ${nodesOnB}`)
    await picker.selectOption('main')
    await page.waitForTimeout(900)
    const marksBack = await page.evaluate(() => document.querySelectorAll('.pdf-annotation').length)
    if (marksBack !== 1) problems.push(`切回默认画布后标注应恢复，实际 ${marksBack}`)
    const nodesBack = await page.locator('.mindmap-node').count()
    if (nodesBack !== expected) problems.push(`切回默认画布后节点数异常：${nodesBack}`)

    // 新建（默认绑定本书）→ 重命名 → 删除，验证 CRUD 与回落。
    await page.locator('[data-testid="canvas-create"]').first().click()
    await page.waitForSelector('[data-testid="canvas-name"]')
    await page.locator('[data-testid="canvas-name"]').fill('回归专用画布')
    const bind = page.locator('[data-testid="canvas-bind"]')
    if (!(await bind.count())) problems.push('缺少「绑定到当前这本书」选项')
    else if (!(await bind.isChecked())) problems.push('文档工作台新建画布时未默认绑定本书')
    await page.locator('[data-testid="canvas-submit"]').click()
    await page.waitForTimeout(1100)
    const created = await page.evaluate(() => (window.__canvasOps ?? []).filter((op) => op.kind === 'create'))
    if (created.length !== 1 || created[0].document_id !== 'doc1') {
      problems.push(`新建画布未绑定文档：${JSON.stringify(created)}`)
    }
    const activeId = await picker.inputValue()
    if (activeId === 'main') problems.push('新建画布后没有自动切换')
    const emptyNodes = await page.locator('.mindmap-node').count()
    if (emptyNodes !== 0) problems.push(`新建画布应为空，实际 ${emptyNodes} 个节点`)

    await page.locator('[data-testid="canvas-rename"]').first().click()
    await page.waitForSelector('[data-testid="canvas-name"]')
    await page.locator('[data-testid="canvas-name"]').fill('回归专用画布（改名）')
    await page.locator('[data-testid="canvas-submit"]').click()
    await page.waitForTimeout(700)
    const renamed = await page.evaluate(() => (window.__canvasOps ?? []).filter((op) => op.kind === 'rename'))
    if (renamed.length !== 1 || renamed[0].name !== '回归专用画布（改名）') {
      problems.push(`重命名未生效：${JSON.stringify(renamed)}`)
    }

    await page.locator('[data-testid="canvas-delete"]').first().click()
    await page.waitForSelector('[data-testid="canvas-submit"]')
    await page.locator('[data-testid="canvas-submit"]').click()
    await page.waitForTimeout(1100)
    const deleted = await page.evaluate(() => (window.__canvasOps ?? []).filter((op) => op.kind === 'delete'))
    if (deleted.length !== 1) problems.push('删除画布未调用后端')
    const finalId = await picker.inputValue()
    if (finalId !== 'main') problems.push(`删除当前画布后未回落到 main：${finalId}`)
    const finalNodes = await page.locator('.mindmap-node').count()
    if (finalNodes !== expected) problems.push(`删除画布后默认画布卡片未恢复：${finalNodes}`)
  }
  const ops = await page.evaluate(() => window.__canvasOps ?? [])
  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, ops }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'anki') {
  await page.waitForTimeout(1400)
  const picker = page.locator('[data-testid="canvas-select"]').first()
  // 先切到本书画布 A，验证导入只影响当前画布。
  await picker.selectOption('doc-canvas')
  await page.waitForTimeout(900)
  const beforeA = await page.locator('.mindmap-node').count()
  const open = page.locator('[data-testid="anki-open"]').first()
  if (!(await open.count())) {
    problems.push('缺少导入 Anki 入口')
  } else {
    await open.click()
    await page.waitForSelector('.anki-dialog')
    await page.locator('[data-testid="anki-pick"]').click()
    await page.waitForSelector('[data-testid="anki-summary"]')
    const total = await page.locator('[data-testid="anki-total"]').innerText()
    if (!total.includes('3')) problems.push(`预览卡数异常：${total}`)
    const decks = await page.locator('[data-testid="anki-deck"]').count()
    if (decks !== 2) problems.push(`牌组数异常：${decks}`)
    await page.locator('[data-testid="anki-deck"]').nth(1).locator('input').uncheck()
    const foot = await page.locator('.anki-dialog-foot').innerText()
    if (!foot.includes('2 张卡片')) problems.push(`勾选后导入数量未更新：${foot.slice(0, 80)}`)
    await page.locator('.anki-decks-head button', { hasText: '全选' }).click()
    await page.locator('[data-testid="anki-import"]').click()
    await page.waitForTimeout(1600)
    const inputs = await page.evaluate(() => window.__ankiImportInputs ?? [])
    if (inputs.length !== 1 || inputs[0].canvas_id !== 'doc-canvas') {
      problems.push(`导入目标画布错误：${JSON.stringify(inputs)}`)
    }
    const afterA = await page.locator('.mindmap-node').count()
    if (afterA <= beforeA) problems.push(`导入后画布 A 节点没有增加：${beforeA} → ${afterA}`)
    const notice = await page.locator('.mindmap-notice').innerText().catch(() => '')
    if (!notice.includes('已导入')) problems.push(`缺少导入结果提示：${notice.slice(0, 80)}`)

    await picker.selectOption('main')
    await page.waitForTimeout(900)
    const titles = await page.locator('.mindmap-node').allInnerTexts()
    if (titles.some((text) => text.includes('什么是信息熵'))) problems.push('Anki 卡片串到了默认画布')
    const membership = await page.evaluate(() => window.__layoutMembership ?? {})
    if ((membership.main ?? []).some((id) => id.startsWith('anki-'))) {
      problems.push('默认画布成员被 Anki 导入污染')
    }
    if (!(membership['doc-canvas'] ?? []).includes('anki-q1')) {
      problems.push('目标画布未登记新导入的卡片')
    }
  }
  const membership = await page.evaluate(() => window.__layoutMembership ?? {})
  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, membership }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'card-actions') {
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    window.__sourceEvents = []
    window.addEventListener('pdfnote:open-source', (event) => {
      window.__sourceEvents.push(event.detail)
    })
  })

  const pageTag = page.locator('.mindmap-node-page').first()
  if (!(await pageTag.count())) {
    problems.push('带来源的卡片缺少页码标签')
  } else {
    const label = await pageTag.innerText()
    if (!label.includes('P1')) problems.push(`页码标签内容异常：${label}`)
    await pageTag.click()
    await page.waitForTimeout(500)
  }
  const events = await page.evaluate(() => window.__sourceEvents ?? [])
  if (!events.some((item) => item?.documentId === 'doc1' && item?.page === 1)) {
    problems.push('点击页码标签没有派发跳页事件')
  }

  const explain = page.locator('.mindmap-explain-action').first()
  if (!(await explain.count())) {
    problems.push('有 Q 的卡片缺少 AI 解析入口')
  } else {
    await explain.click()
    await page.waitForTimeout(1000)
  }
  const calls = await page.evaluate(() => window.__calls.slice(-20))
  if (!calls.includes('explain_card')) problems.push('AI 解析未调用模型命令')
  if (!calls.includes('update_card_content')) problems.push('AI 解析结果未写回卡片')
  const note = await page.evaluate(() => window.__cardState?.[0]?.user_note ?? '')
  if (!note.includes('AI 解析')) problems.push('AI 解析结果未写入笔记')

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, events, calls: calls.slice(-8), note: note.slice(0, 80) }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'note-expand') {
  await page.waitForTimeout(1500)
  const node = page.locator('.mindmap-node').first()
  const noteField = node.locator('.mindmap-field[data-field="note"]')
  const noteText = noteField.locator('.mindmap-field-text')
  if (!(await noteField.count())) problems.push('卡片缺少笔记字段')

  const explain = node.locator('.mindmap-explain-action')
  if (!(await explain.count())) {
    problems.push('卡片缺少 AI 解析入口')
  } else {
    await explain.click()
    await page.waitForTimeout(1200)
  }

  // AI 解析写回后必须自动展开，不能仍停在 3 行截断。
  const fieldClass = (await noteField.getAttribute('class')) ?? ''
  if (!fieldClass.includes('is-open')) problems.push('AI 解析写回后笔记没有自动展开')

  const metrics = await noteText.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      lineClamp: style.webkitLineClamp,
      overflowY: style.overflowY,
      maxHeight: style.maxHeight,
      client: element.clientHeight,
      scroll: element.scrollHeight,
      chars: element.innerText.length,
    }
  })
  if (!['none', 'unset', ''].includes(metrics.lineClamp)) {
    problems.push(`展开后仍被行数截断：${metrics.lineClamp}`)
  }
  if (metrics.overflowY !== 'auto') problems.push(`展开后没有纵向滚动条：${metrics.overflowY}`)
  if (metrics.scroll <= metrics.client + 8) problems.push('AI 解析内容不够长，未复现滚动场景')
  if (metrics.chars < 400) problems.push(`笔记正文没有完整渲染：${metrics.chars} 字`)
  const zIndex = await node.evaluate((element) => {
    const wrapper = element.closest('.react-flow__node')
    return wrapper ? Number.parseInt(getComputedStyle(wrapper).zIndex, 10) || 0 : 0
  })
  if (zIndex < 20) problems.push(`展开的卡片没有浮到相邻节点上方：z-index=${zIndex}`)

  if (process.env.SHOT) {
    await node.screenshot({ path: '/tmp/pdfnote-note-expand.png' })
  }

  // 滚轮应该滚笔记，不能平移 / 缩放画布。
  const viewport = page.locator('.react-flow__viewport')
  const beforeWheel = await viewport.getAttribute('style')
  const box = await noteText.boundingBox()
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 60))
    await page.mouse.wheel(0, 200)
    await page.waitForTimeout(320)
  } else {
    problems.push('展开的笔记没有可交互区域')
  }
  const scrollTop = await noteText.evaluate((element) => element.scrollTop)
  const afterWheel = await viewport.getAttribute('style')
  if (scrollTop <= 0) problems.push('滚轮没有滚动笔记正文')
  if (beforeWheel !== afterWheel) problems.push('滚动笔记时画布被平移')

  // 收起 → 点击正文再次展开。
  await noteField.locator('button.mindmap-field-label').click()
  await page.waitForTimeout(250)
  if (!((await noteText.getAttribute('class')) ?? '').includes('is-clamped')) {
    problems.push('点击收起后没有恢复折叠')
  }
  await noteText.click()
  await page.waitForTimeout(250)
  if (!((await noteText.getAttribute('class')) ?? '').includes('is-open')) {
    problems.push('点击笔记正文没有展开全文')
  }

  // 大纲视图也要能看到并展开笔记（旧版只显示两行摘录）。
  const outlineButton = page.getByRole('button', { name: /大纲/ }).first()
  if (await outlineButton.count()) {
    await outlineButton.click()
    await page.waitForTimeout(450)
    const outlineNote = page
      .locator('.mindmap-outline-body .mindmap-field[data-field="note"] .mindmap-field-text')
      .first()
    if (!(await outlineNote.count())) {
      problems.push('大纲视图没有显示卡片笔记')
    } else {
      if (!((await outlineNote.getAttribute('class')) ?? '').includes('is-clamped')) {
        problems.push('大纲笔记没有折叠提示')
      }
      await outlineNote.click()
      await page.waitForTimeout(250)
      if (!((await outlineNote.getAttribute('class')) ?? '').includes('is-open')) {
        problems.push('大纲笔记点击后没有展开')
      }
    }
  }

  if (await page.locator('.app-crash').count()) problems.push('展开笔记触发了 React 更新循环')

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, metrics, scrollTop, viewportStable: beforeWheel === afterWheel }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'outline-back') {
  await page.waitForTimeout(1200)
  // 独立脑图视图（非嵌入，fitView 生效）才可能复现；刷新后文档关闭，顶栏「脑图」可直接进入。
  if (process.env.STANDALONE !== '0') {
    const topButtons = page.locator('.app-segment')
    const topCount = await topButtons.count()
    if (topCount >= 4) {
      await page.locator('.app-segment').filter({ hasText: '资料库' }).first().click()   // 关闭当前文档
      await page.waitForTimeout(800)
      await page.locator('.app-segment', { hasText: '脑图' }).click()     // 进入独立视图
      await page.waitForTimeout(1600)
    } else {
      problems.push(`顶栏按钮数量异常：${topCount}`)
    }
  }
  const workspaceCount = await page.locator('.mindmap-workspace').count()
  const standalone = await page.locator('.mindmap-workspace.is-embedded').count() === 0
  if (!workspaceCount) {
    const bodyText = (await page.locator('body').innerText()).slice(0, 300)
    problems.push(`没有进入脑图视图：${bodyText}`)
  }
  const nodesBefore = await page.locator('.mindmap-node').count()
  // 给画布 DOM 打标记：若大纲切换把 React Flow 卸载重建，标记会消失。
  await page.evaluate(() => {
    const flow = document.querySelector('.react-flow')
    if (flow) flow.dataset.persistenceProbe = 'kept'
  })
  await page.getByRole('button', { name: /大纲/ }).first().click()
  await page.waitForTimeout(600)
  const flowInOutline = await page.locator('.react-flow[data-persistence-probe="kept"]').count()
  if (!flowInOutline) problems.push('切到大纲时画布被卸载')
  await page.getByRole('button', { name: /返回画布|画布/ }).first().click()
  await page.waitForTimeout(1200)
  const flowAfter = await page.locator('.react-flow[data-persistence-probe="kept"]').count()
  if (!flowAfter) problems.push('切回画布时 React Flow 被重建')
  const nodesAfter = await page.locator('.mindmap-node').count()
  const viewport = await page.locator('.react-flow__viewport').getAttribute('style')
  const nodeBox = await page.locator('.mindmap-node').first().boundingBox().catch(() => null)
  const paneBox = await page.locator('.react-flow').first().boundingBox().catch(() => null)
  const visible = Boolean(
    nodeBox && paneBox
    && nodeBox.x < paneBox.x + paneBox.width && nodeBox.x + nodeBox.width > paneBox.x
    && nodeBox.y < paneBox.y + paneBox.height && nodeBox.y + nodeBox.height > paneBox.y
  )
  if (nodesAfter === 0) problems.push('切回画布后节点消失')
  if (!visible) problems.push('切回画布后节点不在可视区域')

  // 滚轮缩小一次，看看是否仍不可见（判断是 viewport 还是渲染问题）
  if (paneBox) {
    await page.mouse.move(paneBox.x + paneBox.width / 2, paneBox.y + paneBox.height / 2)
    await page.mouse.wheel(0, -200)
    await page.waitForTimeout(500)
  }
  const viewportAfterZoom = await page.locator('.react-flow__viewport').getAttribute('style')
  const nodeBoxAfterZoom = await page.locator('.mindmap-node').first().boundingBox().catch(() => null)

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, standalone, nodesBefore, nodesAfter, viewport, viewportAfterZoom, nodeBox, paneBox, visible, nodeBoxAfterZoom }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'depth') {
  const openDigest = async () => {
    await page.waitForTimeout(1200)
    const topButton = page.locator('.pdf-digest-toggle')
    const dockButton = page.locator('.pdf-dock button[title="更多：缩放与跳页"]')
    if (await topButton.count()) {
      await topButton.click()
    } else if (await dockButton.count()) {
      await dockButton.click()
      await page.locator('.pdf-dock-menu-wide', { hasText: 'AI 拆书' }).click()
    } else {
      problems.push('缺少 AI 拆书入口')
    }
    await page.waitForSelector('.digest-dialog', { timeout: 5000 })
  }

  await openDigest()
  const select = page.locator('[data-testid="digest-depth"]')
  if (!(await select.count())) {
    problems.push('缺少拆分层级选择器')
  } else {
    const initial = await select.inputValue()
    if (initial !== '2') problems.push(`默认拆分层级应为 2，实际 ${initial}`)
    await select.selectOption('4')
    await page.waitForTimeout(200)
    const meta = await page.locator('.digest-meta').innerText()
    if (!meta.includes('目标 4 层')) problems.push('切换层级后元信息未更新')
    const stored = await page.evaluate(() => localStorage.getItem('pdfnote.digest.depth'))
    if (stored !== '4') problems.push('拆分层级没有持久化')

    // 刷新页面，验证读者设置被记住，且不带旧骨架。
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.app-shell', { timeout: 10000 })
    await page.waitForTimeout(600)
    const docCard = page.locator('.document-card').first()
    if (await docCard.count()) await docCard.click()
    await page.waitForTimeout(3000)
    await openDigest()
    const remembered = await page.locator('[data-testid="digest-depth"]').inputValue()
    if (remembered !== '4') problems.push(`刷新后拆分层级丢失：${remembered}`)
    if (await page.locator('.digest-outline').count()) problems.push('刷新后仍显示旧骨架')

    await page.locator('.digest-dialog footer button', { hasText: '开始分析' }).click()
    await page.waitForTimeout(1200)
    await page.locator('.digest-dialog footer button', { hasText: '汇总骨架' }).click()
    await page.waitForSelector('.digest-outline', { timeout: 5000 })
    const depthSent = await page.evaluate(() => window.__synthesizeDepth)
    if (depthSent !== 4) problems.push(`汇总命令未收到 4 层：${depthSent}`)
    const chunkDepth = await page.evaluate(() => window.__chunkDepth ?? null)
    if (chunkDepth !== 4) problems.push(`阶段一未收到 4 层：${chunkDepth}`)
    if (!(await page.locator('.digest-outline li[data-depth="3"]').count())) problems.push('4 层骨架没有渲染到第 4 层')
    if (await page.locator('.digest-outline li[data-depth="4"]').count()) problems.push('4 层骨架出现了第 5 层')
    const head = await page.locator('.digest-outline-head').innerText()
    if (!head.includes('4 节点') || !head.includes('4 层 / 目标 4 层')) problems.push(`骨架统计不对：${head}`)

    await page.locator('.digest-dialog footer button', { hasText: '写入脑图' }).click()
    await page.waitForTimeout(800)
    const applied = await page.locator('.digest-dialog').innerText()
    if (!applied.includes('4 张卡片')) problems.push('4 层骨架写入数量不对')

    // 改成 2 层：旧骨架必须失效，命令参数也要跟着变。
    await page.locator('[data-testid="digest-depth"]').selectOption('2')
    await page.waitForTimeout(150)
    if (await page.locator('.digest-outline').count()) problems.push('切换层级后没有清掉旧骨架')
    const applyButton = page.locator('.digest-dialog footer button', { hasText: '写入脑图' })
    if (!(await applyButton.isDisabled())) problems.push('没有骨架时「写入脑图」应禁用')
    await page.locator('.digest-dialog footer button', { hasText: '汇总骨架' }).click()
    await page.waitForSelector('.digest-outline', { timeout: 5000 })
    const shallowSent = await page.evaluate(() => window.__synthesizeDepth)
    if (shallowSent !== 2) problems.push(`改回 2 层后命令仍收到 ${shallowSent}`)
    if (await page.locator('.digest-outline li[data-depth="2"]').count()) problems.push('2 层骨架出现了第 3 层')
  }

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'digest') {
  await page.waitForTimeout(1200)
  const topButton = page.locator('.pdf-digest-toggle')
  const dockButton = page.locator('.pdf-dock button[title="更多：缩放与跳页"]')
  if (await topButton.count()) {
    await topButton.click()
  } else if (await dockButton.count()) {
    await dockButton.click()
    await page.locator('.pdf-dock-menu-wide', { hasText: 'AI 拆书' }).click()
  } else {
    problems.push('缺少 AI 拆书入口')
  }
  if (await page.locator('.digest-dialog').count()) {

    await page.locator('.digest-dialog footer button', { hasText: '开始分析' }).click()
    await page.waitForTimeout(1200)
    const progressText = await page.locator('.digest-dialog').innerText()
    if (!progressText.includes('已完成')) problems.push('分块分析未完成')

    await page.locator('.digest-dialog footer button', { hasText: '汇总骨架' }).click()
    await page.waitForSelector('.digest-outline', { timeout: 5000 })
    const treeText = await page.locator('.digest-outline').innerText()
    if (!treeText.includes('背景')) problems.push('骨架预览没有内容')

    await page.locator('.digest-dialog footer button', { hasText: '写入脑图' }).click()
    await page.waitForTimeout(800)
    const applied = await page.locator('.digest-dialog').innerText()
    if (!applied.includes('2 张卡片')) problems.push('写入脑图未给出结果')
  }
  const calls = await page.evaluate(() => window.__calls.slice(-12))
  for (const expected of ['analyze_book_chunk', 'synthesize_book', 'apply_book_outline']) {
    if (!calls.includes(expected)) problems.push(`缺少命令调用：${expected}`)
  }
  const noteCount = await page.evaluate(() => window.__digestNotes?.length ?? 0)
  if (noteCount < 1) problems.push('分块笔记没有落库')

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, noteCount, calls }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'notes') {
  await page.waitForTimeout(1200)
  // 资料库直接打开 PDF 不走粗读精读流程：阶段条不该出现。
  const passBars = await page.locator('[data-pass-bar]').count()
  if (passBars !== 0) problems.push(`资料库视图不该显示粗读阶段条：${passBars}`)
  const pageBox = await page.locator('.pdf-page').first().boundingBox()
  if (!pageBox) {
    problems.push('PDF 页面不可见')
  } else {
    await page.mouse.click(pageBox.x + pageBox.width * 0.4, pageBox.y + pageBox.height * 0.35, { button: 'right' })
    await page.waitForSelector('.context-menu', { timeout: 3000 })
    const addNote = page.locator('.context-menu-item', { hasText: '在此页添加留白' }).first()
    if (!(await addNote.count())) problems.push('右键菜单缺少「添加留白」')
    else {
      await addNote.click()
      await page.waitForSelector('.pdf-note', { timeout: 3000 })
    }
  }
  const noteCount = await page.locator('.pdf-note').count()
  if (noteCount !== 1) problems.push(`留白数量异常：${noteCount}`)

  const textarea = page.locator('.pdf-note textarea')
  if (await textarea.count()) {
    await textarea.fill('页边草稿：熵的单位是 bit')
    await page.locator('.pdf-note header').click()
    await page.waitForTimeout(500)
  }
  const saved = await page.evaluate(() => window.__noteState?.[0]?.content ?? '')
  if (!saved.includes('bit')) problems.push(`留白未保存：${saved}`)

  // 留白嵌入页面：页面整体加宽，正文区宽度不变，便签排进右侧带子。
  // 嵌入视图没有工具栏，走页面右键菜单切换排法。
  const toggleNoteLayout = async () => {
    const box = await page.locator('.pdf-page').first().boundingBox()
    if (!box) {
      problems.push('PDF 页面不可见，无法切换留白排法')
      return
    }
    await page.mouse.click(box.x + 40, box.y + 40, { button: 'right' })
    await page.waitForSelector('.context-menu', { timeout: 3000 })
    const item = page.locator('.context-menu-item').filter({ hasText: /留白嵌入页面|留白改回页边浮层/ }).first()
    if (!(await item.count())) {
      problems.push('右键菜单缺少留白排法入口')
      return
    }
    await item.click()
    await page.waitForTimeout(500)
  }
  await toggleNoteLayout()
  const gutter = await page.evaluate(() => {
    const page = document.querySelector('.pdf-page')
    const surface = page?.querySelector('.pdf-surface')
    const aside = page?.querySelector('[data-testid="note-gutter"]')
    const rect = (element) => (element ? Math.round(element.getBoundingClientRect().width) : 0)
    const height = (element) => (element ? Math.round(element.getBoundingClientRect().height) : 0)
    return {
      layout: page?.getAttribute('data-note-layout') ?? '',
      pageWidth: rect(page),
      surfaceWidth: rect(surface),
      pageHeight: height(page),
      surfaceHeight: height(surface),
      asideWidth: rect(aside),
      notesInGutter: aside?.querySelectorAll('.pdf-note').length ?? 0,
      overlayNotes: page?.querySelectorAll('.pdf-note-layer .pdf-note').length ?? 0,
      stored: localStorage.getItem('pdfnote.pdf.noteLayout'),
    }
  })
  if (gutter.layout !== 'gutter') problems.push(`留白带没有生效：${gutter.layout}`)
  if (gutter.stored !== 'gutter') problems.push(`留白排法没有记住：${gutter.stored}`)
  if (gutter.notesInGutter !== 1) problems.push(`留白带里没有便签：${gutter.notesInGutter}`)
  if (gutter.overlayNotes !== 0) problems.push(`留白带模式下不该再有浮层便签：${gutter.overlayNotes}`)
  if (Math.abs(gutter.pageWidth - gutter.surfaceWidth) > 2) {
    problems.push(`正文宽度不该被撑开：${gutter.pageWidth} / ${gutter.surfaceWidth}`)
  }
  if (gutter.pageHeight <= gutter.surfaceHeight) {
    problems.push(`留白没有让纸面变长：${gutter.pageHeight} / ${gutter.surfaceHeight}`)
  }
  const gutterSaved = await page.evaluate(() => window.__noteState?.[0]?.content ?? '')
  if (!gutterSaved.includes('bit')) problems.push(`切到留白带后内容丢了：${gutterSaved}`)

  // 切回页边浮层：aside 消失，便签回浮层。
  await toggleNoteLayout()
  const backToOverlay = await page.evaluate(() => ({
    layout: document.querySelector('.pdf-page')?.getAttribute('data-note-layout') ?? '',
    aside: document.querySelectorAll('[data-testid="note-gutter"]').length,
    overlay: document.querySelectorAll('.pdf-note-layer .pdf-note').length,
  }))
  if (backToOverlay.layout !== 'overlay') problems.push(`没有切回浮层：${backToOverlay.layout}`)
  if (backToOverlay.aside !== 0) problems.push('切回浮层后留白带仍在')
  if (backToOverlay.overlay !== 1) problems.push(`切回浮层后便签数量不对：${backToOverlay.overlay}`)

  await page.locator('.pdf-note header button[aria-label="折叠留白"]').click()
  await page.waitForTimeout(500)
  const collapsed = await page.locator('.pdf-note.is-collapsed').count()
  if (!collapsed) problems.push('留白折叠未生效')

  await page.locator('.pdf-note-dot').click()
  await page.waitForTimeout(300)
  await page.locator('.pdf-note header button[aria-label="删除留白"]').click()
  await page.waitForTimeout(500)
  const remaining = await page.locator('.pdf-note').count()
  if (remaining !== 0) problems.push(`删除留白后仍显示：${remaining}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, passBars, noteCount, saved, gutter, backToOverlay, collapsed, remaining }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'context') {
  // 右键节点 → 折叠子节点，验证菜单动作真的改变了画布。
  const before = await page.locator('.mindmap-node').count()
  const target = page.locator('.mindmap-node').first()
  const targetBox = await target.boundingBox()
  if (!targetBox) {
    problems.push('右键目标节点不可见')
  } else {
    await page.mouse.click(targetBox.x + targetBox.width / 2, targetBox.y + 16, { button: 'right' })
    await page.waitForSelector('.context-menu', { timeout: 3000 })
    const toggleItem = page.locator('.context-menu-item', { hasText: '折叠子节点' }).first()
    if (!(await toggleItem.count())) {
      problems.push('右键菜单缺少折叠项')
    } else {
      const disabled = await toggleItem.getAttribute('aria-disabled')
      if (disabled === 'true') problems.push('折叠项处于禁用状态')
      await toggleItem.click()
      await page.waitForTimeout(900)
      const after = await page.locator('.mindmap-node').count()
      const calls = await page.evaluate(() => window.__calls.slice(-12))
      const state = await page.evaluate(() => window.__cardState.find((card) => card.id === 'c1')?.collapsed)
      const toggleText = await page.locator('.mindmap-collapse').first().innerText().catch(() => '?')
      if (!(after < before)) problems.push(`右键折叠未生效：${before} → ${after}；calls=${calls.join(',')}；mock.collapsed=${state}；按钮=${toggleText}`)
    }
  }
  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'stale') {
  // 后端标注已不存在（缓存过期）：删除应自愈，而不是报“删除失败”。
  await page.waitForTimeout(1200)
  const before = await page.locator('.pdf-annotation').count()
  const rect = page.locator('.pdf-annotation rect').first()
  const rectBox = await rect.boundingBox()
  if (!rectBox) {
    problems.push('标注未渲染')
  } else {
    await page.mouse.click(rectBox.x + rectBox.width / 2, rectBox.y + rectBox.height / 2, { button: 'right' })
    await page.waitForSelector('.context-menu', { timeout: 3000 })
    await page.locator('.context-menu-item', { hasText: '删除标注' }).first().click()
    await page.waitForSelector('.pdf-modal', { timeout: 3000 })
    await page.getByRole('button', { name: '保留卡片，仅删标注' }).click()
    await page.waitForTimeout(900)
  }
  const after = await page.locator('.pdf-annotation').count()
  const text = await page.locator('body').innerText()
  if (text.includes('删除失败')) problems.push('仍然显示删除失败')
  if (!text.includes('已在其他视图被删除')) problems.push('未给出自愈提示')
  if (after !== 0) problems.push(`幽灵标注未移除：${before} → ${after}`)

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, before, after }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

if (STEP === 'cascade') {
  // 脑图彻底删卡后，PDF 上的标注必须立刻消失（不能留下点不掉的幽灵图层）。
  await page.waitForTimeout(1200)
  const before = await page.locator('.pdf-annotation').count()
  const target = page.locator('.mindmap-node').first()
  const targetBox = await target.boundingBox()
  if (!targetBox) {
    problems.push('脑图节点不可见')
  } else {
    await page.mouse.click(targetBox.x + targetBox.width / 2, targetBox.y + 16, { button: 'right' })
    await page.waitForSelector('.context-menu', { timeout: 3000 })
    await page.locator('.context-menu-item', { hasText: '彻底删除卡片' }).first().click()
    await page.waitForSelector('.mindmap-confirm', { timeout: 3000 })
    await page.getByRole('button', { name: /确认彻底删除/ }).click()
    await page.waitForTimeout(1500)
  }
  const after = await page.locator('.pdf-annotation').count()
  const bodyText = await page.locator('body').innerText()
  if (before === 0) problems.push('初始标注未渲染，无法验证联动')
  if (after !== 0) problems.push(`删卡后 PDF 标注未清除：${before} → ${after}`)
  if (!bodyText.includes('已同步移除')) problems.push('未提示标注已同步移除')

  await browser.close()
  console.log(JSON.stringify({ problems, step: STEP, before, after }, null, 2))
  process.exit(problems.length ? 1 : 0)
}

// 折叠/展开：节点尺寸大幅变化，最容易触发测量回写循环。
const collapse = STEP === 'outline' ? page.locator('.mindmap-collapse--disabled') : page.locator('.mindmap-collapse').first()
if (await collapse.count()) {
  await collapse.click()
  await page.waitForTimeout(500)
  const expand = page.locator('.mindmap-node').first().locator('.mindmap-collapse')
  if (await expand.count()) {
    await expand.click()
    await page.waitForTimeout(500)
  }
}

// 大纲模式往返
const outlineButton = STEP === 'collapse' ? page.locator('.never-match') : page.getByRole('button', { name: /大纲/ }).first()
if (await outlineButton.count()) {
  await outlineButton.click()
  await page.waitForTimeout(400)
  const back = page.getByRole('button', { name: /返回画布|画布/ }).first()
  if (await back.count()) {
    await back.click()
    await page.waitForTimeout(600)
  }
}

// 选择功能必须仍然生效（回调已改为下一帧合并）。
const selectNode = page.locator('.mindmap-node').first()
await selectNode.click()
await page.waitForTimeout(200)
const selectedCount = await page.locator('.mindmap-node.is-selected').count()
if (selectedCount < 1) problems.push('点击节点后未进入选中态')

await page.locator('.mindmap-node').nth(1).click({ modifiers: ['Meta'] })
await page.waitForTimeout(250)
const selectedMulti = await page.locator('.mindmap-node.is-selected').count()
if (selectedMulti < 2) problems.push(`多选失效：selected=${selectedMulti}`)

const nodesAgain = await page.locator('.mindmap-node').count()

await browser.close()
console.log(JSON.stringify({ problems, crash, nodes, nodesAgain, pages, study, bodyText }, null, 2))
if (problems.length || crash) process.exitCode = 1
