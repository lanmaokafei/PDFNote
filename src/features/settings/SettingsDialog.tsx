import { useEffect, useState } from 'react'
import { Cpu, Eye, EyeOff, ShieldCheck, Sparkles } from 'lucide-react'
import { useTheme } from '../../theme/useTheme'
import type { ThemeMode } from '../../theme/theme'
import {
  EMPTY_AI_SETTINGS,
  getAiSettings,
  isAiConfigured,
  MAX_TIMEOUT_SECS,
  MIN_TIMEOUT_SECS,
  fetchTaskResult,
  saveAiSettings,
  testAiConnection,
  type AiSettings,
  type AiTestResult,
} from '../../services/ai'
import { getAppVersion } from '../../services/update'
import {
  INTERVAL_CHOICES,
  LEARNING_STEP_CHOICES,
  RETENTION_CHOICES,
  readFsrsSettings,
  saveFsrsSettings,
  type FsrsSettings,
} from '../review/fsrsSettings'
import {
  MAX_YEARLY_BOOK_GOAL,
  MIN_YEARLY_BOOK_GOAL,
  READING_GOAL_EVENT,
  readYearlyBookGoal,
  saveYearlyBookGoal,
} from '../reading/readingStats'
import {
  INDEX_PAGES_MAX,
  INDEX_PAGES_MIN,
  REVIEW_LIMIT_MAX,
  REVIEW_LIMIT_MIN,
  readIndexPageLimit,
  readReviewLimit,
  saveIndexPageLimit,
  saveReviewLimit,
} from './limits'
import './SettingsDialog.css' 

interface SettingsDialogProps {
  onClose: () => void
  /** 配置变化后通知调用方刷新「公式能否 AI 识别」的判断。 */
  onSaved?: (settings: AiSettings) => void
  /** 打开「软件更新」检查对话框（设置页只做入口，检测/下载都在对话框里）。 */
  onCheckUpdate?: () => void
}

