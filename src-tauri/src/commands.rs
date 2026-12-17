use rusqlite::Connection;
use crate::{
    ai,
    board,
    page_index,
    pdf, anki, backup, book, canvas_layers, canvases, cards, documents, models, notebooks, reading,
    review, state::AppState, update,
};
use tauri::{ipc::Response, State};

/// 可选的视觉模型设置。未配置时应用不发任何网络请求。
#[tauri::command]
pub fn get_ai_settings(state: State<'_, AppState>) -> Result<ai::AiSettings, String> {
    ai::load_settings(&state)
}

#[tauri::command]
pub fn save_ai_settings(
    state: State<'_, AppState>,
    settings: ai::AiSettings,
) -> Result<ai::AiSettings, String> {
    ai::save_settings(&state, settings)
}

/// 用当前输入框的配置探测模型服务是否可用（不落盘）。
#[tauri::command]
pub async fn test_ai_connection(settings: ai::AiSettings) -> Result<ai::AiTestResult, String> {
    ai::test_connection(settings).await
}

/// 识别选区内容（公式 / 表格 / 通用）。仅在用户配置模型后可用。
#[tauri::command]
pub async fn recognize_selection(
    state: State<'_, AppState>,
    image: String,
    mode: String,
) -> Result<String, String> {
    ai::recognize_selection(&state, image, mode).await
}

/// 用模型解析卡片问题，返回纯文本解释（由前端决定写回笔记）。
/// AI 出题返回的草稿：前端确认后再决定建不建卡。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionDraft {
    pub question: String,
    pub answer: String,
}

#[tauri::command]
pub async fn hint_card(state: State<'_, AppState>, card_id: String) -> Result<String, String> {
    ai::hint_card(&state, card_id).await
}

#[tauri::command]
pub async fn ask_card(
    state: State<'_, AppState>,
    card_id: String,
    question: String,
) -> Result<String, String> {
    ai::ask_card(&state, card_id, question).await
}

#[tauri::command]
pub async fn generate_card_questions(
    state: State<'_, AppState>,
    card_id: String,
    count: Option<u32>,
) -> Result<Vec<QuestionDraft>, String> {
    let items = ai::generate_questions(&state, card_id, count.unwrap_or(4)).await?;
    Ok(items
        .into_iter()
        .map(|(question, answer)| QuestionDraft { question, answer })
        .collect())
}

#[tauri::command]
pub async fn explain_card(state: State<'_, AppState>, card_id: String) -> Result<String, String> {
    ai::explain_card(&state, card_id).await
}

/// AI 拆书阶段一：分析一块文本并保存笔记。
#[tauri::command]
pub async fn analyze_book_chunk(
    state: State<'_, AppState>,
    input: book::DigestChunkInput,
) -> Result<book::ChunkNote, String> {
    book::analyze_chunk(&state, input).await
}

/// 已完成的拆书分块（中断后继续）。
#[tauri::command(async)]
pub fn list_book_notes(
    state: State<'_, AppState>,
    document_id: String,
    mode: String,
) -> Result<Vec<book::ChunkNote>, String> {
    book::list_notes(&state, document_id, mode)
}

/// AI 拆书阶段二：把分块笔记汇总成层级骨架，depth 由读者设置（缺省 2 层）。
#[tauri::command]
pub async fn synthesize_book(
    state: State<'_, AppState>,
    document_id: String,
    mode: String,
    depth: Option<u32>,
) -> Result<book::BookOutline, String> {
    book::synthesize(&state, document_id, mode, depth).await
}

/// 把骨架写入卡片与脑图（重复应用不会翻倍）。
#[tauri::command(async)]
pub fn apply_book_outline(
    state: State<'_, AppState>,
    document_id: String,
    mode: String,
    canvas_id: Option<String>,
) -> Result<u32, String> {
    book::apply_outline(&state, document_id, mode, canvas_id)
}

/// 清空某模式的拆书中间产物（已生成的卡片保留）。
#[tauri::command(async)]
pub fn clear_book_analysis(
    state: State<'_, AppState>,
    document_id: String,
    mode: String,
) -> Result<(), String> {
    book::clear(&state, document_id, mode)
}

