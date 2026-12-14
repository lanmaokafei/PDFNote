//! 文本层页索引：跨库搜索要能搜「页内文字」，但 pdf.js 的文本只在打开文档时可用。
//! 因此首次打开（或索引缺失）时由前端抽取每页文本，存进 `page_index`；
//! 这是可重建的派生数据，删除 / 合并后允许缺页，重新打开会自动补齐。

use crate::state::AppState;
use rusqlite::params;
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct PageIndexInput {
    pub page: u32,
    pub text: String,
    /// text / ocr；缺省按文本层算。
    #[serde(default)]
    pub source: Option<String>,
}

/// 单页最多保留 4000 字：够搜索，也不会把整本书塞进一行。
const MAX_PAGE_CHARS: usize = 4000;

fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len().min(MAX_PAGE_CHARS * 3));
    let mut last_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !last_space && !out.is_empty() {
                out.push(' ');
                last_space = true;
            }
            continue;
        }
        last_space = false;
        out.push(ch);
        if out.chars().count() >= MAX_PAGE_CHARS {
            break;
        }
    }
    out.trim().to_string()
}

pub fn save(state: &AppState, document_id: &str, pages: Vec<PageIndexInput>) -> Result<u32, String> {
    if document_id.trim().is_empty() {
        return Err("document_id 不能为空".into());
    }
    if pages.is_empty() {
        return Ok(0);
    }
    let timestamp = crate::models::now();
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let mut saved = 0u32;
    for page in pages {
        if page.page == 0 {
            continue;
        }
        let text = normalize(&page.text);
        if text.is_empty() {
            continue;
        }
        transaction
            .execute(
                "INSERT INTO page_index (document_id, page, text, updated_at, source)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(document_id, page) DO UPDATE SET
                 text = excluded.text, updated_at = excluded.updated_at, source = excluded.source",
                params![
                    document_id,
                    page.page,
                    text,
                    timestamp,
                    page.source.unwrap_or_else(|| "text".into())
                ],
            )
            .map_err(|error| error.to_string())?;
        saved += 1;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(saved)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageIndexStats {
    pub documents: i64,
    pub pages: i64,
    pub ocr_pages: i64,
    pub notebooks: i64,
    pub notebook_pages: i64,
    /// 索引正文的字节数（UTF-8），用来提示索引规模；FTS 倒排另占少量空间。
    pub index_bytes: i64,
    pub notebook_bytes: i64,
}

pub fn stats(state: &AppState) -> Result<PageIndexStats, String> {
    let database = state.db()?;
    let (documents, pages, ocr_pages, index_bytes) = database
        .query_row(
            "SELECT COUNT(DISTINCT document_id), COUNT(*),
                    COALESCE(SUM(CASE WHEN source = 'ocr' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(LENGTH(CAST(text AS BLOB))), 0)
             FROM page_index",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|error| error.to_string())?;
    let (notebooks, notebook_pages, notebook_bytes) = database
        .query_row(
            "SELECT COUNT(DISTINCT notebook_id), COUNT(*), COALESCE(SUM(LENGTH(CAST(text AS BLOB))), 0)
             FROM notebook_page_index",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| error.to_string())?;
    Ok(PageIndexStats { documents, pages, ocr_pages, notebooks, notebook_pages, index_bytes, notebook_bytes })
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexCleanup {
    pub pages: usize,
    pub notebook_pages: usize,
}

/// 清掉指向已删除文档 / 手写本的孤儿索引行；FTS 由触发器同步删除。
pub fn cleanup_orphans(state: &AppState) -> Result<IndexCleanup, String> {
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let pages = transaction
        .execute(
            "DELETE FROM page_index WHERE document_id NOT IN (SELECT id FROM documents)",
            [],
        )
        .map_err(|error| error.to_string())?;
    let notebook_pages = transaction
        .execute(
            "DELETE FROM notebook_page_index WHERE notebook_id NOT IN (SELECT id FROM notebooks)",
            [],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(IndexCleanup { pages, notebook_pages })
}

pub fn list_pages(state: &AppState, document_id: &str) -> Result<Vec<u32>, String> {
    let database = state.db()?;
    let mut statement = database
        .prepare("SELECT page FROM page_index WHERE document_id = ?1 ORDER BY page")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![document_id], |row| row.get::<_, u32>(0))
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{list_notebook_pages, list_pages, normalize, save, save_notebook, NotebookPageIndexInput, PageIndexInput};
    use crate::state::test_state;

    #[test]
    fn normalizes_whitespace_and_caps_length() {
        assert_eq!(normalize("  第一行\n\n第二行\t  "), "第一行 第二行");
        assert_eq!(normalize(""), "");
        let long = "熵".repeat(5000);
        assert_eq!(normalize(&long).chars().count(), 4000);
    }

    #[test]
    fn search_finds_page_text_and_tags() {
        let (_directory, state) = test_state();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO documents (id, title, stored_path, content_hash, created_at, updated_at)
                     VALUES ('d1', '测试教材', '/tmp/x.pdf', 'hash-d1', 'now', 'now')",
                    [],
                )
                .unwrap();
            database
                .execute(
                    "INSERT INTO cards (id, question, due, created_at, updated_at)
                     VALUES ('c1', '线粒体是什么', '2026-01-01', 'now', 'now')",
                    [],
                )
                .unwrap();
            database
                .execute(
                    "INSERT INTO card_tags (card_id, tag, created_at) VALUES ('c1', '细胞结构', 'now')",
                    [],
                )
                .unwrap();
        }
        save(&state, "d1", vec![PageIndexInput {
            page: 3,
            text: "线粒体是细胞的能量工厂，参与氧化磷酸化。".into(),
            source: None,
        }])
        .unwrap();

        let database = state.db().unwrap();
        let page_hits = crate::commands::search_global(&database, "线粒体", 10).unwrap();
        let page = page_hits.iter().find(|hit| hit.kind == "page").expect("应命中页内全文");
        assert_eq!(page.page, Some(3));
        assert!(page.title.contains("测试教材"));
        assert!(page.snippet.contains("线粒体"), "{}", page.snippet);

        let tag_hits = crate::commands::search_global(&database, "细胞", 10).unwrap();
        let tag = tag_hits.iter().find(|hit| hit.kind == "tag").expect("应命中标签");
        assert_eq!(tag.title, "#细胞结构");
        assert!(tag.snippet.contains("1 张卡片"));
    }

    #[test]
    fn deleting_document_or_notebook_clears_index() {
        let (_directory, state) = test_state();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO documents (id, title, stored_path, content_hash, created_at, updated_at)
                     VALUES ('d1', '待删文档', '/tmp/none.pdf', 'hash-del', 'now', 'now')",
                    [],
                )
                .unwrap();
            database
                .execute(
                    "INSERT INTO notebooks (id, title, paper, created_at, updated_at)
                     VALUES ('nb1', '待删本子', 'grid', 'now', 'now')",
                    [],
                )
                .unwrap();
        }
        save(&state, "d1", vec![PageIndexInput { page: 1, text: "旧页文本".into(), source: None }]).unwrap();
        save_notebook(&state, "nb1", vec![NotebookPageIndexInput {
            page: 1,
            text: "旧笔迹文本".into(),
            signature: "1:now".into(),
        }]).unwrap();

        crate::documents::delete_document(&state, "d1".into(), false).unwrap();
        assert!(list_pages(&state, "d1").unwrap().is_empty(), "删文档要清页索引");
        crate::notebooks::delete_notebook(&state, "nb1".into()).unwrap();
        assert!(list_notebook_pages(&state, "nb1").unwrap().is_empty(), "删本子要清笔迹索引");
    }

    #[test]
    fn notebook_pages_are_indexed_and_searchable() {
        let (_directory, state) = test_state();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO notebooks (id, title, paper, created_at, updated_at)
                     VALUES ('nb1', '手写本一', 'grid', 'now', 'now')",
                    [],
                )
                .unwrap();
        }
        save_notebook(&state, "nb1", vec![
            NotebookPageIndexInput {
                page: 2,
                text: "手写笔记：熵与不确定性".into(),
                signature: "3:now".into(),
            },
            NotebookPageIndexInput { page: 3, text: "  ".into(), signature: "0:now".into() },
        ])
        .unwrap();
        let pages = list_notebook_pages(&state, "nb1").unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].page, 2);
        assert_eq!(pages[0].signature, "3:now");

        let database = state.db().unwrap();
        let hits = crate::commands::search_global(&database, "熵", 10).unwrap();
        let hit = hits.iter().find(|item| item.notebook_id.is_some()).expect("应命中手写本页");
        assert!(hit.title.contains("手写本一"));
        assert_eq!(hit.page, Some(2));
        assert!(hit.snippet.contains("熵"), "{}", hit.snippet);
    }

    #[test]
    fn search_orders_title_hits_before_body_hits() {
        let (_directory, state) = test_state();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO cards (id, question, excerpt, due, created_at, updated_at)
                     VALUES ('body-hit', '热力学第二定律', '熵是不确定性的度量', '2026-01-01', 'now', 'now')",
                    [],
                )
                .unwrap();
            database
                .execute(
                    "INSERT INTO cards (id, question, excerpt, due, created_at, updated_at)
                     VALUES ('title-hit', '什么是熵', '系统混乱程度', '2026-01-01', 'now', 'now')",
                    [],
                )
                .unwrap();
        }
        let database = state.db().unwrap();
        let hits = crate::commands::search_global(&database, "熵", 10).unwrap();
        let cards: Vec<_> = hits.iter().filter(|hit| hit.kind == "card").collect();
        assert_eq!(cards.len(), 2, "两张卡都应命中：{cards:?}");
        assert_eq!(cards[0].id, "title-hit", "标题命中要排在正文命中前");
    }

    #[test]
    fn fts_finds_chinese_substrings_and_follows_updates() {
        let (_directory, state) = test_state();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO documents (id, title, stored_path, content_hash, created_at, updated_at)
                     VALUES ('d-fts', '细胞教材', '/tmp/cell.pdf', 'hash-fts', 'now', 'now')",
                    [],
                )
                .unwrap();
        }
        save(&state, "d-fts", vec![PageIndexInput {
            page: 7,
            text: "线粒体是细胞的能量工厂，参与氧化磷酸化。".into(),
            source: None,
        }])
        .unwrap();

        {
            // MutexGuard 必须先释放，再调 save（否则第二次 lock 会死锁）。
            let database = state.db().unwrap();
            // 4 个字 → 走 FTS5 trigram，而不是 LIKE。
            let hits = crate::commands::search_global(&database, "能量工厂", 10).unwrap();
            let page = hits.iter().find(|hit| hit.kind == "page").expect("FTS 应命中中文子串");
            assert_eq!(page.page, Some(7));
            assert!(page.snippet.contains("能量工厂"), "{}", page.snippet);

            // 2 个字走 char-level FTS（trigram 不能查短于 3 字的词）。
            let short = crate::commands::search_global(&database, "能量", 10).unwrap();
            assert!(short.iter().any(|hit| hit.kind == "page" && hit.page == Some(7)));

            // 单字也走 char-level FTS，不再全表 LIKE。
            let single = crate::commands::search_global(&database, "熵", 10).unwrap();
            assert!(!single.iter().any(|hit| hit.kind == "page"), "没出现过的单字不应命中");
        }

        // 更新同一页：旧词必须从 FTS 里去掉，新词能搜到。
        save(&state, "d-fts", vec![PageIndexInput {
            page: 7,
            text: "叶绿体负责光合作用，把光能转成化学能。".into(),
            source: None,
        }])
        .unwrap();
        let database = state.db().unwrap();
        let stale = crate::commands::search_global(&database, "能量工厂", 10).unwrap();
        assert!(!stale.iter().any(|hit| hit.kind == "page"), "更新后旧词不应再命中：{stale:?}");
        let fresh = crate::commands::search_global(&database, "光合作用", 10).unwrap();
        assert!(fresh.iter().any(|hit| hit.kind == "page" && hit.page == Some(7)));
    }

    #[test]
    fn deleting_and_reinserting_pages_keeps_fts_in_sync() {
        let (_directory, state) = test_state();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO documents (id, title, stored_path, content_hash, created_at, updated_at)
                     VALUES ('d-sync', '同步教材', '/tmp/sync.pdf', 'hash-sync', 'now', 'now')",
                    [],
                )
                .unwrap();
        }
        let page = PageIndexInput { page: 1, text: "恢复备份前的能量工厂文本".into(), source: None };
        save(&state, "d-sync", vec![page]).unwrap();
        {
            let database = state.db().unwrap();
            assert!(crate::commands::search_global(&database, "能量工厂", 10).unwrap()
                .iter().any(|hit| hit.kind == "page"));
            // 恢复备份时先整表 DELETE 再 INSERT：两端都要通过触发器同步 FTS。
            database.execute("DELETE FROM page_index WHERE document_id = 'd-sync'", []).unwrap();
            assert!(!crate::commands::search_global(&database, "能量工厂", 10).unwrap()
                .iter().any(|hit| hit.kind == "page"), "删除后 FTS 不应残留");
        }
        save(&state, "d-sync", vec![PageIndexInput {
            page: 1,
            text: "恢复备份前的能量工厂文本".into(),
            source: None,
        }])
        .unwrap();
        let database = state.db().unwrap();
        assert!(crate::commands::search_global(&database, "能量工厂", 10).unwrap()
            .iter().any(|hit| hit.kind == "page"), "重新插入后 FTS 应恢复");
    }

    #[test]
    fn cleanup_removes_orphan_rows_from_index_and_fts() {
        let (_directory, state) = test_state();
        // 没有对应文档 / 手写本的行：模拟旧备份或手动删库留下的孤儿。
        save(&state, "ghost-doc", vec![PageIndexInput {
            page: 1,
            text: "孤儿页索引能量工厂".into(),
            source: None,
        }])
        .unwrap();
        save_notebook(&state, "ghost-nb", vec![NotebookPageIndexInput {
            page: 1,
            text: "孤儿手写本索引".into(),
            signature: "1:now".into(),
        }])
        .unwrap();

        {
            // 搜索结果会 JOIN documents，孤儿行本来就不会出现；这里看索引统计。
            let stats = super::stats(&state).unwrap();
            assert_eq!(stats.pages, 1);
            assert_eq!(stats.notebook_pages, 1);
        }

        let cleaned = super::cleanup_orphans(&state).unwrap();
        assert_eq!(cleaned.pages, 1);
        assert_eq!(cleaned.notebook_pages, 1);
        let stats = super::stats(&state).unwrap();
        assert_eq!(stats.pages, 0);
        assert_eq!(stats.notebook_pages, 0);
        assert_eq!(stats.index_bytes, 0);

        let database = state.db().unwrap();
        assert!(!crate::commands::search_global(&database, "能量工厂", 10).unwrap()
            .iter().any(|hit| hit.kind == "page"), "清理后 FTS 里也不应残留");
    }

    #[test]
    fn migration_backfills_fts_for_existing_pages() {
        let (directory, state) = test_state();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO documents (id, title, stored_path, content_hash, created_at, updated_at)
                     VALUES ('legacy-doc', '旧版教材', '/tmp/legacy.pdf', 'hash-legacy', 'now', 'now')",
                    [],
                )
                .unwrap();
            database
                .execute(
                    "INSERT INTO page_index (document_id, page, text, updated_at, source)
                     VALUES ('legacy-doc', 2, '迁移前就存在的能量工厂文本', 'now', 'text')",
                    [],
                )
                .unwrap();
            // 模拟 v21 库：清掉 FTS 与触发器，把版本退回去再跑迁移。
            for trigger in [
                "page_index_fts_ai",
                "page_index_fts_ad",
                "page_index_fts_au",
                "notebook_page_index_fts_ai",
                "notebook_page_index_fts_ad",
                "notebook_page_index_fts_au",
            ] {
                database.execute(&format!("DROP TRIGGER IF EXISTS {trigger}"), []).unwrap();
            }
            database.execute("DROP TABLE IF EXISTS page_index_fts", []).unwrap();
            database.execute("DROP TABLE IF EXISTS notebook_page_index_fts", []).unwrap();
            // 当前建库脚本已含 v23/v24 的表；模拟 v21 时先移除，迁移才能重建。
            for trigger in [
                "page_index_chars_ai",
                "page_index_chars_ad",
                "page_index_chars_au",
                "notebook_page_index_chars_ai",
                "notebook_page_index_chars_ad",
                "notebook_page_index_chars_au",
            ] {
                database.execute(&format!("DROP TRIGGER IF EXISTS {trigger}"), []).unwrap();
            }
            for table in [
                "page_index_char_fts",
                "page_index_chars",
                "notebook_page_index_char_fts",
                "notebook_page_index_chars",
            ] {
                database.execute(&format!("DROP TABLE IF EXISTS {table}"), []).unwrap();
            }
            database.execute("ALTER TABLE notebooks DROP COLUMN page_count", []).unwrap();
            database.execute("PRAGMA user_version = 21", []).unwrap();
            crate::db::migrate(&database).unwrap();

            let hits = crate::commands::search_global(&database, "能量工厂", 10).unwrap();
            assert!(hits.iter().any(|hit| hit.kind == "page" && hit.page == Some(2)), "迁移应回填 FTS");
        }
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    #[ignore = "30k 行合成库，按需跑：cargo test --release --lib fts_query_stays_under_100ms -- --ignored --nocapture"]
    fn fts_query_stays_under_100ms_on_large_library() {
        use std::time::{Duration, Instant};
        let (_directory, state) = test_state();
        {
            let database = state.db().unwrap();
            for book in 0..100 {
                database
                    .execute(
                        "INSERT INTO documents (id, title, stored_path, content_hash, created_at, updated_at)
                         VALUES (?1, ?2, '/tmp/synthetic.pdf', ?3, 'now', 'now')",
                        rusqlite::params![format!("book-{book}"), format!("合成教材 {book}"), format!("hash-{book}")],
                    )
                    .unwrap();
            }
        }
        // 100 本 × 300 页 = 30k 页；每页带一个共享术语，模拟教材库里的高频词。
        for book in 0..100 {
            let pages = (1..=300u32)
                .map(|page| PageIndexInput {
                    page,
                    text: format!("第 {book} 本第 {page} 页：线粒体是细胞的能量工厂，参与氧化磷酸化与三羧酸循环。"),
                    source: None,
                })
                .collect();
            save(&state, &format!("book-{book}"), pages).unwrap();
        }

        let mut durations = Vec::new();
        for _ in 0..20 {
            let database = state.db().unwrap();
            let started = Instant::now();
            let hits = crate::commands::search_global(&database, "能量工厂", 40).unwrap();
            durations.push(started.elapsed());
            assert!(!hits.is_empty(), "大库上应能搜到页内文本");
        }
        durations.sort();
        let p95 = durations[(durations.len() * 95 / 100).min(durations.len() - 1)];
        println!("30k 页 FTS 查询 p95 = {p95:?}");
        assert!(p95 < Duration::from_millis(100), "P95 超过 100ms：{p95:?}");

        let mut short_durations = Vec::new();
        for _ in 0..20 {
            let database = state.db().unwrap();
            let started = Instant::now();
            let hits = crate::commands::search_global(&database, "能量", 40).unwrap();
            short_durations.push(started.elapsed());
            assert!(!hits.is_empty(), "大库上短词索引应能命中");
        }
        short_durations.sort();
        let short_p95 = short_durations[(short_durations.len() * 95 / 100).min(short_durations.len() - 1)];
        println!("30k 页短词 P95 = {short_p95:?}");
        assert!(short_p95 < Duration::from_millis(100), "短词 P95 超过 100ms：{short_p95:?}");
    }

    #[test]
    fn saves_and_lists_pages_idempotently() {
        let (_directory, state) = test_state();
        let saved = save(&state, "doc-1", vec![
            PageIndexInput { page: 1, text: "第一页 内容".into(), source: None },
            PageIndexInput { page: 2, text: "  ".into(), source: None },
        ])
        .unwrap();
        assert_eq!(saved, 1, "空白页不落库");
        assert_eq!(list_pages(&state, "doc-1").unwrap(), vec![1]);

        save(&state, "doc-1", vec![PageIndexInput { page: 1, text: "改过的内容".into(), source: Some("ocr".into()) }]).unwrap();
        assert_eq!(list_pages(&state, "doc-1").unwrap(), vec![1]);
        let stats = super::stats(&state).unwrap();
        assert_eq!(stats.documents, 1);
        assert_eq!(stats.pages, 1);
        assert_eq!(stats.ocr_pages, 1, "source=ocr 要计入 OCR 页");
        assert!(save(&state, "", vec![PageIndexInput { page: 1, text: "x".into(), source: None }]).is_err());
    }
}