export function SettingsDialog({ onClose, onSaved, onCheckUpdate }: SettingsDialogProps) {
  const theme = useTheme()
  const [draft, setDraft] = useState<AiSettings>(EMPTY_AI_SETTINGS)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<AiTestResult | null>(null)
  const [testError, setTestError] = useState('')
  // 网关 504 后任务仍在服务端执行：用任务号可直接取回结果，不必重新框选。
  const [taskNo, setTaskNo] = useState('')
  const [taskBusy, setTaskBusy] = useState(false)
  const [taskResult, setTaskResult] = useState('')
  const [taskError, setTaskError] = useState('')
  const [taskCopied, setTaskCopied] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  // 复习计划参数：即改即存，不跟 AI 配置一起走「保存」按钮。
  const [fsrs, setFsrs] = useState<FsrsSettings>(readFsrsSettings)
  // 年度阅读目标：失焦或回车时落库，避免输入过程中每敲一位就写一次。
  const [yearGoal, setYearGoal] = useState(String(readYearlyBookGoal()))
  const [reviewLimit, setReviewLimit] = useState(String(readReviewLimit()))
  const [indexPages, setIndexPages] = useState(String(readIndexPageLimit()))

  useEffect(() => {
    let active = true
    getAiSettings()
      .then((settings) => {
        if (!active) return
        // 后端字段缺失时用默认值补齐：否则输入框会从「未受控」变「受控」，React 会报错。
        setDraft({ ...EMPTY_AI_SETTINGS, ...settings })
        setLoaded(true)
      })
      .catch((reason: unknown) => {
        if (!active) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoaded(true)
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    getAppVersion()
      .then((version) => { if (active) setAppVersion(version) })
      .catch(() => undefined)
    return () => { active = false }
  }, [])

  /** 用输入框里的当前值探测服务，不需要先保存。 */
  const runTest = async () => {
    setTesting(true)
    setTestError('')
    setTestResult(null)
    try {
      const result = await testAiConnection(draft)
      setTestResult(result)
    } catch (reason) {
      setTestError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setTesting(false)
    }
  }

  /** 用已保存的配置按任务号取回结果。 */
  const runFetchResult = async () => {
    setTaskBusy(true)
    setTaskError('')
    setTaskResult('')
    setTaskCopied(false)
    try {
      setTaskResult(await fetchTaskResult(taskNo.trim()))
    } catch (reason) {
      setTaskError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setTaskBusy(false)
    }
  }

  const copyTaskResult = async () => {
    try {
      await navigator.clipboard.writeText(taskResult)
      setTaskCopied(true)
    } catch {
      setTaskError('复制失败，请手动选中文本复制')
    }
  }

  const notify = (saved: AiSettings) => {
    onSaved?.(saved)
    // PDF 工作区监听此事件，实时切换「公式能否交给模型识别」。
    window.dispatchEvent(new CustomEvent<AiSettings>('pdfnote:ai-settings-changed', { detail: saved }))
  }

  const save = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const saved = await saveAiSettings(draft)
      setDraft({ ...EMPTY_AI_SETTINGS, ...saved })
      setNotice(isAiConfigured(saved) ? '已保存。公式识别将使用该模型。' : '已清除模型配置，应用恢复完全离线。')
      notify(saved)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const clear = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const saved = await saveAiSettings(EMPTY_AI_SETTINGS)
      setDraft({ ...EMPTY_AI_SETTINGS, ...saved })
      setNotice('已清除模型配置，应用恢复完全离线。')
      notify(saved)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !busy) onClose()
    }}>
      <section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header>
          <div>
            <small>SETTINGS</small>
            <h2 id="settings-title">设置</h2>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="关闭设置">×</button>
        </header>

        <p className="settings-intro">
          <ShieldCheck size={15} />
          默认完全离线。只有在这里填写模型地址后，公式/表格识别才会把选区截图发送到该地址；
          其余功能不联网，配置保存在本机应用数据目录的 <code>settings.json</code>。
        </p>

        {!loaded && <p className="settings-status">正在读取设置…</p>}

        <label>
          <span>Base URL</span>
          <input
            value={draft.baseUrl}
            onChange={(event) => setDraft((current) => ({ ...current, baseUrl: event.target.value }))}
            placeholder="http://127.0.0.1:11434/v1"
            spellCheck={false}
            autoComplete="off"
          />
          <small>OpenAI 兼容接口。本机 Ollama 填 <code>http://127.0.0.1:11434/v1</code>；云端填服务商的 <code>/v1</code> 地址。</small>
        </label>

        <label>
          <span>模型名</span>
          <input
            value={draft.model}
            onChange={(event) => setDraft((current) => ({ ...current, model: event.target.value }))}
            placeholder="qwen2.5vl:7b"
            spellCheck={false}
            autoComplete="off"
          />
          <small>需要能读图的视觉模型。Ollama 示例：<code>ollama pull qwen2.5vl:7b</code>；也可用 LM Studio 的本地服务。</small>
        </label>

        <label>
          <span>API Key（本机模型留空）</span>
          <div className="settings-key-row">
            <input
              type={showKey ? 'text' : 'password'}
              value={draft.apiKey}
              onChange={(event) => setDraft((current) => ({ ...current, apiKey: event.target.value }))}
              placeholder="sk-…"
              spellCheck={false}
              autoComplete="off"
            />
            <button type="button" onClick={() => setShowKey((value) => !value)} aria-label={showKey ? '隐藏密钥' : '显示密钥'}>
              {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <small>Key 以明文保存在本机设置文件，不会进入备份包，也不会随备份导出。</small>
        </label>

        <label>
          <span>超时（秒）</span>
          <input
            type="number"
            min={MIN_TIMEOUT_SECS}
            max={MAX_TIMEOUT_SECS}
            step={10}
            value={draft.timeoutSecs}
            onChange={(event) => setDraft((current) => ({
              ...current,
              timeoutSecs: Number(event.target.value) || MIN_TIMEOUT_SECS,
            }))}
          />
          <small>本地最多等待多久（{MIN_TIMEOUT_SECS}–{MAX_TIMEOUT_SECS} 秒）。注意：部分云端网关会在自己的 90 秒上限处先返回 504，此时应用会自动用返回的任务号查询结果，仍可能拿到识别内容。</small>
        </label>

        <details className="settings-task">
          <summary>按任务号取回结果（网关超时后）</summary>
          <p className="settings-task-intro">
            网关返回 504 时任务通常仍在服务端执行。把错误信息里的任务号（如 <code>20261103-3185</code>）填进来，
            可直接取回 LaTeX，不需要重新框选。使用<strong>已保存</strong>的配置查询。
          </p>
          <div className="settings-task-row">
            <input
              value={taskNo}
              onChange={(event) => setTaskNo(event.target.value)}
              placeholder="20261103-3185"
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              className="settings-test-button"
              onClick={() => void runFetchResult()}
              disabled={taskBusy || !taskNo.trim() || !isAiConfigured(draft)}
            >
              {taskBusy ? '查询中…' : '取回结果'}
            </button>
          </div>
          {taskResult && (
            <div className="settings-task-result">
              <textarea
                readOnly
                rows={4}
                value={taskResult}
                onFocus={(event) => event.currentTarget.select()}
                spellCheck={false}
              />
              <button type="button" onClick={() => void copyTaskResult()}>
                {taskCopied ? '已复制' : '复制'}
              </button>
            </div>
          )}
          {taskError && <p className="settings-error" role="alert">取回失败：{taskError}</p>}
        </details>

        <p className="settings-hint">
          <Cpu size={14} />
          未配置时，公式选区仍按原逻辑保存原图，由你手动补录；配置后识别结果会写入卡片摘录（LaTeX）并保留原图对照。
        </p>

        {testResult && (
          <p className={`settings-test ${testResult.modelFound ? 'is-ok' : 'is-warning'}`} role="status">
            {testResult.modelFound ? '✓ 服务可用' : '⚠ 服务可用，但模型名不在列表中'}
            <span>
              耗时 {testResult.latencyMs}ms · 探测方式 {testResult.via === 'models' ? 'GET /models' : '最小对话请求'}
            </span>
            {(testResult.models.length > 0 || !testResult.modelFound) && (
              <span className="settings-test-models">
                可用模型：{testResult.models.slice(0, 8).join('、') || '未返回'}{testResult.models.length > 8 ? ' …' : ''}
              </span>
            )}
          </p>
        )}
        {testError && <p className="settings-error" role="alert">连接测试失败：{testError}</p>}
        {error && <p className="settings-error" role="alert">{error}</p>}
        {notice && <p className="settings-notice" role="status">{notice}</p>}

        <section className="settings-fsrs" aria-label="外观" data-testid="settings-theme-section">
          <h3>外观</h3>
          <p className="settings-fsrs-intro">
            深色模式只改界面外壳；PDF 纸面、手写本纸面与卡片配色保持原样，避免把「夜间阅读」变成整页反色。
          </p>
          <div className="settings-fsrs-grid">
            <label>
              <span>主题</span>
              <select
                data-testid="settings-theme"
                value={theme.mode}
                onChange={(event) => theme.setMode(event.target.value as ThemeMode)}
              >
                <option value="system">跟随系统</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
            </label>
          </div>
        </section>

        <section className="settings-fsrs" aria-label="阅读目标" data-testid="settings-reading">
          <h3>阅读目标</h3>
          <p className="settings-fsrs-intro">
            学习报告里的「再读 N 本」按这个目标算；只影响展示，不改变阅读计时与排行。
          </p>
          <div className="settings-fsrs-grid">
            <label>
              <span>今年读几本</span>
              <input
                type="number"
                min={MIN_YEARLY_BOOK_GOAL}
                max={MAX_YEARLY_BOOK_GOAL}
                value={yearGoal}
                data-testid="settings-year-goal"
                onChange={(event) => setYearGoal(event.target.value)}
                onBlur={() => {
                  const next = saveYearlyBookGoal(Number(yearGoal))
                  setYearGoal(String(next))
                  window.dispatchEvent(new CustomEvent(READING_GOAL_EVENT, { detail: next }))
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
                }}
              />
              <small>1–{MAX_YEARLY_BOOK_GOAL} 本，默认 12 本。</small>
            </label>
          </div>
        </section>

        <section className="settings-fsrs settings-limits" aria-label="队列与索引上限" data-testid="settings-limits">
          <h3>队列与索引上限</h3>
          <p className="settings-fsrs-intro">
            只影响本机；超过复习上限的卡片会留在待复习统计里，下次继续。索引上限之外的页不会进全库搜索。
          </p>
          <div className="settings-fsrs-grid">
            <label>
              <span>每次复习最多</span>
              <input
                type="number"
                min={REVIEW_LIMIT_MIN}
                max={REVIEW_LIMIT_MAX}
                value={reviewLimit}
                data-testid="settings-review-limit"
                onChange={(event) => setReviewLimit(event.target.value)}
                onBlur={() => setReviewLimit(String(saveReviewLimit(Number(reviewLimit))))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
                }}
              />
              <small>{REVIEW_LIMIT_MIN}–{REVIEW_LIMIT_MAX} 张，默认 200 张。</small>
            </label>
            <label>
              <span>单本索引最多</span>
              <input
                type="number"
                min={INDEX_PAGES_MIN}
                max={INDEX_PAGES_MAX}
                value={indexPages}
                data-testid="settings-index-pages"
                onChange={(event) => setIndexPages(event.target.value)}
                onBlur={() => setIndexPages(String(saveIndexPageLimit(Number(indexPages))))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
                }}
              />
              <small>{INDEX_PAGES_MIN}–{INDEX_PAGES_MAX} 页，默认 1200 页。</small>
            </label>
          </div>
        </section>

        <section className="settings-fsrs" aria-label="复习计划" data-testid="settings-fsrs">
          <h3>复习计划（FSRS）</h3>
          <p className="settings-fsrs-intro">
            期望保留率越高，复习次数越多；改完立即生效，只影响之后评分的卡片，已排好的到期时间不会回溯。
          </p>
          <div className="settings-fsrs-grid">
            <label>
              <span>期望保留率</span>
              <select
                data-testid="fsrs-retention"
                value={fsrs.retention}
                onChange={(event) => {
                  const next = saveFsrsSettings({ ...fsrs, retention: Number(event.target.value) })
                  setFsrs(next)
                  window.dispatchEvent(new CustomEvent('pdfnote:fsrs-changed', { detail: next }))
                }}
              >
                {RETENTION_CHOICES.map((value) => (
                  <option key={value} value={value}>{Math.round(value * 100)}%</option>
                ))}
              </select>
              <small>默认 90%。95% 更牢但复习量明显增加。</small>
            </label>
            <label>
              <span>最长间隔</span>
              <select
                data-testid="fsrs-interval"
                value={fsrs.maximumInterval}
                onChange={(event) => {
                  const next = saveFsrsSettings({ ...fsrs, maximumInterval: Number(event.target.value) })
                  setFsrs(next)
                  window.dispatchEvent(new CustomEvent('pdfnote:fsrs-changed', { detail: next }))
                }}
              >
                {INTERVAL_CHOICES.map((value) => (
                  <option key={value} value={value}>{value >= 3650 ? `${value / 365} 年` : `${value} 天`}</option>
                ))}
              </select>
              <small>成熟卡最多排到多久之后；考试类资料可以设成 180 天。</small>
            </label>
            <label>
              <span>学习步骤</span>
              <select
                data-testid="fsrs-steps"
                value={fsrs.learningSteps.join(',')}
                onChange={(event) => {
                  const steps = LEARNING_STEP_CHOICES.find((choice) => choice.steps.join(',') === event.target.value)?.steps
                  if (!steps) return
                  const next = saveFsrsSettings({ ...fsrs, learningSteps: steps })
                  setFsrs(next)
                  window.dispatchEvent(new CustomEvent('pdfnote:fsrs-changed', { detail: next }))
                }}
              >
                {LEARNING_STEP_CHOICES.map((choice) => (
                  <option key={choice.label} value={choice.steps.join(',')}>{choice.label}</option>
                ))}
              </select>
              <small>新卡当天的重学间隔；步骤越多，当天越容易记牢。</small>
            </label>
          </div>
        </section>

        <section className="settings-update" aria-label="软件更新">
          <div className="settings-update-row">
            <span>
              <Sparkles size={14} />
              软件更新
              <small>当前版本 {appVersion ? `v${appVersion}` : '—'} · 检查 GitHub Releases 是否有新包</small>
            </span>
            <button
              type="button"
              className="settings-test-button"
              onClick={() => onCheckUpdate?.()}
              disabled={!onCheckUpdate}
              data-testid="settings-check-update"
            >
              检查更新
            </button>
          </div>
        </section>

        <footer>
          <button
            type="button"
            className="settings-test-button"
            onClick={() => void runTest()}
            disabled={testing || busy || !isAiConfigured(draft)}
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
          <span className="settings-footer-spacer" />
          <button type="button" onClick={() => void clear()} disabled={busy || !isAiConfigured(draft)}>清除配置</button>
          <button type="button" onClick={() => void save()} disabled={busy || !loaded} className="primary">
            {busy ? '保存中…' : '保存'}
          </button>
        </footer>
      </section>
    </div>
  )
}