/// 列出某文档的全部留白（页边草稿）。
#[tauri::command(async)]
pub fn list_page_notes(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<models::PageNote>, String> {
    crate::notes::list_page_notes(&state, document_id)
}

#[tauri::command(async)]
pub fn create_page_note(
    state: State<'_, AppState>,
    input: models::CreatePageNoteInput,
) -> Result<models::PageNote, String> {
    crate::notes::create_page_note(&state, input)
}

#[tauri::command(async)]
pub fn update_page_note(
    state: State<'_, AppState>,
    input: models::UpdatePageNoteInput,
) -> Result<models::PageNote, String> {
    crate::notes::update_page_note(&state, input)
}

#[tauri::command(async)]
pub fn delete_page_note(state: State<'_, AppState>, id: String) -> Result<(), String> {
    crate::notes::delete_page_note(&state, id)
}

/// 按任务号取回异步识别结果（网关超时后任务仍在执行时使用）。
#[tauri::command]
pub async fn fetch_task_result(
    state: State<'_, AppState>,
    task_no: String,
) -> Result<String, String> {
    ai::fetch_task_result(&state, task_no).await
}

#[tauri::command(async)]
pub fn ocr_image(image_data: String) -> Result<String, String> {
    crate::ocr::recognize_image(image_data)
}

/// Whole-page recognition with per-line geometry, used to build a selectable
/// text layer over scanned pages. Runs on the async command pool because Vision
/// can take seconds on a dense page.
#[tauri::command(async)]
pub fn ocr_page_lines(image_data: String) -> Result<Vec<crate::ocr::OcrLinePayload>, String> {
    crate::ocr::recognize_lines(image_data)
}

#[tauri::command]
pub fn get_page_ocr(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
) -> Result<Option<crate::page_text::PageOcrRecord>, String> {
    crate::page_text::get(&state, &document_id, page)
}

#[tauri::command]
pub fn save_page_ocr(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    lines_json: String,
    engine: String,
) -> Result<(), String> {
    crate::page_text::save(&state, &document_id, page, &lines_json, &engine)
}

#[tauri::command]
pub fn get_bootstrap_status(state: State<'_, AppState>) -> Result<models::BootstrapStatus, String> {
    let database = state.db()?;
    let document_count = database
        .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    let card_count = database
        .query_row("SELECT COUNT(*) FROM cards", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    Ok(models::BootstrapStatus {
        database_ready: true,
        schema_version: crate::db::SCHEMA_VERSION,
        document_count,
        card_count,
    })
}

#[tauri::command]
pub fn create_card(
    state: State<'_, AppState>,
    input: models::CreateCardInput,
) -> Result<models::Card, String> {
    cards::create_card(&state, input)
}

#[tauri::command]
pub fn list_cards(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<Vec<models::Card>, String> {
    cards::list_cards(&state, limit)
}

#[tauri::command(async)]
pub fn list_mindmap_skeleton(
    state: State<'_, AppState>,
    canvas_id: String,
) -> Result<Vec<models::CardSkeleton>, String> {
    cards::list_mindmap_skeleton(&state, canvas_id)
}

#[tauri::command(async)]
pub fn list_cards_by_document(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<models::Card>, String> {
    cards::list_cards_by_document(&state, document_id)
}

#[tauri::command(async)]
pub fn list_cards_by_ids(
    state: State<'_, AppState>,
    ids: Vec<String>,
    include_images: Option<bool>,
) -> Result<Vec<models::Card>, String> {
    cards::list_cards_by_ids(&state, ids, include_images.unwrap_or(false))
}

#[tauri::command(async)]
pub fn get_card_image(
    state: State<'_, AppState>,
    card_id: String,
) -> Result<Option<String>, String> {
    cards::get_card_image(&state, card_id)
}

#[tauri::command(async)]
pub fn list_card_links_for_cards(
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> Result<Vec<models::CardLink>, String> {
    cards::list_card_links_for_cards(&state, ids)
}

#[tauri::command]
pub fn list_due_cards(
    state: State<'_, AppState>,
    now: String,
    limit: Option<u32>,
    card_ids: Option<Vec<String>>,
) -> Result<Vec<models::Card>, String> {
    review::list_due_cards(&state, now, limit, card_ids)
}

#[tauri::command]
pub fn update_card_content(
    state: State<'_, AppState>,
    input: models::UpdateCardContentInput,
) -> Result<models::Card, String> {
    cards::update_card_content(&state, input)
}

#[tauri::command]
pub fn remove_card_from_mindmap(
    state: State<'_, AppState>,
    id: String,
    canvas_id: Option<String>,
) -> Result<(), String> {
    cards::remove_card_from_mindmap(&state, id, canvas_id)
}

#[tauri::command]
pub fn delete_card(state: State<'_, AppState>, id: String) -> Result<(), String> {
    cards::delete_card(&state, id)
}

#[tauri::command]
pub fn list_trashed_cards(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<Vec<cards::TrashedCard>, String> {
    cards::list_trashed_cards(&state, limit)
}

#[tauri::command]
pub fn restore_card(state: State<'_, AppState>, id: String) -> Result<models::Card, String> {
    cards::restore_card(&state, id)
}

#[tauri::command]
pub fn purge_trashed_card(state: State<'_, AppState>, id: String) -> Result<(), String> {
    cards::purge_trashed_card(&state, id)
}

/// 清理过期回收站（默认 30 天），返回删除数量。
#[tauri::command(async)]
pub fn purge_expired_trash(state: State<'_, AppState>, days: Option<u32>) -> Result<u32, String> {
    cards::purge_expired_trash(&state, days.unwrap_or(30))
}

/// 批量清空指定画布的卡片：remove 仅移除该画布布局，delete 彻底删除卡片。
#[tauri::command(async)]
pub fn clear_mindmap_cards(
    state: State<'_, AppState>,
    mode: String,
    canvas_id: Option<String>,
) -> Result<u32, String> {
    cards::clear_mindmap_cards(&state, mode, canvas_id)
}

#[tauri::command]
pub fn list_mindmap_canvases(
    state: State<'_, AppState>,
    document_id: Option<String>,
) -> Result<Vec<models::MindmapCanvas>, String> {
    canvases::list_canvases(&state, document_id)
}

#[tauri::command]
pub fn create_mindmap_canvas(
    state: State<'_, AppState>,
    input: models::CreateMindmapCanvasInput,
) -> Result<models::MindmapCanvas, String> {
    canvases::create_canvas(&state, input)
}

#[tauri::command]
pub fn rename_mindmap_canvas(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<models::MindmapCanvas, String> {
    canvases::rename_canvas(&state, id, name)
}

#[tauri::command]
pub fn delete_mindmap_canvas(
    state: State<'_, AppState>,
    id: String,
) -> Result<u32, String> {
    canvases::delete_canvas(&state, id)
}

#[tauri::command]
pub fn preview_anki_txt(source_path: String) -> Result<anki::AnkiPreview, String> {
    anki::preview_anki_txt(&source_path)
}

/// 大批量写库，放 async 线程避免阻塞 WebView。
#[tauri::command(async)]
pub fn import_anki_txt(
    state: State<'_, AppState>,
    input: anki::AnkiImportInput,
) -> Result<anki::AnkiImportResult, String> {
    anki::import_anki_txt(&state, input)
}

#[tauri::command]
pub fn list_annotations(
    state: State<'_, AppState>,
    document_id: String,
    pages: Vec<i64>,
) -> Result<Vec<models::Annotation>, String> {
    cards::list_annotations(&state, document_id, pages)
}

#[tauri::command]
pub fn update_annotation_geometry(
    state: State<'_, AppState>,
    id: String,
    geometry: models::AnnotationGeometry,
    bbox: models::NormalizedBBox,
) -> Result<(), String> {
    cards::update_annotation_geometry(&state, id, geometry, bbox)
}

#[tauri::command]
pub fn remove_annotation(
    state: State<'_, AppState>,
    id: String,
    delete_card: bool,
) -> Result<(), String> {
    cards::remove_annotation(&state, id, delete_card)
}

#[tauri::command]
pub fn restore_card_placement(
    state: State<'_, AppState>,
    entries: Vec<cards::PlacementRestore>,
) -> Result<u32, String> {
    cards::restore_card_placement(&state, entries)
}

#[tauri::command]
pub fn move_cards_to_canvas(
    state: State<'_, AppState>,
    card_ids: Vec<String>,
    canvas_id: String,
) -> Result<u32, String> {
    cards::move_cards_to_canvas(&state, card_ids, canvas_id)
}

#[tauri::command]
pub fn list_mindmap_layout(
    state: State<'_, AppState>,
    canvas_id: Option<String>,
) -> Result<Vec<models::MindmapLayout>, String> {
    cards::list_mindmap_layout(&state, canvas_id)
}

#[tauri::command]
pub fn save_mindmap_layout(
    state: State<'_, AppState>,
    layouts: Vec<models::MindmapLayoutInput>,
) -> Result<(), String> {
    cards::save_mindmap_layout(&state, layouts)
}

#[tauri::command]
pub fn move_card(
    state: State<'_, AppState>,
    id: String,
    parent_id: Option<String>,
    sort_order: i64,
) -> Result<models::Card, String> {
    cards::move_card(&state, id, parent_id, sort_order)
}

#[tauri::command]
pub fn apply_card_order(
    state: State<'_, AppState>,
    updates: Vec<models::CardOrderUpdate>,
) -> Result<(), String> {
    cards::apply_card_order(&state, updates)
}

#[tauri::command]
pub fn set_card_collapsed(
    state: State<'_, AppState>,
    id: String,
    collapsed: bool,
) -> Result<models::Card, String> {
    cards::set_card_collapsed(&state, id, collapsed)
}

#[tauri::command]
pub fn record_review(
    state: State<'_, AppState>,
    input: models::ReviewInput,
) -> Result<models::Card, String> {
    review::record_review(&state, input)
}

#[tauri::command]
pub fn get_card_review_stats(
    state: State<'_, AppState>,
    since: String,
) -> Result<Vec<review::CardReviewStat>, String> {
    review::get_card_review_stats(&state, &since)
}

#[tauri::command]
pub fn get_review_stats(
    state: State<'_, AppState>,
    day_start: String,
) -> Result<models::ReviewStats, String> {
    review::get_review_stats(&state, day_start)
}

/// 撤销一次评分：恢复评分前的调度状态并删除那条日志。
#[tauri::command]
pub fn revert_review(state: State<'_, AppState>, client_event_id: String) -> Result<models::Card, String> {
    review::revert_review(&state, client_event_id)
}

#[tauri::command]
pub fn get_study_overview(
    state: State<'_, AppState>,
    since: String,
) -> Result<review::StudyOverview, String> {
    review::get_study_overview(&state, &since)
}

#[tauri::command(async)]
pub fn export_anki_txt(
    state: State<'_, AppState>,
    input: anki::AnkiExportInput,
) -> Result<u32, String> {
    anki::export_anki_txt(&state, input)
}

#[tauri::command(async)]
pub fn import_document(
    state: State<'_, AppState>,
    source_path: String,
) -> Result<models::Document, String> {
    documents::import_document(&state, source_path)
}

#[tauri::command]
pub fn list_documents(state: State<'_, AppState>) -> Result<Vec<models::Document>, String> {
    documents::list_documents(&state)
}

#[tauri::command(async)]
pub fn read_pdf_chunk(
    state: State<'_, AppState>,
    id: String,
    begin: u64,
    end: u64,
) -> Result<Response, String> {
    documents::read_pdf_chunk(&state, id, begin, end).map(Response::new)
}

#[tauri::command]
pub fn resolve_document_path(state: State<'_, AppState>, id: String) -> Result<String, String> {
    documents::resolve_document_path(&state, id)
}

#[tauri::command]
pub fn update_document_metadata(
    state: State<'_, AppState>,
    id: String,
    title: String,
    page_count: i64,
) -> Result<(), String> {
    documents::update_document_metadata(&state, id, title, page_count)
}

/// 导出 Markdown 到用户通过保存对话框选择的路径。只接受 .md/.markdown，避免误写其他文件。
#[tauri::command(async)]
pub fn export_markdown(path: String, content: String) -> Result<(), String> {
    if content.trim().is_empty() {
        return Err("导出内容为空".into());
    }
    let target = std::path::PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err("导出路径为空".into());
    }
    let markdown_extension = target
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("md") || value.eq_ignore_ascii_case("markdown"))
        .unwrap_or(false);
    if !markdown_extension {
        return Err("导出文件必须使用 .md 扩展名".into());
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建导出目录: {error}"))?;
        }
    }
    std::fs::write(&target, content).map_err(|error| format!("写入 Markdown 失败: {error}"))
}

/// 导出 OPML 到用户选择的路径（MindManager / 幕布可直接导入做分层背诵）。
#[tauri::command(async)]
pub fn export_opml(path: String, content: String) -> Result<(), String> {
    if content.trim().is_empty() {
        return Err("导出内容为空".into());
    }
    let target = std::path::PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err("导出路径为空".into());
    }
    let opml_extension = target
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("opml"))
        .unwrap_or(false);
    if !opml_extension {
        return Err("导出文件必须使用 .opml 扩展名".into());
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建导出目录: {error}"))?;
        }
    }
    std::fs::write(&target, content).map_err(|error| format!("写入 OPML 失败: {error}"))
}

#[tauri::command]
pub fn set_card_tags(
    state: State<'_, AppState>,
    card_id: String,
    tags: Vec<String>,
) -> Result<models::Card, String> {
    cards::set_card_tags(&state, card_id, tags)
}

#[tauri::command]
pub fn list_tags(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    cards::list_tags(&state)
}

/// 转义 LIKE 通配符：用户输入 `100%` 时要按字面量搜，而不是匹配任意串。
fn escape_like(input: &str) -> String {
    let mut escaped = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            _ => escaped.push(ch),
        }
    }
    escaped
}

