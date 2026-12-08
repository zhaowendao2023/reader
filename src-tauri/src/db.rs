use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection};
use tauri::{AppHandle, Manager};

use crate::paths::now_ms;

pub struct AppDb {
    pub conn: Mutex<Connection>,
}

/// 在一条连接上执行一段 DB 操作：命令层不再各写锁/错误映射样板。
pub fn with_conn<T>(
    app: &AppHandle,
    f: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let db = app.state::<AppDb>();
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    f(&conn)
}

/// 写事务版本：批量写入要么全部生效，要么整体回滚。
pub fn with_tx<T>(
    app: &AppHandle,
    f: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let db = app.state::<AppDb>();
    let mut conn = db.conn.lock().map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let out = f(&tx)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}

impl AppDb {
    pub fn open(app: &AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let dir = app.path().app_data_dir()?;
        std::fs::create_dir_all(&dir)?;

        let mut conn = Connection::open(dir.join("reader.db"))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        migrate(&mut conn, &dir)?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }
}

type MigrationApply = fn(&Connection, &Path) -> Result<(), Box<dyn std::error::Error>>;

struct Migration {
    version: i64,
    name: &'static str,
    sql: Option<&'static str>,
    apply: Option<MigrationApply>,
}

/// Every schema change is appended here as a new entry. Old versions upgrade
/// by replaying only the migrations they haven't seen yet.
const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "init",
        sql: Some(include_str!("../migrations/001_init.sql")),
        apply: None,
    },
    Migration {
        version: 2,
        name: "import_legacy",
        sql: None,
        apply: Some(crate::import::run),
    },
    Migration {
        version: 3,
        name: "tags",
        sql: Some(include_str!("../migrations/003_tags.sql")),
        apply: None,
    },
    Migration {
        version: 4,
        name: "tag_kind",
        sql: Some(include_str!("../migrations/004_tag_kind.sql")),
        apply: None,
    },
    Migration {
        version: 5,
        name: "progress_total",
        sql: Some(include_str!("../migrations/005_progress_total.sql")),
        apply: None,
    },
    Migration {
        version: 6,
        name: "ratings",
        sql: Some(include_str!("../migrations/006_ratings.sql")),
        apply: None,
    },
];

fn migrate(conn: &mut Connection, data_dir: &Path) -> Result<(), Box<dyn std::error::Error>> {
    // Bootstrap the version ledger itself; this is idempotent.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            name       TEXT NOT NULL,
            applied_at INTEGER NOT NULL
        );",
    )?;

    let current: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?;

    for m in MIGRATIONS.iter().filter(|m| m.version > current) {
        let tx = conn.transaction()?;
        if let Some(sql) = m.sql {
            tx.execute_batch(sql)?;
        }
        if let Some(apply) = m.apply {
            apply(&tx, data_dir)?;
        }
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
            params![m.version, m.name, now_ms()],
        )?;
        tx.commit()?;
    }
    Ok(())
}
