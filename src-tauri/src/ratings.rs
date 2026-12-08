//! Rating commands: one half-star integer per item (`ratings`).
//!
//! 1..10 are the score steps (1 = 半颗星, 10 = 五颗星); 0 means "未评分" and is
//! never stored — it deletes the row. Rows hang off `items.id`
//! (= sha256(canonicalized path)), which survives rescan upserts, so a rating
//! outlives re-indexing exactly like `item_tags`.
//!
//! Integers instead of REAL on purpose: the "≥ N stars" filter compares score
//! values directly, and a REAL column would make 6.0 vs 6.0001 boundaries
//! depend on float formatting somewhere in the stack.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::AppHandle;

use crate::db::{with_conn, with_tx};
use crate::paths::now_ms;

/// 一档 = 半颗星。1 是最低（半颗），10 是满分（五颗）。
pub const MAX_SCORE: i64 = 10;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RatingRow {
    /// 条目的 path_key，而不是 item_id：前端卡片节点上稳定可用的身份是路径，
    /// id 只在部分页面构造出来（见 utils/itemKey），返回路径省掉一次异步换算。
    pub path_key: String,
    pub score: i64,
}

/// 全部评分（限库内还存在、且未被上次扫描标记缺失的条目）。
///
/// 返回 path_key 而非 item_id，前端按卡片 key 直接查表，不需要 sha256。
pub fn list_ratings_inner(conn: &Connection) -> Result<Vec<RatingRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT i.path_key, r.score
             FROM ratings r
             JOIN items i ON i.id = r.item_id
             WHERE i.missing = 0
             ORDER BY i.path_key",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(RatingRow {
                path_key: row.get(0)?,
                score: row.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

/// 设置单条评分。`score == 0` 清除评分（删行），1..=10 走 upsert。
///
/// 条目不在库中时报错而不是静默失败：误传路径时前端能拿到明确原因，
/// 和 `set_item_tags_inner` 的处理保持一致。
pub fn set_rating_inner(conn: &Connection, path_key: &str, score: i64) -> Result<(), String> {
    if !(0..=MAX_SCORE).contains(&score) {
        return Err(format!("评分必须是 0 到 {MAX_SCORE} 的半星整数"));
    }

    let item_id: String = match conn
        .query_row(
            "SELECT id FROM items WHERE path_key = ?1",
            params![path_key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        Some(id) => id,
        None => return Err("条目不在库中，无法评分".to_string()),
    };

    if score == 0 {
        conn.execute("DELETE FROM ratings WHERE item_id = ?1", params![item_id])
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    conn.execute(
        "INSERT INTO ratings (item_id, score, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(item_id) DO UPDATE SET
            score = excluded.score,
            updated_at = excluded.updated_at",
        params![item_id, score, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn list_ratings(app: AppHandle) -> Result<Vec<RatingRow>, String> {
    with_conn(&app, list_ratings_inner)
}

#[tauri::command]
pub fn set_rating(app: AppHandle, path_key: String, score: i64) -> Result<(), String> {
    with_tx(&app, |conn| set_rating_inner(conn, &path_key, score))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../migrations/001_init.sql"))
            .unwrap();
        conn.execute_batch(include_str!("../migrations/006_ratings.sql"))
            .unwrap();
        conn
    }

    fn insert_item(conn: &Connection, id: &str, kind: &str, name: &str, path_key: &str) {
        let now = now_ms();
        conn.execute(
            "INSERT INTO items (id, kind, name, path_key, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id, kind, name, path_key, now],
        )
        .unwrap();
    }

    #[test]
    fn set_then_list_roundtrip() {
        let conn = open_db();
        insert_item(&conn, "c1", "comic", "a.cbz", "p\\a.cbz");

        set_rating_inner(&conn, "p\\a.cbz", 7).unwrap();
        let rows = list_ratings_inner(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].path_key, "p\\a.cbz");
        assert_eq!(rows[0].score, 7, "3.5 星存成 7 档");

        // 同一条目再评一次是覆盖，不是新增
        set_rating_inner(&conn, "p\\a.cbz", 4).unwrap();
        let rows = list_ratings_inner(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].score, 4);
    }

    #[test]
    fn zero_clears_the_row() {
        let conn = open_db();
        insert_item(&conn, "c1", "comic", "a.cbz", "p\\a.cbz");
        set_rating_inner(&conn, "p\\a.cbz", 10).unwrap();

        set_rating_inner(&conn, "p\\a.cbz", 0).unwrap();
        assert!(list_ratings_inner(&conn).unwrap().is_empty(), "0 = 未评分，不留行");
        // 清除后可以再评，说明 DELETE 走的是正常路径
        set_rating_inner(&conn, "p\\a.cbz", 2).unwrap();
        assert_eq!(list_ratings_inner(&conn).unwrap()[0].score, 2);
    }

    #[test]
    fn rejects_out_of_range_and_unknown_item() {
        let conn = open_db();
        insert_item(&conn, "c1", "comic", "a.cbz", "p\\a.cbz");

        assert!(set_rating_inner(&conn, "p\\a.cbz", 11).is_err());
        assert!(set_rating_inner(&conn, "p\\a.cbz", -1).is_err());
        let err = set_rating_inner(&conn, "ghost", 5).unwrap_err();
        assert!(err.contains("不在库中"));
    }

    #[test]
    fn deleting_the_item_cascades() {
        let conn = open_db();
        insert_item(&conn, "c1", "comic", "a.cbz", "p\\a.cbz");
        set_rating_inner(&conn, "p\\a.cbz", 9).unwrap();

        conn.execute("DELETE FROM items WHERE id = 'c1'", []).unwrap();
        assert!(list_ratings_inner(&conn).unwrap().is_empty());
    }

    #[test]
    fn missing_items_are_not_listed_but_keep_their_row() {
        let conn = open_db();
        insert_item(&conn, "c1", "comic", "a.cbz", "p\\a.cbz");
        set_rating_inner(&conn, "p\\a.cbz", 6).unwrap();

        conn.execute("UPDATE items SET missing = 1 WHERE id = 'c1'", [])
            .unwrap();
        assert!(list_ratings_inner(&conn).unwrap().is_empty(), "缺文件不返回");

        // 收藏夹恢复后评分还在（只是上次扫描没看见它）
        conn.execute("UPDATE items SET missing = 0 WHERE id = 'c1'", [])
            .unwrap();
        assert_eq!(list_ratings_inner(&conn).unwrap()[0].score, 6);
    }
}
