use crate::{
    models::{
        layer_from_row, notebook_from_row, notebook_ink_from_row, now, CreateLayerInput,
        CreateNotebookInkInput, CreateNotebookInput, Layer, Notebook, NotebookInk,
        UpdateLayerInput, UpdateNotebookInput, LAYER_COLUMNS, NOTEBOOK_COLUMNS,
        NOTEBOOK_INK_COLUMNS,
    },
    state::AppState,
};
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

const PAPER_STYLES: [&str; 4] = ["blank", "lined", "grid", "dot"];
const LAYER_SCOPES: [&str; 3] = ["notebook", "canvas", "mindmap"];
const MAX_INKS: usize = 20_000;

fn validate_paper(paper: &str) -> Result<(), String> {
    if PAPER_STYLES.contains(&paper) {
        Ok(())
    } else {
        Err(format!("unsupported paper style: {paper}"))
    }
}

fn validate_scope(scope: &str) -> Result<(), String> {
    if LAYER_SCOPES.contains(&scope) {
        Ok(())
    } else {
        Err(format!("unsupported layer scope: {scope}"))
    }
}

fn notebook_exists(connection: &Connection, id: &str) -> Result<bool, String> {
    connection
        .query_row("SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?1)", params![id], |row| row.get(0))
        .map_err(|error| error.to_string())
}

fn get_notebook(connection: &Connection, id: &str) -> Result<Notebook, String> {
    connection
        .query_row(
            &format!("SELECT {NOTEBOOK_COLUMNS} FROM notebooks WHERE id = ?1"),
            params![id],
            notebook_from_row,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "notebook not found".into())
}

pub fn list_notebooks(state: &AppState) -> Result<Vec<Notebook>, String> {
    let database = state.db()?;
    let mut statement = database
        .prepare(&format!(
            "SELECT {NOTEBOOK_COLUMNS} FROM notebooks ORDER BY updated_at DESC, id"
        ))
        .map_err(|error| error.to_string())?;
    let notebooks = statement
        .query_map([], notebook_from_row)
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(notebooks)
}

/// 新本子自带一个「图层 1」：空笔记本也能直接落笔，不用先建图层。
pub fn create_notebook(state: &AppState, input: CreateNotebookInput) -> Result<Notebook, String> {
    let title = input.title.trim();
    if title.is_empty() {
        return Err("notebook title cannot be empty".into());
    }
    validate_paper(&input.paper)?;
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let id = Uuid::new_v4().to_string();
    let timestamp = now();
    transaction
        .execute(
            "INSERT INTO notebooks (id, title, paper, page_count, created_at, updated_at) VALUES (?1, ?2, ?3, 4, ?4, ?4)",
            params![id, title, input.paper, timestamp],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "INSERT INTO layers (id, scope, owner_id, name, visible, locked, sort_order, created_at)
             VALUES (?1, 'notebook', ?2, '图层 1', 1, 0, 0, ?3)",
            params![Uuid::new_v4().to_string(), id, timestamp],
        )
        .map_err(|error| error.to_string())?;
    let notebook = get_notebook(&transaction, &id)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(notebook)
}

pub fn update_notebook(state: &AppState, input: UpdateNotebookInput) -> Result<Notebook, String> {
    let title = input.title.trim();
    if title.is_empty() {
        return Err("notebook title cannot be empty".into());
    }
    validate_paper(&input.paper)?;
    let database = state.db()?;
    let affected = database
        .execute(
            "UPDATE notebooks SET title = ?1, paper = ?2, updated_at = ?3 WHERE id = ?4",
            params![title, input.paper, now(), input.id],
        )
        .map_err(|error| error.to_string())?;
    if affected == 0 {
        return Err("notebook not found".into());
    }
    get_notebook(&database, &input.id)
}

const MAX_NOTEBOOK_PAGES: u32 = 60;

fn page_in_range(page: u32, count: u32) -> Result<(), String> {
    if page == 0 || page > count {
        return Err("页码超出范围".into());
    }
    Ok(())
}

