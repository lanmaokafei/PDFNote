use crate::{
    models::{document_from_row, now, Document, DOCUMENT_COLUMNS},
    state::AppState,
};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const PDF_MAGIC: &[u8] = b"%PDF-";
const CHUNK: usize = 64 * 1024;

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| format!("无法打开文件: {error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; CHUNK];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("读取文件失败: {error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn copy_file(source: &Path, destination: &Path) -> Result<(), String> {
    let mut input = fs::File::open(source).map_err(|error| format!("无法打开源文件: {error}"))?;
    let mut output =
        fs::File::create(destination).map_err(|error| format!("无法创建目标文件: {error}"))?;
    std::io::copy(&mut input, &mut output).map_err(|error| format!("复制文件失败: {error}"))?;
    output
        .sync_all()
        .map_err(|error| format!("写入磁盘失败: {error}"))?;
    Ok(())
}

fn get_document_by_hash(connection: &Connection, hash: &str) -> Result<Option<Document>, String> {
    let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE content_hash = ?1");
    connection
        .query_row(&query, params![hash], document_from_row)
        .optional()
        .map_err(|error| error.to_string())
}

pub fn get_document_by_id(connection: &Connection, id: &str) -> Result<Option<Document>, String> {
    let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id = ?1");
    connection
        .query_row(&query, params![id], document_from_row)
        .optional()
        .map_err(|error| error.to_string())
}

fn ensure_pdf_looks_valid(path: &Path) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(|error| format!("无法打开文件: {error}"))?;
    let mut header = [0_u8; 5];
    let read = file
        .read(&mut header)
        .map_err(|error| format!("读取文件失败: {error}"))?;
    if read < 5 || &header != PDF_MAGIC {
        return Err("所选文件不是有效的 PDF".into());
    }
    Ok(())
}

pub fn import_document(state: &AppState, source_path: String) -> Result<Document, String> {
    let source = PathBuf::from(&source_path);
    if !source.is_absolute() {
        return Err("需要绝对路径".into());
    }
    ensure_pdf_looks_valid(&source)?;

    let hash = sha256_file(&source)?;
    let file_size = source.metadata().map_err(|error| error.to_string())?.len() as i64;
    let title = source
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("未命名文档")
        .to_string();

    {
        let database = state.db()?;
        if let Some(existing) = get_document_by_hash(&database, &hash)? {
            return Ok(existing);
        }
    }

    let id = uuid::Uuid::new_v4().to_string();
    let timestamp = now();
    let stored_name = format!("{hash}.pdf");
    let stored_path = format!("pdfs/{stored_name}");
    let pdfs_dir = state.data_dir.join("pdfs");
    let tmp_dir = state.data_dir.join("tmp");
    let staged = tmp_dir.join(format!("import-{}.pdf", uuid::Uuid::new_v4()));

    copy_file(&source, &staged)?;
    let final_path = pdfs_dir.join(&stored_name);
    if final_path.exists() {
        let _ = fs::remove_file(&staged);
    } else {
        fs::rename(&staged, &final_path).map_err(|error| {
            let _ = fs::remove_file(&staged);
            format!("移动文件失败: {error}")
        })?;
    }

    let result: Result<Document, String> = (|| {
        let mut database = state.db()?;
        let transaction = database.transaction().map_err(|error| error.to_string())?;
        transaction
            .execute(
                "INSERT INTO documents (id, title, stored_path, original_path, content_hash, file_size, page_count, file_status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 'ready', ?7, ?7)",
                params![id, title, stored_path, source_path, hash, file_size, timestamp],
            )
            .map_err(|error| error.to_string())?;
        // 每本新导入的 PDF 都带一张自己的脑图画布：
        // 否则打开时只能落到全局 main，看到上一本书（例如 AI 拆书）的卡片。
        let canvas_name: String = title.chars().take(60).collect();
        transaction
            .execute(
                "INSERT INTO mindmap_canvases (id, document_id, name, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    id,
                    canvas_name,
                    timestamp
                ],
            )
            .map_err(|error| error.to_string())?;
        let document = get_document_by_id(&transaction, &id)?.ok_or("文档写入失败")?;
        transaction.commit().map_err(|error| error.to_string())?;
        Ok(document)
    })();

    match result {
        Ok(document) => Ok(document),
        Err(error) => {
            let _ = fs::remove_file(&final_path);
            Err(error)
        }
    }
}