/// 命中处的摘要：以字符为单位截取，避免中文被切坏。
fn match_snippet(text: &str, needle: &str, limit: usize) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let lower: Vec<char> = trimmed.to_lowercase().chars().collect();
    let needle_chars: Vec<char> = needle.to_lowercase().chars().collect();
    let hit = if needle_chars.is_empty() {
        None
    } else {
        lower
            .windows(needle_chars.len())
            .position(|window| window == needle_chars.as_slice())
    };
    let Some(index) = hit else {
        let head: String = chars.iter().take(limit).collect();
        return if chars.len() > limit { format!("{head}…") } else { head };
    };
    let pad = limit.saturating_sub(needle_chars.len()) / 2;
    let start = index.saturating_sub(pad);
    let end = (index + needle_chars.len() + pad).min(chars.len());
    let body: String = chars[start..end].iter().collect();
    format!(
        "{}{}{}",
        if start > 0 { "…" } else { "" },
        body,
        if end < chars.len() { "…" } else { "" }
    )
}

/// 跨库搜索命中：只带导航需要的最小信息。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalHit {
    /// document / card / notebook / page / tag
    pub kind: String,
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub document_id: Option<String>,
    /// 手写本页命中时带笔记本 id（document_id 为空）。
    pub notebook_id: Option<String>,
    pub page: Option<u32>,
}

/// 一次查三张表：文档标题、卡片内容、笔记本标题。
///
/// 没上 FTS：本地数据量在几千条量级，LIKE + LIMIT 足够快；
/// 关键是**排除回收站**——卡片回收站与文档回收站都要排掉，否则搜出来点不开。
#[tauri::command]
/// 相关性打分：标题命中权重最高，其次是正文出现次数与出现位置。
/// 没有上 BM25，先覆盖「标题 > 标签 > 正文」这层最容易被感知的差异。
fn match_score(title: &str, body: &str, needle: &str) -> f64 {
    let needle_lower = needle.to_lowercase();
    let title_lower = title.to_lowercase();
    let mut score = if title_lower == needle_lower {
        120.0
    } else if title_lower.starts_with(&needle_lower) {
        90.0
    } else if title_lower.contains(&needle_lower) {
        70.0
    } else {
        0.0
    };
    let body_lower = body.to_lowercase();
    let count = body_lower.matches(&needle_lower).count().min(6) as f64;
    score += count * 8.0;
    if let Some(position) = body_lower.find(&needle_lower) {
        score += (24.0 - position.min(24) as f64) * 0.5;
    }
    score
}

fn hit_score(hit: &GlobalHit, needle: &str) -> f64 {
    match hit.kind.as_str() {
        "card" => match_score(&hit.title, &hit.snippet, needle),
        "page" => match_score(&hit.title, &hit.snippet, needle),
        "tag" => match_score(hit.title.trim_start_matches('#'), "", needle),
        _ => match_score(&hit.title, "", needle),
    }
}

fn kind_rank(kind: &str) -> u8 {
    match kind {
        "card" => 0,
        "page" => 1,
        "document" => 2,
        "tag" => 3,
        _ => 4,
    }
}

/// FTS5 的 trigram 分词器至少要 3 个字符才能 MATCH；1–2 字退回 LIKE（保住「熵」这类单字查询）。
const FTS_MIN_CHARS: usize = 3;

/// 把用户输入包成 FTS5 短语，避免 `AND` / `*` / `:` 被当成查询语法；引号按 FTS5 规则成对转义。
fn fts_match_expression(needle: &str) -> String {
    format!("\"{}\"", needle.replace('"', "\"\""))
}

/// 1–2 字短词：只对 CJK 生效，避免把 "is" 拆成字母误命中英文单词。
fn short_fts_expression(needle: &str) -> String {
    let spaced = needle
        .chars()
        .map(|ch| ch.to_string())
        .collect::<Vec<_>>()
        .join(" ");
    format!("\"{}\"", spaced.replace('"', "\"\""))
}

fn is_cjk_short(needle: &str) -> bool {
    let mut count = 0;
    for ch in needle.chars() {
        count += 1;
        if count > 2 || (ch as u32) < 0x2E80 {
            return false;
        }
    }
    count > 0
}

