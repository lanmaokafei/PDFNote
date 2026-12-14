-- 1–2 字短词：按 CJK 单字建 char-level FTS，查询用短语匹配相邻字。
CREATE TABLE page_index_chars (
  rowid INTEGER PRIMARY KEY,
  chars TEXT NOT NULL
);

CREATE VIRTUAL TABLE page_index_char_fts USING fts5(
  chars,
  content='page_index_chars',
  content_rowid='rowid',
  tokenize='unicode61'
);

CREATE TRIGGER page_index_chars_ai AFTER INSERT ON page_index BEGIN
  INSERT INTO page_index_chars(rowid, chars) VALUES (new.rowid, pdfnote_char_text(new.text));
  INSERT INTO page_index_char_fts(rowid, chars)
    VALUES (new.rowid, pdfnote_char_text(new.text));
END;

CREATE TRIGGER page_index_chars_ad AFTER DELETE ON page_index BEGIN
  INSERT INTO page_index_char_fts(page_index_char_fts, rowid, chars)
    VALUES ('delete', old.rowid, pdfnote_char_text(old.text));
  DELETE FROM page_index_chars WHERE rowid = old.rowid;
END;

CREATE TRIGGER page_index_chars_au AFTER UPDATE ON page_index BEGIN
  INSERT INTO page_index_char_fts(page_index_char_fts, rowid, chars)
    VALUES ('delete', old.rowid, pdfnote_char_text(old.text));
  UPDATE page_index_chars SET chars = pdfnote_char_text(new.text) WHERE rowid = new.rowid;
  INSERT INTO page_index_char_fts(rowid, chars)
    VALUES (new.rowid, pdfnote_char_text(new.text));
END;

CREATE TABLE notebook_page_index_chars (
  rowid INTEGER PRIMARY KEY,
  chars TEXT NOT NULL
);

CREATE VIRTUAL TABLE notebook_page_index_char_fts USING fts5(
  chars,
  content='notebook_page_index_chars',
  content_rowid='rowid',
  tokenize='unicode61'
);

CREATE TRIGGER notebook_page_index_chars_ai AFTER INSERT ON notebook_page_index BEGIN
  INSERT INTO notebook_page_index_chars(rowid, chars) VALUES (new.rowid, pdfnote_char_text(new.text));
  INSERT INTO notebook_page_index_char_fts(rowid, chars)
    VALUES (new.rowid, pdfnote_char_text(new.text));
END;

CREATE TRIGGER notebook_page_index_chars_ad AFTER DELETE ON notebook_page_index BEGIN
  INSERT INTO notebook_page_index_char_fts(notebook_page_index_char_fts, rowid, chars)
    VALUES ('delete', old.rowid, pdfnote_char_text(old.text));
  DELETE FROM notebook_page_index_chars WHERE rowid = old.rowid;
END;

CREATE TRIGGER notebook_page_index_chars_au AFTER UPDATE ON notebook_page_index BEGIN
  INSERT INTO notebook_page_index_char_fts(notebook_page_index_char_fts, rowid, chars)
    VALUES ('delete', old.rowid, pdfnote_char_text(old.text));
  UPDATE notebook_page_index_chars SET chars = pdfnote_char_text(new.text) WHERE rowid = new.rowid;
  INSERT INTO notebook_page_index_char_fts(rowid, chars)
    VALUES (new.rowid, pdfnote_char_text(new.text));
END;

INSERT INTO page_index_chars(rowid, chars)
  SELECT rowid, pdfnote_char_text(text) FROM page_index;
INSERT INTO page_index_char_fts(rowid, chars)
  SELECT rowid, chars FROM page_index_chars;

INSERT INTO notebook_page_index_chars(rowid, chars)
  SELECT rowid, pdfnote_char_text(text) FROM notebook_page_index;
INSERT INTO notebook_page_index_char_fts(rowid, chars)
  SELECT rowid, chars FROM notebook_page_index_chars;