pub fn resolve_document_path(state: &AppState, id: String) -> Result<String, String> {
    let database = state.db()?;
    let document = get_document_by_id(&database, &id)?.ok_or("文档不存在")?;
    Ok(state
        .data_dir
        .join(document.stored_path)
        .to_string_lossy()
        .into_owned())
}

/// 只改书名：不动页数、进度与文件状态。
pub fn rename_document(state: &AppState, id: String, title: String) -> Result<Document, String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("书名不能为空".into());
    }
    if title.chars().count() > 120 {
        return Err("书名最多 120 个字符".into());
    }
    let database = state.db()?;
    let affected = database
        .execute(
            "UPDATE documents SET title = ?1, updated_at = ?2 WHERE id = ?3",
            params![title, now(), id],
        )
        .map_err(|error| error.to_string())?;
    if affected == 0 {
        return Err("文档不存在".into());
    }
    get_document_by_id(&database, &id)?.ok_or_else(|| "文档不存在".into())
}

pub fn update_document_metadata(
    state: &AppState,
    id: String,
    title: String,
    page_count: i64,
) -> Result<(), String> {
    if page_count < 0 {
        return Err("页数不能为负".into());
    }
    let database = state.db()?;
    let affected = database
        .execute(
            "UPDATE documents SET title = ?1, page_count = ?2, updated_at = ?3 WHERE id = ?4",
            params![title.trim(), page_count, now(), id],
        )
        .map_err(|error| error.to_string())?;
    if affected == 0 {
        return Err("文档不存在".into());
    }
    Ok(())
}

/// 保存阅读位置。刻意不更新 updated_at：资料库排序、备份新鲜度判断都不应被翻页触发。
pub fn update_document_progress(
    state: &AppState,
    id: String,
    last_page: i64,
) -> Result<i64, String> {
    let database = state.db()?;
    let page_count: i64 = database
        .query_row(
            "SELECT page_count FROM documents WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => "文档不存在".to_string(),
            other => other.to_string(),
        })?;
    let clamped = last_page.clamp(1, page_count.max(1));
    database
        .execute(
            "UPDATE documents SET last_page = ?1 WHERE id = ?2",
            params![clamped, id],
        )
        .map_err(|error| error.to_string())?;
    Ok(clamped)
}

pub fn list_documents(state: &AppState) -> Result<Vec<Document>, String> {
    let database = state.db()?;
    let query = format!(
        "SELECT {DOCUMENT_COLUMNS} FROM documents
         WHERE NOT EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = documents.id)
         ORDER BY updated_at DESC"
    );
    let mut statement = database
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], document_from_row)
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

pub fn verify_document(state: &AppState, id: String) -> Result<Document, String> {
    let (document, path) = {
        let database = state.db()?;
        let document = get_document_by_id(&database, &id)?.ok_or("文档不存在")?;
        let path = state.data_dir.join(&document.stored_path);
        (document, path)
    };

    let status = if !path.exists() {
        "missing".to_string()
    } else {
        match sha256_file(&path) {
            Ok(hash) if hash == document.content_hash => "ready".to_string(),
            Ok(_) => "mismatch".to_string(),
            Err(_) => "missing".to_string(),
        }
    };

    if status != document.file_status {
        let database = state.db()?;
        database
            .execute(
                "UPDATE documents SET file_status = ?1, updated_at = ?2 WHERE id = ?3",
                params![status, now(), id],
            )
            .map_err(|error| error.to_string())?;
    }
    // 文件内容变了：旧页文本不再可信，清掉等下次打开重建。
    if status == "mismatch" {
        let database = state.db()?;
        database
            .execute("DELETE FROM page_index WHERE document_id = ?1", params![id])
            .map_err(|error| error.to_string())?;
    }
    let database = state.db()?;
    get_document_by_id(&database, &id)?.ok_or_else(|| "文档不存在".into())
}

