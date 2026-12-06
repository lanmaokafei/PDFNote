import { useEffect, useState, useSyncExternalStore } from 'react'
import { Database, X } from 'lucide-react'
import {
  cleanupOrphanIndex,
  listDocuments,
  listNotebooks,
  pageIndexStats,
  type PageIndexStats,
} from '../../services/pdfnote'
import type { Document, Notebook } from '../../domain/card'
import {
  cancelIndexJob,
  getIndexJobState,
  startIndexJob,
  subscribeIndexJob,
} from './indexJob'
import './SearchIndexDialog.css'

interface SearchIndexDialogProps {
  onClose: () => void
}

function formatIndexBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * 全库搜索索引：先把每本文档的文本层抽一遍，可选把扫描页也 OCR 掉。
 * OCR 是逐页跑 Apple Vision，速度按页算，所以给了进度、取消和「只做文本层」的开关。
 */
export function SearchIndexDialog({ onClose }: SearchIndexDialogProps) {
  const [documents, setDocuments] = useState<Document[]>([])
  const [notebooks, setNotebooks] = useState<Notebook[]>([])
  const [stats, setStats] = useState<PageIndexStats | null>(null)
  const [withOcr, setWithOcr] = useState(true)
  const [error, setError] = useState('')
  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [cleanupNotice, setCleanupNotice] = useState('')
  const job = useSyncExternalStore(subscribeIndexJob, getIndexJobState)
  const running = job.status === 'running'
  const progress = job.progress
  const notebookProgress = job.notebookProgress
  const summary = job.summary
  const notebookSummary = job.notebookSummary

  useEffect(() => {
    void (async () => {
      try {
        const [list, current, books] = await Promise.all([listDocuments(), pageIndexStats(), listNotebooks()])
        setDocuments(list)
        setStats(current)
        setNotebooks(books)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    })()
  }, [])

  useEffect(() => {
    if (job.status === 'done' || job.status === 'cancelled') {
      void pageIndexStats().then(setStats).catch(() => undefined)
    }
  }, [job.status])

  function start() {
    if (running) return
    setError('')
    void startIndexJob({ withOcr })
  }

  async function cleanup() {
    if (cleanupBusy) return
    setCleanupBusy(true)
    setCleanupNotice('')
    try {
      const result = await cleanupOrphanIndex()
      setStats(await pageIndexStats())
      setCleanupNotice(result.pages + result.notebookPages === 0
        ? '没有孤儿索引，无需清理。'
        : `已清理 ${result.pages} 页文档索引、${result.notebookPages} 页手写本索引。`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCleanupBusy(false)
    }
  }

  const percent = progress && progress.total > 0
    ? Math.min(100, Math.round((progress.done / progress.total) * 100))
    : 0

  return (
    <div className="index-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !running) onClose()
    }}>
      <section className="index-dialog" role="dialog" aria-modal="true" aria-label="搜索索引" data-testid="search-index-dialog">
        <header>
          <div>
            <small>SEARCH INDEX</small>
            <h2><Database size={17} strokeWidth={1.8} /> 全库搜索索引</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" data-testid="search-index-close">
            <X size={15} />
          </button>
        </header>

        <p className="index-intro">
          跨库搜索的「页面」结果来自每页正文。文档首次打开时会自动抽文本层；这里可以一次把整库补全，
          勾选 OCR 后还会识别没有文本的扫描页（逐页运行 Apple Vision，速度较慢）。
          关闭这个窗口不会中断任务，重新打开可以继续看进度。
        </p>

        <div className="index-stats">
          <div><span>已索引文档</span><strong>{stats ? stats.documents : '—'}</strong></div>
          <div><span>已索引页</span><strong>{stats ? stats.pages : '—'}</strong></div>
          <div><span>其中 OCR</span><strong>{stats ? stats.ocrPages : '—'}</strong></div>
          <div><span>手写本 / 页</span><strong>{stats ? `${stats.notebooks} / ${stats.notebookPages}` : '—'}</strong></div>
          <div><span>可建索引</span><strong>{documents.filter((doc) => doc.file_status === 'ready').length + notebooks.length}</strong></div>
          <div>
            <span>索引文本</span>
            <strong data-testid="search-index-bytes">
              {stats ? formatIndexBytes(stats.indexBytes + stats.notebookBytes) : '—'}
            </strong>
          </div>
        </div>

        <div className="index-cleanup">
          <small>全文检索用 FTS5，倒排另占少量空间；恢复备份后会自动重建。孤儿索引指已删除文档 / 手写本留下的行。</small>
          <button
            type="button"
            onClick={() => void cleanup()}
            disabled={running || cleanupBusy}
            data-testid="search-index-cleanup"
          >
            {cleanupBusy ? '清理中…' : '清理孤儿索引'}
          </button>
        </div>
        {cleanupNotice && <p className="index-cleanup-notice" role="status" data-testid="search-index-cleanup-result">{cleanupNotice}</p>}

        <label className="index-option">
          <input
            type="checkbox"
            checked={withOcr}
            disabled={running}
            data-testid="search-index-ocr"
            onChange={(event) => setWithOcr(event.target.checked)}
          />
          <span>识别扫描页（OCR）</span>
          <small>关闭后只抽文本层，几百页只需几秒；扫描版教材需要打开。</small>
        </label>

        {progress && (
          <div className="index-progress" data-testid="search-index-progress">
            <div className="index-progress-head">
              <span>{progress.title}</span>
              <span>{progress.documentIndex + 1} / {progress.documentTotal} 本</span>
            </div>
            <div className="index-progress-bar"><i style={{ width: `${percent}%` }} /></div>
            <small>
              本本进度 {progress.done} / {progress.total} 页
              {progress.phase === 'ocr' ? '（含 OCR）' : ''}
            </small>
          </div>
        )}

        {notebookProgress && !notebookSummary && (
          <div className="index-progress" data-testid="notebook-index-progress">
            <div className="index-progress-head">
              <span>手写本 · {notebookProgress.title}</span>
              <span>{notebookProgress.notebookIndex + 1} / {notebookProgress.notebookTotal} 本</span>
            </div>
            <div className="index-progress-bar">
              <i style={{ width: `${notebookProgress.total ? Math.round((notebookProgress.done / notebookProgress.total) * 100) : 0}%` }} />
            </div>
            <small>本本进度 {notebookProgress.done} / {notebookProgress.total} 页</small>
          </div>
        )}

        {summary && (
          <div className="index-summary" data-testid="search-index-summary">
            <strong>{job.status === 'cancelled' || summary.cancelled ? '已取消' : '索引完成'}</strong>
            <p>
              补了 {summary.documents} 本文档：文本层 {summary.textPages} 页、OCR {summary.ocrPages} 页
              {summary.skipped > 0 ? `、跳过 ${summary.skipped} 页` : ''}。
            </p>
            {notebookSummary && (
              <p>
                手写本 {notebookSummary.notebooks} 本：识别 {notebookSummary.pages} 页
                {notebookSummary.skipped > 0 ? `、跳过 ${notebookSummary.skipped} 页` : ''}。
              </p>
            )}
            {(summary.failed.length > 0 || (notebookSummary?.failed.length ?? 0) > 0) && (
              <ul>
                {[...summary.failed, ...(notebookSummary?.failed ?? [])].slice(0, 4).map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
          </div>
        )}

        {(error || job.error) && <p className="index-error" role="alert">{error || job.error}</p>}

        <footer>
          <span className="index-foot-hint">索引是可重建的派生数据，恢复备份后会重新建立。</span>
          {running ? (
            <button type="button" onClick={cancelIndexJob} data-testid="search-index-cancel">
              取消
            </button>
          ) : (
            <button type="button" className="is-primary" onClick={() => void start()} data-testid="search-index-start">
              {running ? '正在建立…' : '开始建立'}
            </button>
          )}
        </footer>
      </section>
    </div>
  )
}
