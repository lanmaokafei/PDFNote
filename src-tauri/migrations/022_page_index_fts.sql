-- 页内全文索引改用 FTS5：trigram 分词器能对中文做子串匹配（查询至少 3 个字）。
-- 外部内容表：文本仍存在 page_index / notebook_page_index，FTS 只存倒排，避免双份正文。
-- 短查询（1–2 字）仍走 LIKE，见 commands::search_global。
CREATE VIRTUAL TABLE IF NOT EXISTS page_index_fts USING fts5(
  text,
  content='page_index',
  content_rowid='rowid',
  tokenize='trigram'
);

-- 先回填已有索引，再挂触发器；顺序反了会把存量行写两遍。
INSERT INTO page_index_fts(rowid, text) SELECT rowid, text FROM page_index;

CREATE TRIGGER IF NOT EXISTS page_index_fts_ai AFTER INSERT ON page_index BEGIN
  INSERT INTO page_index_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TRIGGER IF NOT EXISTS page_index_fts_ad AFTER DELETE ON page_index BEGIN
  INSERT INTO page_index_fts(page_index_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;

CREATE TRIGGER IF NOT EXISTS page_index_fts_au AFTER UPDATE ON page_index BEGIN
  INSERT INTO page_index_fts(page_index_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO page_index_fts(rowid, text) VALUES (new.rowid, new.text);
END;

-- 手写本页（OCR 文本）同样建 trigram 索引。
CREATE VIRTUAL TABLE IF NOT EXISTS notebook_page_index_fts USING fts5(
  text,
  content='notebook_page_index',
  content_rowid='rowid',
  tokenize='trigram'
);

INSERT INTO notebook_page_index_fts(rowid, text) SELECT rowid, text FROM notebook_page_index;

CREATE TRIGGER IF NOT EXISTS notebook_page_index_fts_ai AFTER INSERT ON notebook_page_index BEGIN
  INSERT INTO notebook_page_index_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TRIGGER IF NOT EXISTS notebook_page_index_fts_ad AFTER DELETE ON notebook_page_index BEGIN
  INSERT INTO notebook_page_index_fts(notebook_page_index_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;

CREATE TRIGGER IF NOT EXISTS notebook_page_index_fts_au AFTER UPDATE ON notebook_page_index BEGIN
  INSERT INTO notebook_page_index_fts(notebook_page_index_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO notebook_page_index_fts(rowid, text) VALUES (new.rowid, new.text);
END;