pub fn relocate_document(
    state: &AppState,
    id: String,
    source_path: String,
) -> Result<Document, String> {
    let source = PathBuf::from(&source_path);
    ensure_pdf_looks_valid(&source)?;
    let hash = sha256_file(&source)?;

    {
        let database = state.db()?;
        let document = get_document_by_id(&database, &id)?.ok_or("文档不存在")?;
        if hash != document.content_hash {
            return Err("所选文件的内容与原文档不一致".into());
        }
    }

    let pdfs_dir = state.data_dir.join("pdfs");
    let final_path = pdfs_dir.join(format!("{hash}.pdf"));
    if !final_path.exists() {
        copy_file(&source, &final_path)?;
    }
    {
        let database = state.db()?;
        database
            .execute(
                "UPDATE documents SET file_status = 'ready', original_path = ?1, updated_at = ?2 WHERE id = ?3",
                params![source_path, now(), id],
            )
            .map_err(|error| error.to_string())?;
    }
    verify_document(state, id)
}

/// 回收站里的一本书：文档本身 + 删除时间。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedDocument {
    pub document: Document,
    pub deleted_at: String,
}

/// 移入回收站：只登记一行，PDF 副本与卡片都保留，可恢复。
pub fn trash_document(state: &AppState, id: String) -> Result<(), String> {
    let database = state.db()?;
    let exists: i64 = database
        .query_row("SELECT COUNT(*) FROM documents WHERE id = ?1", params![id], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if exists == 0 {
        return Err("文档不存在".into());
    }
    database
        .execute(
            "INSERT INTO document_trash (document_id, deleted_at) VALUES (?1, ?2)
             ON CONFLICT(document_id) DO UPDATE SET deleted_at = excluded.deleted_at",
            params![id, now()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn list_trashed_documents(state: &AppState, limit: Option<u32>) -> Result<Vec<TrashedDocument>, String> {
    let database = state.db()?;
    let query = format!(
        "SELECT {DOCUMENT_COLUMNS}, t.deleted_at FROM documents
         JOIN document_trash t ON t.document_id = documents.id
         ORDER BY t.deleted_at DESC, documents.id LIMIT ?1"
    );
    let mut statement = database.prepare(&query).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![limit.unwrap_or(200).clamp(1, 1000)], |row| {
            Ok(TrashedDocument {
                document: document_from_row(row)?,
                deleted_at: row.get(DOCUMENT_COLUMNS.split(", ").count())?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(rows)
}

pub fn restore_document(state: &AppState, id: String) -> Result<Document, String> {
    let database = state.db()?;
    let affected = database
        .execute("DELETE FROM document_trash WHERE document_id = ?1", params![id])
        .map_err(|error| error.to_string())?;
    if affected == 0 {
        return Err("回收站里没有这本书".into());
    }
    get_document_by_id(&database, &id)?.ok_or_else(|| "文档不存在".into())
}

/// 彻底删除：卡片、标注、复习记录、PDF 副本一起清掉，不可恢复。
pub fn purge_document(state: &AppState, id: String) -> Result<(), String> {
    {
        let database = state.db()?;
        let trashed: i64 = database
            .query_row(
                "SELECT COUNT(*) FROM document_trash WHERE document_id = ?1",
                params![id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if trashed == 0 {
            return Err("只能彻底删除回收站里的文档".into());
        }
    }
    delete_document(state, id, false)
}

/// 清理超过 `days` 天的文档回收站，返回删除数量。
pub fn purge_expired_document_trash(state: &AppState, days: u32) -> Result<u32, String> {
    let days = days.clamp(1, 3650);
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(days as i64))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let ids = {
        let database = state.db()?;
        let mut statement = database
            .prepare("SELECT document_id FROM document_trash WHERE deleted_at <= ?1")
            .map_err(|error| error.to_string())?;
        let mapped = statement
            .query_map(params![cutoff], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        mapped.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?
    };
    for id in &ids {
        purge_document(state, id.clone())?;
    }
    Ok(ids.len() as u32)
}

pub fn delete_document(state: &AppState, id: String, keep_cards: bool) -> Result<(), String> {
    let document = {
        let database = state.db()?;
        get_document_by_id(&database, &id)?.ok_or("文档不存在")?
    };
    let timestamp = now();

    {
        let mut database = state.db()?;
        let transaction = database.transaction().map_err(|error| error.to_string())?;
        if keep_cards {
            transaction
                .execute(
                    "DELETE FROM annotations WHERE card_id IN (SELECT id FROM cards WHERE document_id = ?1)",
                    params![id],
                )
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "UPDATE cards SET document_id = NULL, page = NULL, bbox_x = NULL, bbox_y = NULL,
                        bbox_width = NULL, bbox_height = NULL, surface_pdf = 0, updated_at = ?1
                     WHERE document_id = ?2",
                    params![timestamp, id],
                )
                .map_err(|error| error.to_string())?;
        } else {
            transaction
                .execute("DELETE FROM cards WHERE document_id = ?1", params![id])
                .map_err(|error| error.to_string())?;
        }
        // 页索引是派生数据但无外键：文档删掉后必须显式清理，否则会一直占空间。
        transaction
            .execute("DELETE FROM page_index WHERE document_id = ?1", params![id])
            .map_err(|error| error.to_string())?;
        transaction
            .execute("DELETE FROM documents WHERE id = ?1", params![id])
            .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())?;
    }

    let pdf_path = state.data_dir.join(&document.stored_path);
    if pdf_path.exists() {
        let _ = fs::remove_file(pdf_path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::test_state;

    fn write_pdf(path: &Path, bytes: &[u8]) {
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn import_deduplicates_by_content_hash() {
        let (directory, state) = test_state();
        let source = directory.join("sample.pdf");
        write_pdf(&source, b"%PDF-1.7 fake content");

        let first = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        let second = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        assert_eq!(first.id, second.id, "相同内容哈希必须去重");

        let documents = list_documents(&state).unwrap();
        assert_eq!(documents.len(), 1);
        let stored = state.data_dir.join(first.stored_path);
        assert!(stored.exists(), "PDF 副本必须存在");
        assert_eq!(first.file_status, "ready");
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn import_creates_document_scoped_canvas() {
        let (directory, state) = test_state();
        let source = directory.join("带画布.pdf");
        write_pdf(&source, b"%PDF-1.7 canvas");

        let document = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        let canvases = crate::canvases::list_canvases(&state, Some(document.id.clone())).unwrap();
        let own: Vec<_> = canvases
            .iter()
            .filter(|canvas| canvas.document_id.as_deref() == Some(document.id.as_str()))
            .collect();
        assert_eq!(own.len(), 1, "每本导入的 PDF 都应带一张专属画布");
        assert_eq!(own[0].name, "带画布");
        assert!(canvases.iter().any(|canvas| canvas.id == "main"), "全局画布仍然存在");
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn reimporting_same_file_keeps_single_canvas() {
        let (directory, state) = test_state();
        let source = directory.join("重复导入.pdf");
        write_pdf(&source, b"%PDF-1.7 duplicate canvas");

        let first = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        let second = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        assert_eq!(first.id, second.id);
        let canvases = crate::canvases::list_canvases(&state, Some(first.id.clone())).unwrap();
        assert_eq!(
            canvases.iter().filter(|canvas| canvas.document_id.is_some()).count(),
            1,
            "去重导入不应重复创建画布"
        );
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn reading_progress_is_clamped_and_does_not_touch_updated_at() {
        let (directory, state) = test_state();
        let source = directory.join("progress.pdf");
        write_pdf(&source, b"%PDF-1.7 progress");
        let document = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        update_document_metadata(&state, document.id.clone(), "进度测试".into(), 120).unwrap();
        let before = list_documents(&state).unwrap().remove(0);

        assert_eq!(
            update_document_progress(&state, document.id.clone(), 42).unwrap(),
            42
        );
        assert_eq!(
            update_document_progress(&state, document.id.clone(), 9_999).unwrap(),
            120,
            "超出页数必须截断"
        );
        assert_eq!(
            update_document_progress(&state, document.id.clone(), -3).unwrap(),
            1,
            "非法页码必须回落到第一页"
        );
        update_document_progress(&state, document.id.clone(), 37).unwrap();

        let after = list_documents(&state).unwrap().remove(0);
        assert_eq!(after.last_page, 37);
        assert_eq!(
            after.updated_at, before.updated_at,
            "翻页不应改变文档更新时间"
        );
        assert!(update_document_progress(&state, "missing".into(), 2).is_err());
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn import_rejects_non_pdf() {
        let (directory, state) = test_state();
        let source = directory.join("not-a-pdf.txt");
        write_pdf(&source, b"plain text");
        let error = import_document(&state, source.to_string_lossy().to_string()).unwrap_err();
        assert!(error.contains("PDF"));
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn renaming_document_keeps_pages_and_rejects_bad_titles() {
        let (directory, state) = test_state();
        let source = directory.join("rename.pdf");
        write_pdf(&source, b"%PDF-1.7 rename");
        let document = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        let pages = document.page_count;

        let renamed = rename_document(&state, document.id.clone(), "  新书名  ".into()).unwrap();
        assert_eq!(renamed.title, "新书名");
        assert_eq!(renamed.page_count, pages);
        assert!(rename_document(&state, document.id.clone(), "   ".into()).is_err());
        assert!(rename_document(&state, document.id.clone(), "x".repeat(121)).is_err());
        assert!(rename_document(&state, "missing".into(), "书名".into()).is_err());
    }

    #[test]
    fn trashed_document_hides_its_cards_and_can_be_restored() {
        let (directory, state) = test_state();
        let source = directory.join("trash.pdf");
        write_pdf(&source, b"%PDF-1.7 trash me");
        let document =
            import_document(&state, source.to_string_lossy().to_string()).unwrap();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "INSERT INTO cards (id, document_id, page, bbox_x, bbox_y, bbox_width, bbox_height, excerpt, question, surface_review, due, created_at, updated_at)
                     VALUES ('card-1', ?1, 1, 0.1, 0.1, 0.2, 0.2, '摘录', '问题', 1, '2020-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                    params![document.id],
                )
                .unwrap();
        }
        assert_eq!(crate::cards::list_cards(&state, None).unwrap().len(), 1);

        trash_document(&state, document.id.clone()).unwrap();
        assert!(list_documents(&state).unwrap().is_empty(), "回收站里的文档不出现");
        assert!(crate::cards::list_cards(&state, None).unwrap().is_empty(), "文档进回收站后其卡片也不出现");
        let due = crate::review::list_due_cards(&state, now(), None, None).unwrap();
        assert!(due.is_empty(), "回收站文档的卡片不进复习队列");
        let trashed = list_trashed_documents(&state, None).unwrap();
        assert_eq!(trashed.len(), 1);
        assert_eq!(trashed[0].document.id, document.id);

        // 恢复后文档与卡片都回来，PDF 副本一直在。
        restore_document(&state, document.id.clone()).unwrap();
        assert_eq!(list_documents(&state).unwrap().len(), 1);
        assert_eq!(crate::cards::list_cards(&state, None).unwrap().len(), 1);
        assert!(state.data_dir.join(&document.stored_path).exists());
    }

    #[test]
    fn purging_trashed_document_deletes_cards_and_file() {
        let (directory, state) = test_state();
        let source = directory.join("purge.pdf");
        write_pdf(&source, b"%PDF-1.7 purge me");
        let document =
            import_document(&state, source.to_string_lossy().to_string()).unwrap();
        let path = state.data_dir.join(&document.stored_path);

        assert!(purge_document(&state, document.id.clone()).is_err(), "未进回收站不能彻底删除");
        trash_document(&state, document.id.clone()).unwrap();
        purge_document(&state, document.id.clone()).unwrap();

        assert!(!path.exists(), "彻底删除要删掉 PDF 副本");
        let database = state.db().unwrap();
        let documents: i64 = database.query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0)).unwrap();
        let trash: i64 = database.query_row("SELECT COUNT(*) FROM document_trash", [], |row| row.get(0)).unwrap();
        assert_eq!((documents, trash), (0, 0));
    }

    #[test]
    fn expired_document_trash_is_purged() {
        let (directory, state) = test_state();
        let source = directory.join("expired.pdf");
        write_pdf(&source, b"%PDF-1.7 expired");
        let document = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        trash_document(&state, document.id.clone()).unwrap();
        {
            let database = state.db().unwrap();
            database
                .execute(
                    "UPDATE document_trash SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?1",
                    params![document.id],
                )
                .unwrap();
        }
        assert_eq!(purge_expired_document_trash(&state, 30).unwrap(), 1);
        assert!(list_trashed_documents(&state, None).unwrap().is_empty());
    }

    #[test]
    fn delete_document_can_keep_cards() {
        let (directory, state) = test_state();
        let source = directory.join("sample.pdf");
        write_pdf(&source, b"%PDF-1.7 keep cards");
        let document = import_document(&state, source.to_string_lossy().to_string()).unwrap();

        let database = state.db().unwrap();
        database
            .execute(
                "INSERT INTO cards (id, document_id, page, bbox_x, bbox_y, bbox_width, bbox_height, excerpt, due, created_at, updated_at)
                 VALUES ('card-1', ?1, 1, 0.1, 0.1, 0.2, 0.2, '摘录', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                params![document.id],
            )
            .unwrap();
        drop(database);

        delete_document(&state, document.id.clone(), true).unwrap();
        let database = state.db().unwrap();
        let cards: i64 = database
            .query_row("SELECT COUNT(*) FROM cards", [], |row| row.get(0))
            .unwrap();
        assert_eq!(cards, 1, "保留卡片模式必须保留卡片");
        let orphan: i64 = database
            .query_row(
                "SELECT COUNT(*) FROM cards WHERE document_id IS NULL AND surface_pdf = 0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(orphan, 1);
        drop(database);
        assert!(!state.data_dir.join(&document.stored_path).exists());
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn ranged_read_returns_exact_slice_and_clamps_eof() {
        let (directory, _state) = test_state();
        let path = directory.join("range.pdf");
        fs::write(&path, b"0123456789").unwrap();
        assert_eq!(read_file_range(&path, 2, 6).unwrap(), b"2345");
        assert_eq!(read_file_range(&path, 8, 20).unwrap(), b"89");
        assert!(read_file_range(&path, 20, 30).unwrap().is_empty());
        assert!(read_file_range(&path, 5, 5).is_err());
        assert!(read_file_range(&path, 0, 9 * 1024 * 1024).is_err());
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn verify_detects_missing_file() {
        let (directory, state) = test_state();
        let source = directory.join("sample.pdf");
        write_pdf(&source, b"%PDF-1.7 to be moved");
        let document = import_document(&state, source.to_string_lossy().to_string()).unwrap();
        let stored = state.data_dir.join(&document.stored_path);
        fs::remove_file(&stored).unwrap();

        let verified = verify_document(&state, document.id.clone()).unwrap();
        assert_eq!(verified.file_status, "missing");

        write_pdf(&stored, b"%PDF-1.7 different bytes");
        let mismatched = verify_document(&state, document.id.clone()).unwrap();
        assert_eq!(mismatched.file_status, "mismatch");
        let _ = fs::remove_dir_all(&directory);
    }
}

/// PDF.js 通过自有 Range 传输按块读取，避免 WebView 整本拉取 500MB 级教材。
pub fn read_pdf_chunk(
    state: &AppState,
    id: String,
    begin: u64,
    end: u64,
) -> Result<Vec<u8>, String> {
    let path = {
        let database = state.db()?;
        let document = get_document_by_id(&database, &id)?.ok_or("文档不存在")?;
        if document.file_status != "ready" {
            return Err("PDF 文件未就绪".into());
        }
        state.data_dir.join(document.stored_path)
    };
    read_file_range(&path, begin, end)
}

fn read_file_range(path: &Path, begin: u64, end: u64) -> Result<Vec<u8>, String> {
    const MAX_CHUNK: u64 = 8 * 1024 * 1024;
    if end <= begin {
        return Err("非法的读取范围".into());
    }
    if end - begin > MAX_CHUNK {
        return Err("单次读取范围过大".into());
    }
    let mut file = fs::File::open(path).map_err(|error| format!("无法打开 PDF: {error}"))?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();
    let start = begin.min(length);
    let finish = end.min(length);
    if start >= finish {
        return Ok(Vec::new());
    }
    file.seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut buffer = vec![0_u8; (finish - start) as usize];
    file.read_exact(&mut buffer)
        .map_err(|error| format!("读取 PDF 分块失败: {error}"))?;
    Ok(buffer)
}
