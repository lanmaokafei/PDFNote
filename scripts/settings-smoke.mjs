import { chromium } from 'playwright-core'

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const page = await browser.newPage({ viewport: { width: 1180, height: 820 } })
const problems = []

await page.goto('http://127.0.0.1:1420/', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.app-shell')

// 顶栏齿轮 → 设置对话框
await page.locator('.app-top button[aria-label="设置"]').click()
await page.waitForSelector('.settings-dialog', { timeout: 5000 })

// 只看顶层 label（Base URL / 模型 / Key / 超时），不含「按任务号取回」区块里的输入框。
const fields = await page.locator('.settings-dialog > label input').count()
if (fields !== 4) problems.push(`设置字段数量异常：${fields}`)

const title = await page.locator('#settings-title').innerText()
if (!title.includes('设置')) problems.push(`标题异常：${title}`)

// 复习计划（FSRS）：三组下拉都在，改动即时写入 localStorage。
for (const testid of ['fsrs-retention', 'fsrs-interval', 'fsrs-steps']) {
  if (await page.locator(`[data-testid="${testid}"]`).count() !== 1) problems.push(`缺少复习计划控件：${testid}`)
}
await page.locator('[data-testid="fsrs-retention"]').selectOption('0.95')
await page.waitForTimeout(200)
const fsrsSaved = await page.evaluate(() => localStorage.getItem('pdfnote.fsrs'))
if (!fsrsSaved?.includes('0.95')) problems.push(`复习参数没有保存：${fsrsSaved}`)
await page.locator('[data-testid="fsrs-retention"]').selectOption('0.9')

// 阅读目标：1–100 本，回车/失焦保存；非法输入夹紧到范围。
const yearGoal = page.locator('[data-testid="settings-year-goal"]')
if (await yearGoal.count() !== 1) problems.push('缺少年度阅读目标输入框')
else {
  await yearGoal.fill('20')
  await yearGoal.press('Enter')
  await page.waitForTimeout(300)
  const goalSaved = await page.evaluate(() => localStorage.getItem('pdfnote.reading.yearGoal'))
  if (goalSaved !== '20') problems.push(`年度目标没有保存：${goalSaved}`)
  await yearGoal.fill('999')
  await yearGoal.press('Enter')
  await page.waitForTimeout(300)
  const clamped = await yearGoal.inputValue()
  if (clamped !== '100') problems.push(`年度目标没有夹到 100：${clamped}`)
  await yearGoal.fill('12')
  await yearGoal.press('Enter')
  await page.waitForTimeout(200)
}

// 非 Tauri 环境应显示明确错误，而不是空白或崩溃
const statusText = await page.locator('.settings-dialog').innerText()
if (!statusText.includes('桌面应用中运行')) problems.push('浏览器环境未提示需要桌面应用')

// 填入配置后按钮可用；浏览器环境应给出明确失败原因（不是静默）
await page.fill('input[placeholder="http://127.0.0.1:11434/v1"]', 'http://127.0.0.1:11434/v1')
await page.fill('input[placeholder="qwen2.5vl:7b"]', 'qwen2.5vl:7b')
const testButton = page.locator('.settings-dialog footer .settings-test-button')
if (!(await testButton.count())) problems.push('缺少测试连接按钮')
else {
  const disabled = await testButton.isDisabled()
  if (disabled) problems.push('填写配置后测试按钮仍禁用')
  await testButton.click()
  await page.waitForTimeout(500)
  const panelText = await page.locator('.settings-dialog').innerText()
  if (!panelText.includes('连接测试失败')) problems.push('测试连接未给出失败反馈')
}

// 网关超时后的补救入口：展开后应能填任务号，并在浏览器环境给出明确失败原因
await page.locator('.settings-task summary').click()
const taskInput = page.locator('.settings-task input')
if (!(await taskInput.count())) {
  problems.push('缺少任务号输入框')
} else {
  await taskInput.fill('20261103-3185')
  await page.locator('.settings-task button', { hasText: '取回结果' }).click()
  await page.waitForTimeout(500)
  const taskText = await page.locator('.settings-task').innerText()
  if (!taskText.includes('取回失败')) problems.push('任务号取回未给出失败反馈')
}

// 关闭按钮可关闭
await page.locator('.settings-dialog button[aria-label="关闭设置"]').click()
await page.waitForSelector('.settings-dialog', { state: 'detached', timeout: 3000 })

await browser.close()
console.log(JSON.stringify({ problems, fields, title }, null, 2))
if (problems.length > 0) process.exitCode = 1
