const RULES: Array<[RegExp, string]> = [
  [/UNIQUE constraint failed:?\s*([^\n]+)/i, '数据重复，已存在相同记录'],
  [/FOREIGN KEY constraint failed/i, '关联数据不存在或已被删除'],
  [/CHECK constraint failed:?\s*([^\n]+)/i, '数据不符合约束条件'],
  [/NOT NULL constraint failed:?\s*([^\n]+)/i, '缺少必填数据'],
  [/database (table )?is locked/i, '数据库正忙，请稍后重试'],
  [/no such table/i, '数据库结构不完整，请恢复备份或重建索引'],
  [/no such column/i, '数据库结构不完整，请更新应用或恢复备份'],
  [/disk (I\/O|full)/i, '磁盘读写失败或空间不足'],
  [/readonly database/i, '数据库为只读，无法写入'],
  [/malformed database|database disk image is malformed/i, '数据库文件损坏，请从备份恢复'],
  [/unable to open database file/i, '无法打开数据库文件'],
  [/cannot start a transaction within a transaction/i, '数据库事务冲突，请重试'],
  [/query returned no rows/i, '没有找到对应的数据'],
  [/notebook not found/i, '手写本不存在'],
  [/layer not found/i, '图层不存在'],
  [/card not found/i, '卡片不存在'],
  [/document not found/i, '文档不存在'],
  [/path must be absolute|需要绝对路径/i, '需要绝对路径'],
]

/** 把 Rust / SQLite 的英文错误统一成可读中文；已经是中文的文案保持原样。 */
export function localizeErrorMessage(reason: unknown): string {
  const raw = (reason instanceof Error ? reason.message : String(reason ?? '')).trim()
  if (!raw) return '操作失败，请重试'
  for (const [pattern, message] of RULES) {
    if (pattern.test(raw)) return message
  }
  if (/[\u4e00-\u9fff]/.test(raw)) return raw
  return `操作失败：${raw}`
}