#[derive(Debug, Clone, Deserialize)]
pub struct NotebookPageIndexInput {
    pub page: u32,
    pub text: String,
    pub signature: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookPageIndexState {
    pub page: u32,
    pub signature: String,
}

pub fn save_notebook(
    state: &AppState,
    notebook_id: &str,
    pages: Vec<NotebookPageIndexInput>,
) -> Result<u32, String> {
    if notebook_id.trim().is_empty() {
        return Err("notebook_id 不能为空".into());
    }
    if pages.is_empty() {
        return Ok(0);
    }
    let timestamp = crate::models::now();
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let mut saved = 0u32;
    for page in pages {
        if page.page == 0 {
            continue;
        }
        let text = normalize(&page.text);
        if text.is_empty() {
            continue;
        }
        transaction
            .execute(
                "INSERT INTO notebook_page_index (notebook_id, page, text, signature, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(notebook_id, page) DO UPDATE SET
                 text = excluded.text, signature = excluded.signature, updated_at = excluded.updated_at",
                params![notebook_id, page.page, text, page.signature, timestamp],
            )
            .map_err(|error| error.to_string())?;
        saved += 1;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(saved)
}

pub fn list_notebook_pages(
    state: &AppState,
    notebook_id: &str,
) -> Result<Vec<NotebookPageIndexState>, String> {
    let database = state.db()?;
    let mut statement = database
        .prepare("SELECT page, signature FROM notebook_page_index WHERE notebook_id = ?1 ORDER BY page")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![notebook_id], |row| {
            Ok(NotebookPageIndexState { page: row.get(0)?, signature: row.get(1)? })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}
