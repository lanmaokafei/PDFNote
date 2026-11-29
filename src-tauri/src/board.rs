//! 卡片盒的列内手动顺序。列是标签派生的，所以顺序按 (column_key, card_id) 存，
//! 位置用浮点中间值：两卡之间插入取中点，几乎不需要重排整列。

use crate::state::AppState;
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardPositionInput {
    pub column_key: String,
    pub card_id: String,
    pub position: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardPosition {
    pub column_key: String,
    pub card_id: String,
    pub position: f64,
}

pub fn list(state: &AppState) -> Result<Vec<BoardPosition>, String> {
    let database = state.db()?;
    let mut statement = database
        .prepare("SELECT column_key, card_id, position FROM board_layout ORDER BY column_key, position")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(BoardPosition {
                column_key: row.get(0)?,
                card_id: row.get(1)?,
                position: row.get(2)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}

pub fn save(state: &AppState, entries: Vec<BoardPositionInput>) -> Result<u32, String> {
    if entries.len() > 5_000 {
        return Err("too many board positions".into());
    }
    if entries.iter().any(|entry| !entry.position.is_finite()) {
        return Err("board position must be finite".into());
    }
    if entries.iter().any(|entry| entry.column_key.trim().is_empty()) {
        return Err("column_key 不能为空".into());
    }
    let timestamp = crate::models::now();
    let mut database = state.db()?;
    let transaction = database.transaction().map_err(|error| error.to_string())?;
    let mut saved = 0u32;
    for entry in entries {
        transaction
            .execute(
                "INSERT INTO board_layout (column_key, card_id, position, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(column_key, card_id) DO UPDATE SET
                 position = excluded.position, updated_at = excluded.updated_at",
                params![entry.column_key, entry.card_id, entry.position, timestamp],
            )
            .map_err(|error| error.to_string())?;
        saved += 1;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::{list, save, BoardPositionInput};
    use crate::state::test_state;

    #[test]
    fn saves_positions_and_updates_in_place() {
        let (_directory, state) = test_state();
        save(&state, vec![
            BoardPositionInput { column_key: "心内".into(), card_id: "c1".into(), position: 1000.0 },
            BoardPositionInput { column_key: "心内".into(), card_id: "c2".into(), position: 2000.0 },
        ])
        .unwrap();
        save(&state, vec![BoardPositionInput { column_key: "心内".into(), card_id: "c1".into(), position: 1500.0 }])
            .unwrap();
        let rows = list(&state).unwrap();
        assert_eq!(rows.len(), 2, "同一 (column, card) 只应有一行");
        assert_eq!(rows[0].card_id, "c1");
        assert_eq!(rows[0].position, 1500.0);
        assert!(save(&state, vec![BoardPositionInput {
            column_key: " ".into(),
            card_id: "c3".into(),
            position: 1.0
        }])
        .is_err());
    }
}
