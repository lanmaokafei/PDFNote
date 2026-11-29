import { listDocuments, listNotebooks, pageIndexStats } from '../../services/pdfnote'
import type { Document, Notebook } from '../../domain/card'
import { buildLibraryIndex, type LibraryIndexProgress, type LibraryIndexSummary } from './libraryIndex'
import { indexNotebooks, type NotebookIndexProgress, type NotebookIndexSummary } from '../notebook/notebookIndex'

/**
 * 全库索引任务（App 级单例）。
 *
 * 放在模块里而不是弹窗 state：弹窗关掉以后任务要继续跑，
 * 重新打开时还能接着看进度。退出 App 才会中断（已索引的页会保留，下次增量续跑）。
 */
export type IndexJobStatus = 'idle' | 'running' | 'done' | 'cancelled'

export interface IndexJobState {
  status: IndexJobStatus
  withOcr: boolean
  progress: LibraryIndexProgress | null
  notebookProgress: NotebookIndexProgress | null
  summary: LibraryIndexSummary | null
  notebookSummary: NotebookIndexSummary | null
  error: string
  documents: number
  notebooks: number
}

const INITIAL: IndexJobState = {
  status: 'idle',
  withOcr: true,
  progress: null,
  notebookProgress: null,
  summary: null,
  notebookSummary: null,
  error: '',
  documents: 0,
  notebooks: 0,
}

let state: IndexJobState = INITIAL
const listeners = new Set<() => void>()
let controller: AbortController | null = null

function emit(): void {
  for (const listener of listeners) listener()
}

function update(patch: Partial<IndexJobState>): void {
  state = { ...state, ...patch }
  emit()
}

export function subscribeIndexJob(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getIndexJobState(): IndexJobState {
  return state
}

export function cancelIndexJob(): void {
  controller?.abort()
}

export async function startIndexJob(options: { withOcr: boolean }): Promise<void> {
  if (state.status === 'running') return
  controller = new AbortController()
  const { signal } = controller
  update({
    status: 'running',
    withOcr: options.withOcr,
    progress: null,
    notebookProgress: null,
    summary: null,
    notebookSummary: null,
    error: '',
  })
  try {
    const [documents, notebooks]: [Document[], Notebook[]] = await Promise.all([
      listDocuments(),
      listNotebooks(),
    ])
    update({ documents: documents.length, notebooks: notebooks.length })
    const summary = await buildLibraryIndex(documents, {
      ocr: options.withOcr,
      signal,
      onProgress: (progress) => update({ progress }),
    })
    update({ summary })
    if (options.withOcr && !summary.cancelled && notebooks.length > 0) {
      const notebookSummary = await indexNotebooks(notebooks, {
        signal,
        onProgress: (notebookProgress) => update({ notebookProgress }),
      })
      update({ notebookSummary })
    }
    const final = state
    update({ status: summary.cancelled || final.notebookSummary?.cancelled ? 'cancelled' : 'done' })
    window.dispatchEvent(new CustomEvent('pdfnote:index-job-finished', {
      detail: { summary: final.summary, notebookSummary: final.notebookSummary },
    }))
  } catch (reason) {
    update({ status: 'idle', error: reason instanceof Error ? reason.message : String(reason) })
  } finally {
    controller = null
    // 完成 / 取消后把统计刷新一遍，按钮与弹窗都能立刻看到新数字。
    void pageIndexStats().then((stats) => window.dispatchEvent(
      new CustomEvent('pdfnote:index-stats-changed', { detail: stats }),
    )).catch(() => undefined)
  }
}