/// 只允许增加页数：自动加纸用；减少必须走删页，否则墨迹会落在页外。
pub fn set_notebook_page_count(
    state: &AppState,
    notebook_id: String,
    count: u32,
) -> Result<Notebook, String> {
    if count == 0 || count > MAX_NOTEBOOK_PAGES {
        return Err(format!("页数必须在 1–{MAX_NOTEBOOK_PAGES} 之间"));
    }
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let current: u32 = transaction
        .query_row(
            "SELECT page_count FROM notebooks WHERE id = ?1",
            params![notebook_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if count < current {
        return Err("页数只能增加；删页请用删除页面".into());
    }
    transaction
        .execute(
            "UPDATE notebooks SET page_count = ?1, updated_at = ?2 WHERE id = ?3",
            params![count, now(), notebook_id],
        )
        .map_err(|error| error.to_string())?;
    let notebook = get_notebook(&transaction, &notebook_id)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(notebook)
}

/// 在 `page` 前插入一页；该页及之后的墨迹整体后移。
pub fn insert_notebook_page(
    state: &AppState,
    notebook_id: String,
    page: u32,
) -> Result<Notebook, String> {
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let count: u32 = transaction
        .query_row(
            "SELECT page_count FROM notebooks WHERE id = ?1",
            params![notebook_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if page == 0 || page > count + 1 {
        return Err("插入位置超出范围".into());
    }
    if count >= MAX_NOTEBOOK_PAGES {
        return Err(format!("最多 {MAX_NOTEBOOK_PAGES} 页"));
    }
    transaction
        .execute(
            "UPDATE notebook_inks SET page = page + 1 WHERE notebook_id = ?1 AND page >= ?2",
            params![notebook_id, page],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE notebooks SET page_count = page_count + 1, updated_at = ?1 WHERE id = ?2",
            params![now(), notebook_id],
        )
        .map_err(|error| error.to_string())?;
    let notebook = get_notebook(&transaction, &notebook_id)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(notebook)
}

/// 删除一页及其墨迹；后面的页整体前移。至少保留一页。
pub fn delete_notebook_page(
    state: &AppState,
    notebook_id: String,
    page: u32,
) -> Result<Notebook, String> {
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let count: u32 = transaction
        .query_row(
            "SELECT page_count FROM notebooks WHERE id = ?1",
            params![notebook_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if count <= 1 {
        return Err("至少保留一页".into());
    }
    page_in_range(page, count)?;
    transaction
        .execute(
            "DELETE FROM notebook_inks WHERE notebook_id = ?1 AND page = ?2",
            params![notebook_id, page],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE notebook_inks SET page = page - 1 WHERE notebook_id = ?1 AND page > ?2",
            params![notebook_id, page],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE notebooks SET page_count = page_count - 1, updated_at = ?1 WHERE id = ?2",
            params![now(), notebook_id],
        )
        .map_err(|error| error.to_string())?;
    let notebook = get_notebook(&transaction, &notebook_id)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(notebook)
}

/// 把整页墨迹搬到另一个页序位置；页数不变。
pub fn move_notebook_page(
    state: &AppState,
    notebook_id: String,
    from: u32,
    to: u32,
) -> Result<Notebook, String> {
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let count: u32 = transaction
        .query_row(
            "SELECT page_count FROM notebooks WHERE id = ?1",
            params![notebook_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    page_in_range(from, count)?;
    page_in_range(to, count)?;
    if from != to {
        // 60 页上限内 100000 不会与真实页冲突。
        transaction
            .execute(
                "UPDATE notebook_inks SET page = 100000 WHERE notebook_id = ?1 AND page = ?2",
                params![notebook_id, from],
            )
            .map_err(|error| error.to_string())?;
        if from < to {
            transaction
                .execute(
                    "UPDATE notebook_inks SET page = page - 1 WHERE notebook_id = ?1 AND page > ?2 AND page <= ?3",
                    params![notebook_id, from, to],
                )
                .map_err(|error| error.to_string())?;
        } else {
            transaction
                .execute(
                    "UPDATE notebook_inks SET page = page + 1 WHERE notebook_id = ?1 AND page >= ?2 AND page < ?3",
                    params![notebook_id, to, from],
                )
                .map_err(|error| error.to_string())?;
        }
        transaction
            .execute(
                "UPDATE notebook_inks SET page = ?1 WHERE notebook_id = ?2 AND page = 100000",
                params![to, notebook_id],
            )
            .map_err(|error| error.to_string())?;
    }
    transaction
        .execute(
            "UPDATE notebooks SET updated_at = ?1 WHERE id = ?2",
            params![now(), notebook_id],
        )
        .map_err(|error| error.to_string())?;
    let notebook = get_notebook(&transaction, &notebook_id)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(notebook)
}

/// 删本子会连带删图层与墨迹。layers.owner_id 没有外键（要同时服务画布/脑图），
/// 所以必须显式清掉，否则会留下永远没人引用的孤儿图层。
pub fn delete_notebook(state: &AppState, id: String) -> Result<(), String> {
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    if !notebook_exists(&transaction, &id)? {
        return Err("notebook not found".into());
    }
    transaction
        .execute(
            "DELETE FROM layers WHERE scope = 'notebook' AND owner_id = ?1",
            params![id],
        )
        .map_err(|error| error.to_string())?;
    // 手写本页索引无外键，删本子时一起清。
    transaction
        .execute("DELETE FROM notebook_page_index WHERE notebook_id = ?1", params![id])
        .map_err(|error| error.to_string())?;
    transaction
        .execute("DELETE FROM notebooks WHERE id = ?1", params![id])
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

pub fn list_layers(state: &AppState, scope: String, owner_id: String) -> Result<Vec<Layer>, String> {
    validate_scope(&scope)?;
    let database = state.db()?;
    let mut statement = database
        .prepare(&format!(
            "SELECT {LAYER_COLUMNS} FROM layers WHERE scope = ?1 AND owner_id = ?2 ORDER BY sort_order, created_at, id"
        ))
        .map_err(|error| error.to_string())?;
    let layers = statement
        .query_map(params![scope, owner_id], layer_from_row)
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(layers)
}

/// 一次事务内重排图层；ordered_ids 必须与现有图层集合完全一致。
pub fn reorder_layers(
    state: &AppState,
    scope: String,
    owner_id: String,
    ordered_ids: Vec<String>,
) -> Result<Vec<Layer>, String> {
    validate_scope(&scope)?;
    if ordered_ids.is_empty() {
        return Err("图层顺序不能为空".into());
    }
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let existing: Vec<String> = transaction
        .prepare("SELECT id FROM layers WHERE scope = ?1 AND owner_id = ?2")
        .map_err(|error| error.to_string())?
        .query_map(params![scope, owner_id], |row| row.get(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    if existing.len() != ordered_ids.len() {
        return Err("图层顺序与现有图层数量不一致".into());
    }
    let existing_set: std::collections::HashSet<&String> = existing.iter().collect();
    if !ordered_ids.iter().all(|id| existing_set.contains(id)) {
        return Err("图层顺序包含未知图层".into());
    }
    for (index, id) in ordered_ids.iter().enumerate() {
        transaction
            .execute(
                "UPDATE layers SET sort_order = ?1 WHERE id = ?2",
                params![index as i64, id],
            )
            .map_err(|error| error.to_string())?;
    }
    let mut statement = transaction
        .prepare(&format!(
            "SELECT {LAYER_COLUMNS} FROM layers WHERE scope = ?1 AND owner_id = ?2 ORDER BY sort_order, created_at, id"
        ))
        .map_err(|error| error.to_string())?;
    let layers = statement
        .query_map(params![scope, owner_id], layer_from_row)
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    drop(statement);
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(layers)
}

pub fn create_layer(state: &AppState, input: CreateLayerInput) -> Result<Layer, String> {
    validate_scope(&input.scope)?;
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    if input.scope == "notebook" {
        let exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?1)",
                params![input.owner_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if !exists {
            return Err("notebook not found".into());
        }
    }
    let name = input.name.trim();
    let next_order: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM layers WHERE scope = ?1 AND owner_id = ?2",
            params![input.scope, input.owner_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    // 撤销恢复允许指定原 id 与 sort_order，保证旧笔迹的 layer_id 仍然有效。
    let id = match input.id.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => {
            let valid = value.len() <= 64
                && value.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
            if !valid {
                return Err("图层 id 不合法".into());
            }
            let exists: bool = transaction
                .query_row("SELECT EXISTS(SELECT 1 FROM layers WHERE id = ?1)", params![value], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            if exists {
                return Err("图层 id 已存在".into());
            }
            value.to_string()
        }
        None => Uuid::new_v4().to_string(),
    };
    let sort_order = input.sort_order.unwrap_or(next_order);
    let fallback = format!("图层 {}", sort_order + 1);
    transaction
        .execute(
            "INSERT INTO layers (id, scope, owner_id, name, visible, locked, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, 1, 0, ?5, ?6)",
            params![
                id,
                input.scope,
                input.owner_id,
                if name.is_empty() { fallback.as_str() } else { name },
                sort_order,
                now()
            ],
        )
        .map_err(|error| error.to_string())?;
    let layer = transaction
        .query_row(
            &format!("SELECT {LAYER_COLUMNS} FROM layers WHERE id = ?1"),
            params![id],
            layer_from_row,
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(layer)
}

pub fn update_layer(state: &AppState, input: UpdateLayerInput) -> Result<Layer, String> {
    let database = state.db()?;
    let current = database
        .query_row(
            &format!("SELECT {LAYER_COLUMNS} FROM layers WHERE id = ?1"),
            params![input.id],
            layer_from_row,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "layer not found".to_string())?;
    let name = input
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or(current.name);
    if name.chars().count() > 40 {
        return Err("layer name is too long".into());
    }
    database
        .execute(
            "UPDATE layers SET name = ?1, visible = ?2, locked = ?3 WHERE id = ?4",
            params![
                name,
                input.visible.unwrap_or(current.visible),
                input.locked.unwrap_or(current.locked),
                input.id
            ],
        )
        .map_err(|error| error.to_string())?;
    database
        .query_row(
            &format!("SELECT {LAYER_COLUMNS} FROM layers WHERE id = ?1"),
            params![input.id],
            layer_from_row,
        )
        .map_err(|error| error.to_string())
}

/// 每个 owner 至少保留一个图层；删图层会连带删掉该层的墨迹，前端要先确认。
pub fn delete_layer(state: &AppState, id: String) -> Result<(), String> {
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let layer = transaction
        .query_row(
            &format!("SELECT {LAYER_COLUMNS} FROM layers WHERE id = ?1"),
            params![id],
            layer_from_row,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "layer not found".to_string())?;
    let count: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM layers WHERE scope = ?1 AND owner_id = ?2",
            params![layer.scope, layer.owner_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if count <= 1 {
        return Err("at least one layer must remain".into());
    }
    transaction
        .execute("DELETE FROM layers WHERE id = ?1", params![id])
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

/// 整组平移笔迹：points 与 bbox 同时移动，超出页面 0–1 的移动直接拒绝。
pub fn move_notebook_inks(
    state: &AppState,
    notebook_id: String,
    ids: Vec<String>,
    dx: f64,
    dy: f64,
) -> Result<(), String> {
    if ids.is_empty() || ids.len() > 200 {
        return Err("一次只能移动 1–200 笔墨迹".into());
    }
    if !dx.is_finite() || !dy.is_finite() {
        return Err("移动距离非法".into());
    }
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    for id in &ids {
        let row: Option<(String, f64, f64, f64, f64)> = transaction
            .query_row(
                "SELECT style_json, bbox_x, bbox_y, bbox_width, bbox_height
                 FROM notebook_inks WHERE id = ?1 AND notebook_id = ?2",
                params![id, notebook_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        let (raw_style, x, y, width, height) =
            row.ok_or_else(|| "笔迹不存在或属于其它本子".to_string())?;
        let mut style: serde_json::Value =
            serde_json::from_str(&raw_style).map_err(|error| error.to_string())?;
        let points = style
            .get_mut("points")
            .and_then(serde_json::Value::as_array_mut)
            .ok_or("笔迹缺少 points")?;
        for point in points.iter_mut() {
            let pair = point.as_array_mut().ok_or("笔迹点格式非法")?;
            if pair.len() != 2 {
                return Err("笔迹点格式非法".into());
            }
            let px = pair[0].as_f64().ok_or("笔迹点格式非法")? + dx;
            let py = pair[1].as_f64().ok_or("笔迹点格式非法")? + dy;
            if !(0.0..=1.0).contains(&px) || !(0.0..=1.0).contains(&py) {
                return Err("笔迹不能移出页面".into());
            }
            pair[0] = serde_json::json!(px);
            pair[1] = serde_json::json!(py);
        }
        if x + dx < 0.0 || y + dy < 0.0 || x + dx + width > 1.0001 || y + dy + height > 1.0001 {
            return Err("笔迹不能移出页面".into());
        }
        transaction
            .execute(
                "UPDATE notebook_inks
                 SET style_json = ?1, bbox_x = ?2, bbox_y = ?3, updated_at = ?4
                 WHERE id = ?5",
                params![
                    serde_json::to_string(&style).map_err(|error| error.to_string())?,
                    x + dx,
                    y + dy,
                    now(),
                    id
                ],
            )
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

/// 把选中的整笔移到另一个图层；目标层必须属于同一本且未锁定。
pub fn move_notebook_inks_layer(
    state: &AppState,
    notebook_id: String,
    ids: Vec<String>,
    layer_id: String,
) -> Result<(), String> {
    if ids.is_empty() || ids.len() > 200 {
        return Err("一次只能移动 1–200 笔墨迹".into());
    }
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let target_ok: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM layers
             WHERE id = ?1 AND scope = 'notebook' AND owner_id = ?2 AND locked = 0)",
            params![layer_id, notebook_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !target_ok {
        return Err("目标图层不存在或已锁定".into());
    }
    for id in &ids {
        let affected = transaction
            .execute(
                "UPDATE notebook_inks SET layer_id = ?1, updated_at = ?2
                 WHERE id = ?3 AND notebook_id = ?4",
                params![layer_id, now(), id, notebook_id],
            )
            .map_err(|error| error.to_string())?;
        if affected == 0 {
            return Err("笔迹不存在或属于其它本子".into());
        }
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

pub fn list_notebook_inks(state: &AppState, notebook_id: String) -> Result<Vec<NotebookInk>, String> {
    let database = state.db()?;
    let exists: bool = database
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?1)",
            params![notebook_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !exists {
        return Err("notebook not found".into());
    }
    let mut statement = database
        .prepare(&format!(
            "SELECT {NOTEBOOK_INK_COLUMNS} FROM notebook_inks
             WHERE notebook_id = ?1 ORDER BY page, created_at, id LIMIT ?2"
        ))
        .map_err(|error| error.to_string())?;
    let inks = statement
        .query_map(params![notebook_id, MAX_INKS as i64], notebook_ink_from_row)
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(inks)
}

pub fn create_notebook_ink(
    state: &AppState,
    input: CreateNotebookInkInput,
) -> Result<NotebookInk, String> {
    if input.page == 0 {
        return Err("page numbers are one-based".into());
    }
    input.bbox.validate()?;
    if !input.style.is_object() {
        return Err("ink style must be a JSON object".into());
    }
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    if !notebook_exists(&transaction, &input.notebook_id)? {
        return Err("notebook not found".into());
    }
    let layer_ok: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM layers WHERE id = ?1 AND scope = 'notebook' AND owner_id = ?2)",
            params![input.layer_id, input.notebook_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !layer_ok {
        return Err("layer does not belong to this notebook".into());
    }
    let id = match input.id.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => {
            let valid = value.len() <= 64
                && value.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
            if !valid {
                return Err("墨迹 id 不合法".into());
            }
            let exists: bool = transaction
                .query_row("SELECT EXISTS(SELECT 1 FROM notebook_inks WHERE id = ?1)", params![value], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            if exists {
                return Err("墨迹 id 已存在".into());
            }
            value.to_string()
        }
        None => Uuid::new_v4().to_string(),
    };
    let timestamp = now();
    transaction
        .execute(
            "INSERT INTO notebook_inks (
                id, notebook_id, page, layer_id,
                bbox_x, bbox_y, bbox_width, bbox_height,
                style_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![
                id,
                input.notebook_id,
                input.page,
                input.layer_id,
                input.bbox.x,
                input.bbox.y,
                input.bbox.width,
                input.bbox.height,
                input.style.to_string(),
                timestamp
            ],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE notebooks SET updated_at = ?1 WHERE id = ?2",
            params![timestamp, input.notebook_id],
        )
        .map_err(|error| error.to_string())?;
    let ink = transaction
        .query_row(
            &format!("SELECT {NOTEBOOK_INK_COLUMNS} FROM notebook_inks WHERE id = ?1"),
            params![id],
            notebook_ink_from_row,
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(ink)
}

pub fn delete_notebook_ink(state: &AppState, id: String) -> Result<(), String> {
    let database = state.db()?;
    let affected = database
        .execute("DELETE FROM notebook_inks WHERE id = ?1", params![id])
        .map_err(|error| error.to_string())?;
    if affected == 0 {
        return Err("ink not found".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::NormalizedBBox;
    use crate::state::test_state;
    use serde_json::json;

    fn notebook(state: &AppState) -> Notebook {
        create_notebook(
            state,
            CreateNotebookInput { title: "演草本".into(), paper: "grid".into() },
        )
        .unwrap()
    }

    fn bbox() -> NormalizedBBox {
        NormalizedBBox { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }
    }

    #[test]
    fn create_notebook_bootstraps_one_layer() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        assert_eq!(created.title, "演草本");
        assert_eq!(created.paper, "grid");
        let layers = list_layers(&state, "notebook".into(), created.id.clone()).unwrap();
        assert_eq!(layers.len(), 1);
        assert_eq!(layers[0].name, "图层 1");
        assert!(layers[0].visible);
        assert!(!layers[0].locked);
    }

    #[test]
    fn ink_roundtrip_and_layer_cascade() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let layer = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let ink = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: created.id.clone(),
                page: 1,
                layer_id: layer.id.clone(),
                bbox: bbox(),
                style: json!({ "color": "#d94f3d", "width": 0.003, "points": [[0.1, 0.1], [0.2, 0.2]] }),
                id: None,
            },
        )
        .unwrap();
        assert_eq!(ink.page, 1);
        assert_eq!(ink.layer_id, layer.id);
        assert_eq!(list_notebook_inks(&state, created.id.clone()).unwrap().len(), 1);

        // 再加一层后删掉带墨迹的那层：墨迹跟着级联删除。
        let second = create_layer(
            &state,
            CreateLayerInput {
                scope: "notebook".into(),
                owner_id: created.id.clone(),
                name: "草稿".into(),
                id: None,
                sort_order: None,
            },
        )
        .unwrap();
        assert_eq!(second.sort_order, 1);
        delete_layer(&state, layer.id.clone()).unwrap();
        assert_eq!(list_notebook_inks(&state, created.id).unwrap().len(), 0);
    }

    #[test]
    fn last_layer_cannot_be_deleted() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let layer = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let error = delete_layer(&state, layer.id).unwrap_err();
        assert!(error.contains("at least one layer"));
    }

    #[test]
    fn deleting_notebook_cleans_layers_and_inks() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let layer = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: created.id.clone(),
                page: 1,
                layer_id: layer.id,
                bbox: bbox(),
                style: json!({ "points": [[0.1, 0.1]] }),
                id: None,
            },
        )
        .unwrap();
        delete_notebook(&state, created.id.clone()).unwrap();
        assert!(notebook_exists(&state.db().unwrap(), &created.id).unwrap() == false);
        let leftover: i64 = state
            .db()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM layers WHERE owner_id = ?1",
                params![created.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(leftover, 0);
    }

    #[test]
    fn layer_update_and_name_validation() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let layer = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let updated = update_layer(
            &state,
            UpdateLayerInput {
                id: layer.id.clone(),
                name: Some("高亮".into()),
                visible: Some(false),
                locked: Some(true),
            },
        )
        .unwrap();
        assert_eq!(updated.name, "高亮");
        assert!(!updated.visible);
        assert!(updated.locked);
        let long = "字".repeat(41);
        let error = update_layer(
            &state,
            UpdateLayerInput { id: layer.id, name: Some(long), visible: None, locked: None },
        )
        .unwrap_err();
        assert!(error.contains("too long"));
    }

    #[test]
    fn move_notebook_inks_between_layers_rejects_locked_target() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let first = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let second = create_layer(
            &state,
            CreateLayerInput { scope: "notebook".into(), owner_id: created.id.clone(), name: "图层 2".into(), id: None, sort_order: None },
        )
        .unwrap();
        let ink = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: created.id.clone(),
                page: 1,
                layer_id: first.id.clone(),
                bbox: bbox(),
                style: json!({ "points": [[0.1, 0.1], [0.2, 0.2]] }),
                id: None,
            },
        )
        .unwrap();
        update_layer(
            &state,
            UpdateLayerInput { id: first.id.clone(), name: None, visible: None, locked: Some(true) },
        )
        .unwrap();
        move_notebook_inks_layer(&state, created.id.clone(), vec![ink.id.clone()], second.id.clone()).unwrap();
        assert_eq!(list_notebook_inks(&state, created.id.clone()).unwrap()[0].layer_id, second.id);
        let error = move_notebook_inks_layer(&state, created.id, vec![ink.id], first.id).unwrap_err();
        assert!(error.contains("锁定"));
    }

    #[test]
    fn move_notebook_inks_shifts_bbox_and_points() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let layer = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let ink = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: created.id.clone(),
                page: 1,
                layer_id: layer.id,
                bbox: bbox(),
                style: json!({ "points": [[0.1, 0.2], [0.2, 0.25]] }),
                id: None,
            },
        )
        .unwrap();
        move_notebook_inks(&state, created.id.clone(), vec![ink.id.clone()], 0.1, 0.05).unwrap();
        let moved = list_notebook_inks(&state, created.id.clone()).unwrap().remove(0);
        assert!((moved.bbox.x - 0.2).abs() < 1e-9);
        assert!((moved.bbox.y - 0.15).abs() < 1e-9);
        let points = moved.style["points"].as_array().unwrap();
        assert!((points[0][0].as_f64().unwrap() - 0.2).abs() < 1e-9);
        let error = move_notebook_inks(&state, created.id, vec![ink.id], 5.0, 0.0).unwrap_err();
        assert!(error.contains("移出页面"));
    }

    #[test]
    fn reorder_layers_persists_order() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let second = create_layer(
            &state,
            CreateLayerInput { scope: "notebook".into(), owner_id: created.id.clone(), name: "图层 2".into(), id: None, sort_order: None },
        )
        .unwrap();
        let first = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let reordered = reorder_layers(
            &state,
            "notebook".into(),
            created.id.clone(),
            vec![second.id.clone(), first.id.clone()],
        )
        .unwrap();
        assert_eq!(reordered[0].id, second.id);
        assert_eq!(reordered[1].id, first.id);
        let error = reorder_layers(
            &state,
            "notebook".into(),
            created.id,
            vec![second.id, "missing".into()],
        )
        .unwrap_err();
        assert!(error.contains("未知图层"));
    }

    #[test]
    fn page_insert_delete_and_move_shift_inks() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        assert_eq!(created.page_count, 4);
        let layer = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let ink = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: created.id.clone(),
                page: 3,
                layer_id: layer.id,
                bbox: bbox(),
                style: json!({ "points": [[0.1, 0.1]] }),
                id: None,
            },
        )
        .unwrap();

        let inserted = insert_notebook_page(&state, created.id.clone(), 2).unwrap();
        assert_eq!(inserted.page_count, 5);
        assert_eq!(list_notebook_inks(&state, created.id.clone()).unwrap()[0].page, 4);

        let deleted = delete_notebook_page(&state, created.id.clone(), 2).unwrap();
        assert_eq!(deleted.page_count, 4);
        assert_eq!(list_notebook_inks(&state, created.id.clone()).unwrap()[0].page, 3);

        let moved = move_notebook_page(&state, created.id.clone(), 3, 1).unwrap();
        assert_eq!(moved.page_count, 4);
        assert_eq!(list_notebook_inks(&state, created.id.clone()).unwrap()[0].page, 1);

        let removed = delete_notebook_page(&state, created.id.clone(), 1).unwrap();
        assert_eq!(removed.page_count, 3);
        assert_eq!(list_notebook_inks(&state, created.id).unwrap().len(), 0);
        assert_eq!(ink.page, 3);
    }

    #[test]
    fn page_count_can_only_grow() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let grown = set_notebook_page_count(&state, created.id.clone(), 6).unwrap();
        assert_eq!(grown.page_count, 6);
        let error = set_notebook_page_count(&state, created.id, 2).unwrap_err();
        assert!(error.contains("只能增加"));
    }

    #[test]
    fn create_layer_restores_explicit_id_and_order() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let restored = create_layer(
            &state,
            CreateLayerInput {
                scope: "notebook".into(),
                owner_id: created.id.clone(),
                name: "恢复层".into(),
                id: Some("layer-restore-1".into()),
                sort_order: Some(7),
            },
        )
        .unwrap();
        assert_eq!(restored.id, "layer-restore-1");
        assert_eq!(restored.sort_order, 7);
        assert_eq!(restored.name, "恢复层");

        let duplicate = create_layer(
            &state,
            CreateLayerInput {
                scope: "notebook".into(),
                owner_id: created.id.clone(),
                name: "重复".into(),
                id: Some("layer-restore-1".into()),
                sort_order: None,
            },
        )
        .unwrap_err();
        assert!(duplicate.contains("已存在"));

        let invalid = create_layer(
            &state,
            CreateLayerInput {
                scope: "notebook".into(),
                owner_id: created.id,
                name: "非法".into(),
                id: Some("坏 id".into()),
                sort_order: None,
            },
        )
        .unwrap_err();
        assert!(invalid.contains("不合法"));
    }

    #[test]
    fn create_ink_restores_explicit_id() {
        let (_directory, state) = test_state();
        let created = notebook(&state);
        let layer = list_layers(&state, "notebook".into(), created.id.clone()).unwrap()[0].clone();
        let restored = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: created.id.clone(),
                page: 1,
                layer_id: layer.id,
                bbox: bbox(),
                style: json!({ "points": [[0.1, 0.1]] }),
                id: Some("ink-restore-1".into()),
            },
        )
        .unwrap();
        assert_eq!(restored.id, "ink-restore-1");

        let duplicate = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: created.id,
                page: 1,
                layer_id: restored.layer_id,
                bbox: bbox(),
                style: json!({ "points": [] }),
                id: Some("ink-restore-1".into()),
            },
        )
        .unwrap_err();
        assert!(duplicate.contains("已存在"));
    }

    #[test]
    fn ink_rejects_foreign_layer_and_bad_page() {
        let (_directory, state) = test_state();
        let first = notebook(&state);
        let second = notebook(&state);
        let foreign = list_layers(&state, "notebook".into(), second.id.clone()).unwrap()[0].clone();
        let error = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: first.id.clone(),
                page: 1,
                layer_id: foreign.id,
                bbox: bbox(),
                style: json!({ "points": [] }),
                id: None,
            },
        )
        .unwrap_err();
        assert!(error.contains("does not belong"));

        let layer = list_layers(&state, "notebook".into(), first.id.clone()).unwrap()[0].clone();
        let error = create_notebook_ink(
            &state,
            CreateNotebookInkInput {
                notebook_id: first.id,
                page: 0,
                layer_id: layer.id,
                bbox: bbox(),
                style: json!({}),
                id: None,
            },
        )
        .unwrap_err();
        assert!(error.contains("one-based"));
    }
}
