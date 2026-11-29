-- 卡片盒列内手动顺序：按「标签列」存位置，浮点中间值便于在两卡之间插入。
CREATE TABLE IF NOT EXISTS board_layout (
  column_key TEXT NOT NULL,
  card_id    TEXT NOT NULL,
  position   REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (column_key, card_id)
);