/// 页内全文命中。short 走 char-level FTS，use_fts 走 trigram，否则 LIKE 全表扫。
fn query_page_hits(
    connection: &Connection,
    needle: &str,
    pattern: &str,
    use_fts: bool,
    short: bool,
    cap: i64,
) -> Result<Vec<GlobalHit>, String> {
    let sql = if short {
        "SELECT p.document_id, d.title, p.page, p.text
         FROM page_index p
         JOIN documents d ON d.id = p.document_id
         WHERE p.rowid IN (SELECT rowid FROM page_index_char_fts WHERE page_index_char_fts MATCH ?1)
           AND d.id NOT IN (SELECT document_id FROM document_trash)
           AND d.file_status = 'ready'
         ORDER BY d.updated_at DESC, p.page ASC LIMIT ?2"
    } else if use_fts {
        "SELECT p.document_id, d.title, p.page, p.text
         FROM page_index p
         JOIN documents d ON d.id = p.document_id
         WHERE p.rowid IN (SELECT rowid FROM page_index_fts WHERE page_index_fts MATCH ?1)
           AND d.id NOT IN (SELECT document_id FROM document_trash)
           AND d.file_status = 'ready'
         ORDER BY d.updated_at DESC, p.page ASC LIMIT ?2"
    } else {
        "SELECT p.document_id, d.title, p.page, p.text
         FROM page_index p
         JOIN documents d ON d.id = p.document_id
         WHERE p.text LIKE ?1 ESCAPE '\\'
           AND d.id NOT IN (SELECT document_id FROM document_trash)
           AND d.file_status = 'ready'
         ORDER BY d.updated_at DESC, p.page ASC LIMIT ?2"
    };
    let value = if short {
        short_fts_expression(needle)
    } else if use_fts {
        fts_match_expression(needle)
    } else {
        pattern.to_string()
    };
    let mut statement = connection.prepare(sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(rusqlite::params![value, cap], |row| {
            let document_id: String = row.get(0)?;
            let document_title: String = row.get(1)?;
            let page: u32 = row.get(2)?;
            let text: String = row.get(3)?;
            Ok(GlobalHit {
                kind: "page".into(),
                id: format!("{document_id}:{page}"),
                title: format!("{document_title} · 第 {page} 页"),
                snippet: match_snippet(&text, needle, 72),
                document_id: Some(document_id),
                notebook_id: None,
                page: Some(page),
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}

/// 手写本页的 OCR 索引命中，同样是 char-FTS / trigram / LIKE 三通道。
fn query_notebook_page_hits(
    connection: &Connection,
    needle: &str,
    pattern: &str,
    use_fts: bool,
    short: bool,
    cap: i64,
) -> Result<Vec<GlobalHit>, String> {
    let sql = if short {
        "SELECT npi.notebook_id, n.title, npi.page, npi.text
         FROM notebook_page_index npi
         JOIN notebooks n ON n.id = npi.notebook_id
         WHERE npi.rowid IN (SELECT rowid FROM notebook_page_index_char_fts WHERE notebook_page_index_char_fts MATCH ?1)
         ORDER BY n.updated_at DESC, npi.page ASC LIMIT ?2"
    } else if use_fts {
        "SELECT npi.notebook_id, n.title, npi.page, npi.text
         FROM notebook_page_index npi
         JOIN notebooks n ON n.id = npi.notebook_id
         WHERE npi.rowid IN (SELECT rowid FROM notebook_page_index_fts WHERE notebook_page_index_fts MATCH ?1)
         ORDER BY n.updated_at DESC, npi.page ASC LIMIT ?2"
    } else {
        "SELECT npi.notebook_id, n.title, npi.page, npi.text
         FROM notebook_page_index npi
         JOIN notebooks n ON n.id = npi.notebook_id
         WHERE npi.text LIKE ?1 ESCAPE '\\'
         ORDER BY n.updated_at DESC, npi.page ASC LIMIT ?2"
    };
    let value = if short {
        short_fts_expression(needle)
    } else if use_fts {
        fts_match_expression(needle)
    } else {
        pattern.to_string()
    };
    let mut statement = connection.prepare(sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(rusqlite::params![value, cap], |row| {
            let notebook_id: String = row.get(0)?;
            let notebook_title: String = row.get(1)?;
            let page: u32 = row.get(2)?;
            let text: String = row.get(3)?;
            Ok(GlobalHit {
                kind: "page".into(),
                id: format!("{notebook_id}:{page}"),
                title: format!("{notebook_title} · 第 {page} 页"),
                snippet: match_snippet(&text, needle, 72),
                document_id: None,
                notebook_id: Some(notebook_id),
                page: Some(page),
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}

pub fn search_global(
    connection: &Connection,
    query: &str,
    limit: i64,
) -> Result<Vec<GlobalHit>, String> {
    let needle = query.trim();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let cap = limit.clamp(1, 40);
    let pattern = format!("%{}%", escape_like(needle));
    let mut hits: Vec<GlobalHit> = Vec::new();

    let mut documents = connection
        .prepare(
            "SELECT id, title FROM documents
             WHERE title LIKE ?1 ESCAPE '\\'
               AND id NOT IN (SELECT document_id FROM document_trash)
             ORDER BY updated_at DESC LIMIT ?2",
        )
        .map_err(|error| error.to_string())?;
    let rows = documents
        .query_map(rusqlite::params![pattern, cap], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            Ok(GlobalHit {
                kind: "document".into(),
                id,
                snippet: String::new(),
                title: title.clone(),
                document_id: Some(row.get(0)?),
                notebook_id: None,
                page: Some(1),
            })
        })
        .map_err(|error| error.to_string())?;
    for row in rows.flatten() {
        hits.push(row);
    }

    let mut cards = connection
        .prepare(
            "SELECT c.id, c.question, c.excerpt, c.user_note, c.document_id, c.page
             FROM cards c
             WHERE NOT EXISTS (SELECT 1 FROM card_trash t WHERE t.card_id = c.id)
               AND (c.question LIKE ?1 ESCAPE '\\'
                 OR c.excerpt LIKE ?1 ESCAPE '\\'
                 OR c.user_note LIKE ?1 ESCAPE '\\')
               AND (c.document_id IS NULL
                 OR c.document_id NOT IN (SELECT document_id FROM document_trash))
             ORDER BY c.updated_at DESC LIMIT ?2",
        )
        .map_err(|error| error.to_string())?;
    let rows = cards
        .query_map(rusqlite::params![pattern, cap], |row| {
            let id: String = row.get(0)?;
            let question: String = row.get(1)?;
            let excerpt: String = row.get(2)?;
            let note: String = row.get(3)?;
            let document_id: Option<String> = row.get(4)?;
            let page: Option<u32> = row.get(5)?;
            let title = if question.trim().is_empty() {
                excerpt.trim().chars().take(30).collect::<String>()
            } else {
                question.trim().to_string()
            };
            let source = if excerpt.contains(needle) {
                excerpt.as_str()
            } else if note.contains(needle) {
                note.as_str()
            } else {
                question.as_str()
            };
            Ok(GlobalHit {
                kind: "card".into(),
                id,
                title: if title.is_empty() { "未命名卡片".into() } else { title },
                snippet: match_snippet(source, needle, 64),
                document_id,
                notebook_id: None,
                page,
            })
        })
        .map_err(|error| error.to_string())?;
    for row in rows.flatten() {
        hits.push(row);
    }

    let mut notebooks = connection
        .prepare(
            "SELECT id, title FROM notebooks WHERE title LIKE ?1 ESCAPE '\\'
             ORDER BY updated_at DESC LIMIT ?2",
        )
        .map_err(|error| error.to_string())?;
    let rows = notebooks
        .query_map(rusqlite::params![pattern, cap], |row| {
            Ok(GlobalHit {
                kind: "notebook".into(),
                id: row.get(0)?,
                title: row.get(1)?,
                snippet: String::new(),
                document_id: None,
                notebook_id: None,
                page: None,
            })
        })
        .map_err(|error| error.to_string())?;
    for row in rows.flatten() {
        hits.push(row);
    }

    // 页内全文：1–2 个 CJK 字走 char-FTS，≥3 字走 trigram；异常都退回 LIKE，保证不漏。
    let use_fts = needle.chars().count() >= FTS_MIN_CHARS;
    let short = is_cjk_short(needle);
    let page_hits = if short {
        query_page_hits(connection, needle, &pattern, false, true, cap)
            .or_else(|_| query_page_hits(connection, needle, &pattern, false, false, cap))?
    } else if use_fts {
        query_page_hits(connection, needle, &pattern, true, false, cap)
            .or_else(|_| query_page_hits(connection, needle, &pattern, false, false, cap))?
    } else {
        query_page_hits(connection, needle, &pattern, false, false, cap)?
    };
    hits.extend(page_hits);

    // 手写本页：OCR 索引（source 无需区分，识别过才有行）。
    let notebook_page_hits = if short {
        query_notebook_page_hits(connection, needle, &pattern, false, true, cap)
            .or_else(|_| query_notebook_page_hits(connection, needle, &pattern, false, false, cap))?
    } else if use_fts {
        query_notebook_page_hits(connection, needle, &pattern, true, false, cap)
            .or_else(|_| query_notebook_page_hits(connection, needle, &pattern, false, false, cap))?
    } else {
        query_notebook_page_hits(connection, needle, &pattern, false, false, cap)?
    };
    hits.extend(notebook_page_hits);

    // 标签：只统计回收站之外的卡片，避免点进去空空如也。
    let mut tags = connection
        .prepare(
            "SELECT ct.tag, COUNT(*) FROM card_tags ct
             JOIN cards c ON c.id = ct.card_id
             WHERE ct.tag LIKE ?1 ESCAPE '\\'
               AND NOT EXISTS (SELECT 1 FROM card_trash t WHERE t.card_id = c.id)
               AND (c.document_id IS NULL
                 OR c.document_id NOT IN (SELECT document_id FROM document_trash))
             GROUP BY ct.tag
             ORDER BY COUNT(*) DESC, ct.tag ASC LIMIT ?2",
        )
        .map_err(|error| error.to_string())?;
    let rows = tags
        .query_map(rusqlite::params![pattern, cap], |row| {
            let tag: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            Ok(GlobalHit {
                kind: "tag".into(),
                id: tag.clone(),
                title: format!("#{tag}"),
                snippet: format!("{count} 张卡片使用这个标签"),
                document_id: None,
                notebook_id: None,
                page: None,
            })
        })
        .map_err(|error| error.to_string())?;
    for row in rows.flatten() {
        hits.push(row);
    }

    // 组内按相关性排序（组顺序仍按 卡片 → 页面 → 文档 → 标签 → 笔记本）。
    hits.sort_by(|a, b| {
        kind_rank(&a.kind)
            .cmp(&kind_rank(&b.kind))
            .then(
                hit_score(b, needle)
                    .partial_cmp(&hit_score(a, needle))
                    .unwrap_or(std::cmp::Ordering::Equal),
            )
            .then(a.title.cmp(&b.title))
    });

    Ok(hits)
}

#[tauri::command]
pub fn cleanup_orphan_index(
    state: State<'_, AppState>,
) -> Result<page_index::IndexCleanup, String> {
    page_index::cleanup_orphans(&state)
}

#[tauri::command]
pub fn save_page_index(
    state: State<'_, AppState>,
    document_id: String,
    pages: Vec<page_index::PageIndexInput>,
) -> Result<u32, String> {
    page_index::save(&state, &document_id, pages)
}

#[tauri::command]
pub fn save_notebook_page_index(
    state: State<'_, AppState>,
    notebook_id: String,
    pages: Vec<page_index::NotebookPageIndexInput>,
) -> Result<u32, String> {
    page_index::save_notebook(&state, &notebook_id, pages)
}

#[tauri::command]
pub fn list_notebook_page_index(
    state: State<'_, AppState>,
    notebook_id: String,
) -> Result<Vec<page_index::NotebookPageIndexState>, String> {
    page_index::list_notebook_pages(&state, &notebook_id)
}

#[tauri::command]
pub fn list_board_positions(state: State<'_, AppState>) -> Result<Vec<board::BoardPosition>, String> {
    board::list(&state)
}

#[tauri::command]
pub fn save_board_positions(
    state: State<'_, AppState>,
    entries: Vec<board::BoardPositionInput>,
) -> Result<u32, String> {
    board::save(&state, entries)
}

#[tauri::command]
pub fn page_index_stats(state: State<'_, AppState>) -> Result<page_index::PageIndexStats, String> {
    page_index::stats(&state)
}

#[tauri::command]
pub fn list_page_index_pages(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<u32>, String> {
    page_index::list_pages(&state, &document_id)
}

#[tauri::command]
pub fn global_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<GlobalHit>, String> {
    let connection = state.db()?;
    search_global(&connection, &query, limit.unwrap_or(12) as i64)
}

/// 手写本导出 PDF 的入参：每页一张 JPEG（前端 Canvas 渲染）。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookPdfPage {
    pub width: u32,
    pub height: u32,
    pub base64: String,
    /// 不可见文字层（可选）：OCR 行盒 + 文字，让导出的 PDF 可搜索。
    #[serde(default)]
    pub lines: Vec<pdf::PdfTextLine>,
}

/// 把若干页 JPEG 写成一个 PDF（A4，逐页全幅）。
#[tauri::command]
pub fn save_notebook_pdf(
    destination: String,
    pages: Vec<NotebookPdfPage>,
) -> Result<String, String> {
    if pages.is_empty() {
        return Err("没有可导出的页面".into());
    }
    let target = std::path::PathBuf::from(&destination);
    if !target.is_absolute() {
        return Err("导出路径必须是绝对路径".into());
    }
    let is_pdf = target
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if !is_pdf {
        return Err("手写本 PDF 需要 .pdf 扩展名".into());
    }
    let mut images = Vec::with_capacity(pages.len());
    for (index, page) in pages.iter().enumerate() {
        let jpeg = decode_base64(&page.base64, &format!("第 {} 页", index + 1))?;
        images.push(pdf::PdfImagePage {
            width: page.width,
            height: page.height,
            jpeg,
            lines: page.lines.clone(),
        });
    }
    let bytes = pdf::build_pdf(&images)?;
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("无法创建目录：{error}"))?;
    }
    std::fs::write(&target, bytes).map_err(|error| format!("写入失败：{error}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// 导出文件：单张图片直接写，多个文件自动打成 zip。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFile {
    pub name: String,
    /// PNG / JPEG 的 base64（不含 data: 前缀）。
    pub base64: String,
}

fn decode_base64(input: &str, name: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(input.trim())
        .map_err(|error| format!("{name} 不是有效的 base64：{error}"))
}

fn safe_file_name(name: &str, index: usize) -> String {
    let base = std::path::Path::new(name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|ch| if ch.is_alphanumeric() || ch == '.' || ch == '-' || ch == '_' || ch == ' ' { ch } else { '_' })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        format!("image-{}.png", index + 1)
    } else {
        trimmed.to_string()
    }
}

/// 把前端渲染好的图片写盘；多个文件时 destination 必须是 .zip。
#[tauri::command]
pub fn save_export_files(
    destination: String,
    files: Vec<ExportFile>,
) -> Result<String, String> {
    use std::io::Write;
    if files.is_empty() {
        return Err("没有可导出的内容".into());
    }
    let target = std::path::PathBuf::from(&destination);
    if !target.is_absolute() {
        return Err("导出路径必须是绝对路径".into());
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("无法创建目录：{error}"))?;
    }
    let is_zip = target
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("zip"))
        .unwrap_or(false);

    if !is_zip {
        if files.len() != 1 {
            return Err("多个文件必须保存为 .zip".into());
        }
        let bytes = decode_base64(&files[0].base64, &files[0].name)?;
        std::fs::write(&target, bytes).map_err(|error| format!("写入失败：{error}"))?;
        return Ok(target.to_string_lossy().to_string());
    }

    let output = std::fs::File::create(&target).map_err(|error| format!("无法创建压缩包：{error}"))?;
    let mut zip = zip::ZipWriter::new(output);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let mut used: Vec<String> = Vec::new();
    for (index, file) in files.iter().enumerate() {
        let mut name = safe_file_name(&file.name, index);
        if used.contains(&name) {
            let stem = std::path::Path::new(&name).file_stem().and_then(|value| value.to_str()).unwrap_or("image").to_string();
            let ext = std::path::Path::new(&name).extension().and_then(|value| value.to_str()).unwrap_or("png").to_string();
            name = format!("{stem}-{}.{ext}", index + 1);
        }
        used.push(name.clone());
        let bytes = decode_base64(&file.base64, &file.name)?;
        zip.start_file(name, options).map_err(|error| format!("写入压缩包失败：{error}"))?;
        zip.write_all(&bytes).map_err(|error| format!("写入压缩包失败：{error}"))?;
    }
    zip.finish().map_err(|error| format!("压缩包收尾失败：{error}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_tag_stats(state: State<'_, AppState>) -> Result<Vec<cards::TagStat>, String> {
    cards::list_tag_stats(&state)
}

#[tauri::command]
pub fn rename_tag(state: State<'_, AppState>, from: String, to: String) -> Result<u32, String> {
    cards::rename_tag(&state, from, to)
}

#[tauri::command]
pub fn delete_tag(state: State<'_, AppState>, tag: String) -> Result<u32, String> {
    cards::delete_tag(&state, tag)
}

#[tauri::command]
pub fn list_card_links(state: State<'_, AppState>) -> Result<Vec<models::CardLink>, String> {
    cards::list_card_links(&state)
}

#[tauri::command]
pub fn create_card_link(
    state: State<'_, AppState>,
    source_card_id: String,
    target_card_id: String,
) -> Result<models::CardLink, String> {
    cards::create_card_link(&state, source_card_id, target_card_id)
}

#[tauri::command]
pub fn delete_card_link(state: State<'_, AppState>, id: String) -> Result<(), String> {
    cards::delete_card_link(&state, id)
}

#[tauri::command]
pub fn list_page_inks(
    state: State<'_, AppState>,
    document_id: String,
    pages: Vec<i64>,
) -> Result<Vec<models::PageInk>, String> {
    cards::list_page_inks(&state, document_id, pages)
}

#[tauri::command]
pub fn create_page_ink(
    state: State<'_, AppState>,
    document_id: String,
    page: u32,
    bbox: models::NormalizedBBox,
    style: serde_json::Value,
) -> Result<models::PageInk, String> {
    cards::create_page_ink(&state, document_id, page, bbox, style)
}

#[tauri::command]
pub fn delete_page_ink(state: State<'_, AppState>, id: String) -> Result<(), String> {
    cards::delete_page_ink(&state, id)
}

#[tauri::command]
pub fn merge_cards(
    state: State<'_, AppState>,
    card_ids: Vec<String>,
) -> Result<models::Card, String> {
    cards::merge_cards(&state, card_ids)
}

#[tauri::command]
pub fn update_document_progress(
    state: State<'_, AppState>,
    id: String,
    last_page: i64,
) -> Result<i64, String> {
    documents::update_document_progress(&state, id, last_page)
}

#[tauri::command(async)]
pub fn verify_document(state: State<'_, AppState>, id: String) -> Result<models::Document, String> {
    documents::verify_document(&state, id)
}

#[tauri::command(async)]
pub fn relocate_document(
    state: State<'_, AppState>,
    id: String,
    source_path: String,
) -> Result<models::Document, String> {
    documents::relocate_document(&state, id, source_path)
}

#[tauri::command(async)]
pub fn delete_document(
    state: State<'_, AppState>,
    id: String,
    keep_cards: bool,
) -> Result<(), String> {
    documents::delete_document(&state, id, keep_cards)
}

#[tauri::command]
pub fn rename_document(
    state: State<'_, AppState>,
    id: String,
    title: String,
) -> Result<models::Document, String> {
    documents::rename_document(&state, id, title)
}

#[tauri::command]
pub fn trash_document(state: State<'_, AppState>, id: String) -> Result<(), String> {
    documents::trash_document(&state, id)
}

#[tauri::command]
pub fn list_trashed_documents(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<Vec<documents::TrashedDocument>, String> {
    documents::list_trashed_documents(&state, limit)
}

#[tauri::command]
pub fn restore_document(state: State<'_, AppState>, id: String) -> Result<models::Document, String> {
    documents::restore_document(&state, id)
}

#[tauri::command]
pub fn purge_document(state: State<'_, AppState>, id: String) -> Result<(), String> {
    documents::purge_document(&state, id)
}

/// 清理过期文档回收站（默认 30 天），返回删除数量。
#[tauri::command(async)]
pub fn purge_expired_document_trash(
    state: State<'_, AppState>,
    days: Option<u32>,
) -> Result<u32, String> {
    documents::purge_expired_document_trash(&state, days.unwrap_or(30))
}

#[tauri::command(async)]
pub fn export_backup(
    state: State<'_, AppState>,
    destination_path: String,
) -> Result<models::BackupResult, String> {
    backup::export_backup(&state, destination_path)
}

#[tauri::command(async)]
pub fn export_document_bundle(
    state: State<'_, AppState>,
    document_id: String,
    destination_path: String,
) -> Result<models::BackupResult, String> {
    backup::export_document_bundle(&state, document_id, destination_path)
}

#[tauri::command(async)]
pub fn import_backup(
    state: State<'_, AppState>,
    source_path: String,
    mode: String,
) -> Result<models::BackupResult, String> {
    backup::import_backup(&state, source_path, mode)
}

#[tauri::command(async)]
pub fn auto_backup(state: State<'_, AppState>) -> Result<String, String> {
    backup::auto_backup(&state)
}

/// 把前端渲染崩溃（错误消息 + React 组件栈）追加到本地日志，便于离线诊断。
#[tauri::command(async)]
pub fn append_crash_log(state: State<'_, AppState>, payload: String) -> Result<String, String> {
    let logs_dir = state.data_dir.join("logs");
    std::fs::create_dir_all(&logs_dir).map_err(|error| error.to_string())?;
    let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let path = logs_dir.join(format!("crash-{timestamp}.log"));
    // 追加而非覆盖：同一秒内多次崩溃都要留痕。
    use std::io::Write as _;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| error.to_string())?;
    writeln!(file, "{payload}").map_err(|error| error.to_string())?;
    // 只保留最近 20 份崩溃日志，避免无限增长。
    let mut crashes: Vec<std::path::PathBuf> = std::fs::read_dir(&logs_dir)
        .map_err(|error| error.to_string())?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.starts_with("crash-") && value.ends_with(".log"))
                .unwrap_or(false)
        })
        .collect();
    crashes.sort();
    while crashes.len() > 20 {
        let oldest = crashes.remove(0);
        let _ = std::fs::remove_file(oldest);
    }
    Ok(path.to_string_lossy().into_owned())
}

/// 检查 GitHub Releases 是否有新版本（启动后自动调用 + 设置里手动调用）。
#[tauri::command]
pub async fn check_for_update() -> Result<update::UpdateInfo, String> {
    update::check_for_update().await
}

/// 当前应用版本号（设置页展示用，不联网）。
#[tauri::command(async)]
pub fn get_app_version() -> String {
    update::current_version().to_string()
}

/// 下载更新安装包，过程通过 `update-download-progress` 事件报告进度，
/// 完成后校验 SHA-256 再落盘，返回本地 DMG 路径。
#[tauri::command]
pub async fn download_update(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    info: update::UpdateInfo,
) -> Result<String, String> {
    update::download_update(&app, &state, &info).await
}

/// 打开已下载并校验过的 DMG 安装器（挂载后由用户拖入 Applications）。
#[tauri::command(async)]
pub fn open_update_installer(path: String) -> Result<(), String> {
    update::open_installer(&path)
}

/// 打开安装器后退出应用：运行中的 PDFNote.app 会让 Finder 判定「正在使用中」，
/// 拖进 Applications 覆盖安装会失败。前端先提示再调用这里。
#[tauri::command(async)]
pub fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn list_notebooks(state: State<'_, AppState>) -> Result<Vec<models::Notebook>, String> {
    notebooks::list_notebooks(&state)
}

#[tauri::command]
pub fn create_notebook(
    state: State<'_, AppState>,
    input: models::CreateNotebookInput,
) -> Result<models::Notebook, String> {
    notebooks::create_notebook(&state, input)
}

#[tauri::command]
pub fn update_notebook(
    state: State<'_, AppState>,
    input: models::UpdateNotebookInput,
) -> Result<models::Notebook, String> {
    notebooks::update_notebook(&state, input)
}

#[tauri::command]
pub fn delete_notebook(state: State<'_, AppState>, id: String) -> Result<(), String> {
    notebooks::delete_notebook(&state, id)
}

#[tauri::command]
pub fn set_notebook_page_count(
    state: State<'_, AppState>,
    notebook_id: String,
    count: u32,
) -> Result<models::Notebook, String> {
    notebooks::set_notebook_page_count(&state, notebook_id, count)
}

#[tauri::command]
pub fn insert_notebook_page(
    state: State<'_, AppState>,
    notebook_id: String,
    page: u32,
) -> Result<models::Notebook, String> {
    notebooks::insert_notebook_page(&state, notebook_id, page)
}

#[tauri::command]
pub fn delete_notebook_page(
    state: State<'_, AppState>,
    notebook_id: String,
    page: u32,
) -> Result<models::Notebook, String> {
    notebooks::delete_notebook_page(&state, notebook_id, page)
}

#[tauri::command]
pub fn move_notebook_page(
    state: State<'_, AppState>,
    notebook_id: String,
    from_page: u32,
    to_page: u32,
) -> Result<models::Notebook, String> {
    notebooks::move_notebook_page(&state, notebook_id, from_page, to_page)
}

#[tauri::command]
pub fn list_layers(
    state: State<'_, AppState>,
    scope: String,
    owner_id: String,
) -> Result<Vec<models::Layer>, String> {
    notebooks::list_layers(&state, scope, owner_id)
}

#[tauri::command]
pub fn reorder_layers(
    state: State<'_, AppState>,
    scope: String,
    owner_id: String,
    ordered_ids: Vec<String>,
) -> Result<Vec<models::Layer>, String> {
    notebooks::reorder_layers(&state, scope, owner_id, ordered_ids)
}

#[tauri::command]
pub fn create_layer(
    state: State<'_, AppState>,
    input: models::CreateLayerInput,
) -> Result<models::Layer, String> {
    notebooks::create_layer(&state, input)
}

#[tauri::command]
pub fn update_layer(
    state: State<'_, AppState>,
    input: models::UpdateLayerInput,
) -> Result<models::Layer, String> {
    notebooks::update_layer(&state, input)
}

#[tauri::command]
pub fn delete_layer(state: State<'_, AppState>, id: String) -> Result<(), String> {
    notebooks::delete_layer(&state, id)
}

#[tauri::command]
pub fn move_notebook_inks(
    state: State<'_, AppState>,
    notebook_id: String,
    ids: Vec<String>,
    dx: f64,
    dy: f64,
) -> Result<(), String> {
    notebooks::move_notebook_inks(&state, notebook_id, ids, dx, dy)
}

#[tauri::command]
pub fn move_notebook_inks_layer(
    state: State<'_, AppState>,
    notebook_id: String,
    ids: Vec<String>,
    layer_id: String,
) -> Result<(), String> {
    notebooks::move_notebook_inks_layer(&state, notebook_id, ids, layer_id)
}

#[tauri::command]
pub fn list_notebook_inks(
    state: State<'_, AppState>,
    notebook_id: String,
) -> Result<Vec<models::NotebookInk>, String> {
    notebooks::list_notebook_inks(&state, notebook_id)
}

#[tauri::command]
pub fn create_notebook_ink(
    state: State<'_, AppState>,
    input: models::CreateNotebookInkInput,
) -> Result<models::NotebookInk, String> {
    notebooks::create_notebook_ink(&state, input)
}

#[tauri::command]
pub fn delete_notebook_ink(state: State<'_, AppState>, id: String) -> Result<(), String> {
    notebooks::delete_notebook_ink(&state, id)
}

#[tauri::command]
pub fn list_canvas_inks(
    state: State<'_, AppState>,
    canvas_id: String,
) -> Result<Vec<models::CanvasInk>, String> {
    canvas_layers::list_canvas_inks(&state, canvas_id)
}

#[tauri::command]
pub fn create_canvas_ink(
    state: State<'_, AppState>,
    input: models::CreateCanvasInkInput,
) -> Result<models::CanvasInk, String> {
    canvas_layers::create_canvas_ink(&state, input)
}

#[tauri::command]
pub fn delete_canvas_ink(state: State<'_, AppState>, id: String) -> Result<(), String> {
    canvas_layers::delete_canvas_ink(&state, id)
}

#[tauri::command]
pub fn list_layer_members(
    state: State<'_, AppState>,
    canvas_id: String,
) -> Result<Vec<models::LayerMember>, String> {
    canvas_layers::list_layer_members(&state, canvas_id)
}

#[tauri::command]
pub fn set_card_layer(
    state: State<'_, AppState>,
    input: models::SetCardLayerInput,
) -> Result<(), String> {
    canvas_layers::set_card_layer(&state, input)
}

#[cfg(test)]
mod tests {
    use super::{escape_like, export_markdown, match_snippet, save_export_files, save_notebook_pdf, ExportFile, NotebookPdfPage};

    fn png_base64() -> String {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode([0x89, b'P', b'N', b'G', 1, 2, 3])
    }

    #[test]
    fn escape_like_handles_wildcards() {
        assert_eq!(escape_like("100%"), "100\\%");
        assert_eq!(escape_like("a_b"), "a\\_b");
        assert_eq!(escape_like("c:\\tmp"), "c:\\\\tmp");
        assert_eq!(escape_like("熵"), "熵");
    }

    #[test]
    fn match_snippet_centers_on_hit_and_marks_truncation() {
        let text = "前面很长的一段铺垫".repeat(10) + "关键概念在这里" + &"后面也很长".repeat(10);
        let snippet = match_snippet(&text, "关键概念", 20);
        assert!(snippet.contains("关键概念"), "{snippet}");
        assert!(snippet.starts_with('…') && snippet.ends_with('…'), "{snippet}");
        assert!(snippet.chars().count() <= 24, "{snippet}");

        assert_eq!(match_snippet("没有命中的短文本", "别的", 40), "没有命中的短文本");
        assert_eq!(match_snippet("", "x", 10), "");
    }

    #[test]
    fn save_export_writes_single_png_and_rejects_multi_without_zip() {
        let directory = std::env::temp_dir().join(format!("pdfnote-export-{}", uuid::Uuid::new_v4()));
        let target = directory.join("page-1.png");
        save_export_files(
            target.to_string_lossy().to_string(),
            vec![ExportFile { name: "第 1 页.png".into(), base64: png_base64() }],
        )
        .unwrap();
        let bytes = std::fs::read(&target).unwrap();
        assert_eq!(bytes.len(), 7);

        let error = save_export_files(
            directory.join("two.png").to_string_lossy().to_string(),
            vec![
                ExportFile { name: "a.png".into(), base64: png_base64() },
                ExportFile { name: "b.png".into(), base64: png_base64() },
            ],
        )
        .unwrap_err();
        assert!(error.contains("zip"), "多文件应提示 zip：{error}");

        assert!(save_export_files(
            "relative/out.png".into(),
            vec![ExportFile { name: "a.png".into(), base64: png_base64() }]
        )
        .is_err());
        assert!(save_export_files(
            target.to_string_lossy().to_string(),
            vec![ExportFile { name: "坏.png".into(), base64: "不是base64".into() }]
        )
        .is_err());
    }

    #[test]
    fn saves_notebook_pdf_with_page_count_and_extension_checks() {
        let base64 = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAJ/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwAqn//Z";
        let directory = std::env::temp_dir().join(format!("pdfnote-pdf-{}", uuid::Uuid::new_v4()));
        let target = directory.join("notebook.pdf");
        save_notebook_pdf(
            target.to_string_lossy().to_string(),
            vec![
                NotebookPdfPage { width: 1, height: 1, base64: base64.into(), lines: Vec::new() },
                NotebookPdfPage { width: 1, height: 1, base64: base64.into(), lines: Vec::new() },
            ],
        )
        .unwrap();
        let bytes = std::fs::read(&target).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.starts_with("%PDF-1.4"));
        assert!(text.contains("/Count 2"));

        let wrong = save_notebook_pdf(
            directory.join("notebook.png").to_string_lossy().to_string(),
            vec![NotebookPdfPage { width: 1, height: 1, base64: base64.into(), lines: Vec::new() }],
        )
        .unwrap_err();
        assert!(wrong.contains(".pdf"));

        assert!(save_notebook_pdf(
            target.to_string_lossy().to_string(),
            vec![NotebookPdfPage { width: 1, height: 1, base64: "坏数据".into(), lines: Vec::new() }]
        )
        .is_err());
        assert!(save_notebook_pdf(target.to_string_lossy().to_string(), vec![]).is_err());

        // 带文字层：命令层要把 lines 透传给 PDF 写入器。
        let layered = directory.join("layered.pdf");
        save_notebook_pdf(
            layered.to_string_lossy().to_string(),
            vec![NotebookPdfPage {
                width: 1,
                height: 1,
                base64: base64.into(),
                lines: vec![crate::pdf::PdfTextLine {
                    text: "手写笔记".into(),
                    x: 0.1,
                    y: 0.2,
                    width: 0.5,
                    height: 0.05,
                    words: Vec::new(),
                }],
            }],
        )
        .unwrap();
        let layered_text = std::fs::read_to_string(&layered).unwrap_or_else(|_| {
            String::from_utf8_lossy(&std::fs::read(&layered).unwrap()).to_string()
        });
        assert!(layered_text.contains("/Subtype /Type0"), "缺 Type0 字体");
        assert!(layered_text.contains("<624B51997B148BB0>"), "文字层没写入十六进制");

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn save_export_zips_multiple_images_with_safe_names() {
        let directory = std::env::temp_dir().join(format!("pdfnote-export-{}", uuid::Uuid::new_v4()));
        let target = directory.join("notebook.zip");
        save_export_files(
            target.to_string_lossy().to_string(),
            vec![
                ExportFile { name: "第 1 页.png".into(), base64: png_base64() },
                ExportFile { name: "../第 2 页.png".into(), base64: png_base64() },
                ExportFile { name: "第 2 页.png".into(), base64: png_base64() },
            ],
        )
        .unwrap();
        let file = std::fs::File::open(&target).unwrap();
        let mut zip = zip::ZipArchive::new(file).unwrap();
        assert_eq!(zip.len(), 3);
        let names: Vec<String> = (0..zip.len())
            .map(|index| zip.by_index(index).unwrap().name().to_string())
            .collect();
        assert!(names.iter().all(|name| !name.contains("..")), "不能出现路径穿越：{names:?}");
        assert!(names.iter().any(|name| name.contains("第 1 页")), "{names:?}");
        assert_eq!(names.len(), 3, "重名要自动加序号：{names:?}");
    }

    #[test]
    fn export_markdown_writes_md_and_rejects_other_extensions() {
        let directory =
            std::env::temp_dir().join(format!("pdfnote-export-{}", uuid::Uuid::new_v4()));
        let target = directory.join("outline.md");
        export_markdown(
            target.to_string_lossy().into_owned(),
            "# 标题\n\n- 卡片\n".into(),
        )
        .unwrap();
        let written = std::fs::read_to_string(&target).unwrap();
        assert!(written.contains("# 标题"));
        assert!(written.contains("- 卡片"));

        let error = export_markdown(
            directory.join("outline.txt").to_string_lossy().into_owned(),
            "content".into(),
        )
        .unwrap_err();
        assert!(error.contains(".md"));

        let empty =
            export_markdown(target.to_string_lossy().into_owned(), "   ".into()).unwrap_err();
        assert!(empty.contains("为空"));
        let _ = std::fs::remove_dir_all(&directory);
    }
}

#[tauri::command]
pub fn get_reading_state(
    state: State<'_, AppState>,
    input: reading::DocumentRefInput,
) -> Result<reading::ReadingState, String> {
    reading::get_reading_state(&state, &input.document_id)
}

#[tauri::command]
pub fn set_reading_pass(
    state: State<'_, AppState>,
    input: reading::SetReadingPassInput,
) -> Result<reading::ReadingState, String> {
    reading::set_reading_pass(&state, &input.document_id, input.pass)
}

#[tauri::command]
pub fn save_toc_json(
    state: State<'_, AppState>,
    input: reading::SaveTocJsonInput,
) -> Result<reading::ReadingState, String> {
    reading::save_toc_json(&state, &input.document_id, &input.toc_json)
}

#[tauri::command]
pub fn add_reading_time(
    state: State<'_, AppState>,
    input: reading::AddReadingTimeInput,
) -> Result<(), String> {
    reading::add_reading_time(&state, &input.document_id, &input.day, input.seconds)
}

#[tauri::command]
pub fn get_reading_stats(
    state: State<'_, AppState>,
    input: reading::ReadingStatsInput,
) -> Result<reading::ReadingStats, String> {
    reading::get_reading_stats(&state, &input.day, &input.year_start)
}

#[tauri::command]
pub fn get_reading_days(
    state: State<'_, AppState>,
    start_day: String,
    end_day: String,
) -> Result<Vec<reading::ReadingDay>, String> {
    reading::get_reading_days(&state, &start_day, &end_day)
}

#[tauri::command]
pub fn save_recall_note(
    state: State<'_, AppState>,
    input: reading::SaveRecallNoteInput,
) -> Result<reading::ReadingState, String> {
    reading::save_recall_note(&state, &input.document_id, &input.note)
}


#[cfg(test)]
mod search_score_tests {
    use super::match_score;

    #[test]
    fn title_hits_outrank_body_hits() {
        let exact = match_score("熵", "", "熵");
        let prefix = match_score("熵增定律", "", "熵");
        let contains = match_score("什么是熵增", "", "熵");
        let body = match_score("热力学第二定律", "熵是不确定性的度量", "熵");
        assert!(exact > prefix, "{exact} <= {prefix}");
        assert!(prefix > contains, "{prefix} <= {contains}");
        assert!(contains > body, "{contains} <= {body}");
    }

    #[test]
    fn repeated_body_hits_raise_score() {
        let once = match_score("标题", "熵", "熵");
        let many = match_score("标题", "熵 熵 熵 熵", "熵");
        assert!(many > once, "{many} <= {once}");
    }
}
