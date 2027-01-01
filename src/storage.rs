#![allow(clippy::io_other_error, clippy::bool_assert_comparison)]
use crate::models::Recipe;
use image::{GenericImageView, ImageFormat};
use pulldown_cmark::{Parser, html};
use std::collections::HashMap;
use std::io::Cursor;
use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::{
    Mutex, RwLock,
    atomic::{AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

const RECIPES_DIR: &str = "data/recipes";

static RECIPES_VERSION: AtomicU64 = AtomicU64::new(1);

pub fn recipes_version() -> u64 {
    RECIPES_VERSION.load(Ordering::Relaxed)
}

fn bump_recipes_version() {
    RECIPES_VERSION.fetch_add(1, Ordering::Relaxed);
}

fn db_pool() -> &'static Mutex<HashMap<String, Vec<rusqlite::Connection>>> {
    static POOL: std::sync::OnceLock<Mutex<HashMap<String, Vec<rusqlite::Connection>>>> =
        std::sync::OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn household_scope_cache() -> &'static RwLock<HashMap<(String, String), String>> {
    static CACHE: std::sync::OnceLock<RwLock<HashMap<(String, String), String>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

type ApiTokenCacheMap = RwLock<HashMap<(String, String), (String, Instant)>>;

fn api_token_cache() -> &'static ApiTokenCacheMap {
    static CACHE: std::sync::OnceLock<ApiTokenCacheMap> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Constant-time equality comparison for secrets/hashes.
pub(crate) fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

const ENC_PREFIX: &str = "enc:v1:";

fn derive_db_enc_key() -> Option<[u8; 32]> {
    use sha2::{Digest, Sha256};
    let secret = std::env::var("DB_ENCRYPTION_KEY")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::var("SESSION_SECRET")
                .ok()
                .filter(|s| !s.is_empty())
        })?;
    let mut hasher = Sha256::new();
    hasher.update(b"rustrecipes-db-field-aead-v1:");
    hasher.update(secret.as_bytes());
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    Some(key)
}

fn encrypt_secret_field(plaintext: &str) -> String {
    if plaintext.is_empty() || plaintext.starts_with(ENC_PREFIX) {
        return plaintext.to_string();
    }
    let Some(key_bytes) = derive_db_enc_key() else {
        return plaintext.to_string();
    };
    use aes_gcm::{
        Aes256Gcm, Nonce,
        aead::{Aead, KeyInit},
    };
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let Ok(cipher) = Aes256Gcm::new_from_slice(&key_bytes) else {
        return plaintext.to_string();
    };
    let nonce_uuid = uuid::Uuid::new_v4();
    let nonce_bytes = &nonce_uuid.as_bytes()[..12];
    let nonce = Nonce::from_slice(nonce_bytes);
    let Ok(ciphertext) = cipher.encrypt(nonce, plaintext.as_bytes()) else {
        return plaintext.to_string();
    };
    let mut combined = Vec::with_capacity(12 + ciphertext.len());
    combined.extend_from_slice(nonce_bytes);
    combined.extend_from_slice(&ciphertext);
    format!("{ENC_PREFIX}{}", STANDARD.encode(combined))
}

fn decrypt_secret_field(stored: &str) -> String {
    let Some(encoded) = stored.strip_prefix(ENC_PREFIX) else {
        return stored.to_string(); // Legacy plaintext fallback
    };
    let Some(key_bytes) = derive_db_enc_key() else {
        return String::new();
    };
    use aes_gcm::{
        Aes256Gcm, Nonce,
        aead::{Aead, KeyInit},
    };
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let Ok(combined) = STANDARD.decode(encoded) else {
        return String::new();
    };
    if combined.len() < 12 {
        return String::new();
    }
    let Ok(cipher) = Aes256Gcm::new_from_slice(&key_bytes) else {
        return String::new();
    };
    let nonce = Nonce::from_slice(&combined[..12]);
    cipher
        .decrypt(nonce, &combined[12..])
        .ok()
        .and_then(|pt| String::from_utf8(pt).ok())
        .unwrap_or_default()
}

fn is_encrypted_setting_key(key: &str) -> bool {
    matches!(
        key,
        "smtp_password" | "gemini_api_key" | "oidc_client_secret" | "google_client_secret"
    )
}

const MAX_IDLE_CONNS_PER_DB: usize = 8;
const API_TOKEN_CACHE_TTL: Duration = Duration::from_secs(30);

pub(crate) struct PooledConn {
    path: String,
    conn: Option<rusqlite::Connection>,
}

impl Deref for PooledConn {
    type Target = rusqlite::Connection;
    fn deref(&self) -> &Self::Target {
        self.conn.as_ref().expect("pooled connection present")
    }
}

impl DerefMut for PooledConn {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.conn.as_mut().expect("pooled connection present")
    }
}

impl Drop for PooledConn {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take()
            && let Ok(mut pool) = db_pool().lock()
        {
            let conns = pool.entry(self.path.clone()).or_default();
            if conns.len() < MAX_IDLE_CONNS_PER_DB {
                conns.push(conn);
            }
        }
    }
}

pub(crate) fn open_db() -> Result<PooledConn, rusqlite::Error> {
    let path = get_db_path();
    if let Ok(mut pool) = db_pool().lock()
        && let Some(conns) = pool.get_mut(&path)
        && let Some(conn) = conns.pop()
    {
        return Ok(PooledConn {
            path,
            conn: Some(conn),
        });
    }
    let conn = rusqlite::Connection::open(&path)?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    let _ = conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16000;
         PRAGMA mmap_size = 67108864;",
    );
    Ok(PooledConn {
        path,
        conn: Some(conn),
    })
}

fn invalidate_household_cache(user_id: &str) {
    let path = get_db_path();
    if let Ok(mut cache) = household_scope_cache().write() {
        cache.remove(&(path, user_id.to_string()));
    }
}

fn invalidate_api_token_cache_for_db() {
    let path = get_db_path();
    if let Ok(mut cache) = api_token_cache().write() {
        cache.retain(|(p, _), _| p != &path);
    }
}

fn drain_db_pool_and_caches() {
    let path = get_db_path();
    if let Ok(mut pool) = db_pool().lock() {
        pool.remove(&path);
    }
    if let Ok(mut cache) = household_scope_cache().write() {
        cache.retain(|(p, _), _| p != &path);
    }
    if let Ok(mut cache) = api_token_cache().write() {
        cache.retain(|(p, _), _| p != &path);
    }
}

#[cfg(test)]
thread_local! {
    static DB_PATH_TEST: std::cell::RefCell<String> = std::cell::RefCell::new({
        let _ = std::fs::create_dir_all("target/test_dbs");
        format!("target/test_dbs/recipes_test_{}.db", uuid::Uuid::new_v4())
    });
}

#[cfg(test)]
fn get_db_path() -> String {
    DB_PATH_TEST.with(|path| path.borrow().clone())
}

#[cfg(not(test))]
fn get_db_path() -> String {
    std::env::var("DB_PATH")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "data/recipes.db".to_string())
}

pub fn get_data_dir() -> PathBuf {
    PathBuf::from(get_db_path())
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("data"))
}

pub fn get_recipes_dir() -> PathBuf {
    PathBuf::from(RECIPES_DIR)
}

pub fn db_init(
    admin_password_hash: &str,
    admin_email: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // Ensure directories exist
    let _ = std::fs::create_dir_all("data");
    let _ = std::fs::create_dir_all("target");

    let conn = open_db()?;
    let _ = conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -16000;",
    );

    // Create users table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            is_admin INTEGER DEFAULT 0
        )",
        [],
    )?;
    let _ = conn.execute(
        "ALTER TABLE users ADD COLUMN is_admin INTEGER DEFAULT 0",
        [],
    );
    let _ = conn.execute("ALTER TABLE users ADD COLUMN avatar_url TEXT", []);

    // Create user_passkeys table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_passkeys (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            passkey_json TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Create oidc_sessions table for OIDC Back-Channel Logout tracking
    conn.execute(
        "CREATE TABLE IF NOT EXISTS oidc_sessions (
            session_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            sub TEXT,
            sid TEXT,
            revoked INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Create user_api_tokens table for user-scoped Bearer tokens
    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_api_tokens (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            token_hash TEXT UNIQUE NOT NULL,
            token_prefix TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_used_at DATETIME,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // OAuth 2.1 tables for MCP clients (RFC 7591 DCR, PKCE auth codes, opaque tokens)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS oauth_clients (
            client_id TEXT PRIMARY KEY,
            client_name TEXT NOT NULL,
            redirect_uris_json TEXT NOT NULL,
            client_secret_hash TEXT,
            token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none',
            created_at INTEGER NOT NULL
        )",
        [],
    )?;

    // Track recipes already processed by the HTML entity / encoding cleanup job
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_cleanup_processed (
            recipe_id TEXT PRIMARY KEY,
            processed_at INTEGER NOT NULL,
            changed INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Track recipes already processed by the recipe introduction / description cleanup job
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_intro_cleanup_processed (
            recipe_id TEXT PRIMARY KEY,
            processed_at INTEGER NOT NULL,
            changed INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Persistent execution logs for scheduled jobs
    conn.execute(
        "CREATE TABLE IF NOT EXISTS scheduled_job_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            finished_at INTEGER NOT NULL,
            duration_ms INTEGER NOT NULL,
            status TEXT NOT NULL,
            trigger TEXT NOT NULL,
            summary TEXT NOT NULL,
            details TEXT
        )",
        [],
    )?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_scheduled_job_logs_job_id ON scheduled_job_logs(job_id, id DESC)",
        [],
    )?;

    // Track recipes already processed by the nutritional info backfill job
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_nutrition_processed (
            recipe_id TEXT PRIMARY KEY,
            processed_at INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'ok',
            attempts INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;
    let _ = conn.execute(
        "ALTER TABLE recipe_nutrition_processed ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0",
        [],
    );

    // Track recipes already processed by the auto-tagging backfill job
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_tag_processed (
            recipe_id TEXT PRIMARY KEY,
            processed_at INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'ok',
            attempts INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS oauth_auth_codes (
            code_hash TEXT PRIMARY KEY,
            client_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            redirect_uri TEXT NOT NULL,
            code_challenge TEXT NOT NULL,
            scope TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            FOREIGN KEY(client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS oauth_tokens (
            id TEXT PRIMARY KEY,
            access_token_hash TEXT UNIQUE NOT NULL,
            refresh_token_hash TEXT UNIQUE NOT NULL,
            client_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            scope TEXT NOT NULL,
            access_expires_at INTEGER NOT NULL,
            refresh_expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY(client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // #3 Read-only private recipe share links
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_shares (
            id TEXT PRIMARY KEY,
            token_hash TEXT UNIQUE NOT NULL,
            recipe_id TEXT NOT NULL,
            created_by TEXT NOT NULL,
            expires_at INTEGER,
            created_at INTEGER NOT NULL,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE,
            FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Direct recipe sharing between registered users
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_user_shares (
            recipe_id TEXT NOT NULL,
            shared_with_user_id TEXT NOT NULL,
            shared_by_user_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (recipe_id, shared_with_user_id),
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE,
            FOREIGN KEY(shared_with_user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(shared_by_user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;
    let _ = conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_recipe_user_shares_target ON recipe_user_shares(shared_with_user_id)",
        [],
    );

    // #4 Cooking history & personal ratings (recipe_id may be 'unassigned' for unlinked probe cooks)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_cook_log (
            id TEXT PRIMARY KEY,
            recipe_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            rating INTEGER,
            note TEXT NOT NULL DEFAULT '',
            made_at INTEGER NOT NULL,
            combustion_csv TEXT,
            cook_duration_sec INTEGER,
            rest_duration_sec INTEGER,
            pull_temp_c REAL,
            peak_temp_c REAL,
            carryover_c REAL,
            cook_source TEXT,
            cook_temp_c REAL,
            outcome TEXT,
            cut_weight TEXT,
            fuel_setup TEXT,
            cook_photo TEXT,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;
    for col_sql in [
        "ALTER TABLE recipe_cook_log ADD COLUMN combustion_csv TEXT",
        "ALTER TABLE recipe_cook_log ADD COLUMN cook_duration_sec INTEGER",
        "ALTER TABLE recipe_cook_log ADD COLUMN rest_duration_sec INTEGER",
        "ALTER TABLE recipe_cook_log ADD COLUMN pull_temp_c REAL",
        "ALTER TABLE recipe_cook_log ADD COLUMN peak_temp_c REAL",
        "ALTER TABLE recipe_cook_log ADD COLUMN carryover_c REAL",
        "ALTER TABLE recipe_cook_log ADD COLUMN cook_source TEXT",
        "ALTER TABLE recipe_cook_log ADD COLUMN cook_temp_c REAL",
        "ALTER TABLE recipe_cook_log ADD COLUMN outcome TEXT",
        "ALTER TABLE recipe_cook_log ADD COLUMN cut_weight TEXT",
        "ALTER TABLE recipe_cook_log ADD COLUMN fuel_setup TEXT",
        "ALTER TABLE recipe_cook_log ADD COLUMN cook_photo TEXT",
    ] {
        let _ = conn.execute(col_sql, []);
    }
    // Migrate existing tables that still have FOREIGN KEY(recipe_id) REFERENCES recipes(id)
    let cook_log_sql: String = conn
        .query_row(
            "SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'recipe_cook_log'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if cook_log_sql.contains("FOREIGN KEY(recipe_id)") {
        let _ = conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
             BEGIN;
             CREATE TABLE recipe_cook_log_new (
                 id TEXT PRIMARY KEY,
                 recipe_id TEXT NOT NULL,
                 user_id TEXT NOT NULL,
                 rating INTEGER,
                 note TEXT NOT NULL DEFAULT '',
                 made_at INTEGER NOT NULL,
                 combustion_csv TEXT,
                 cook_duration_sec INTEGER,
                 rest_duration_sec INTEGER,
                 pull_temp_c REAL,
                 peak_temp_c REAL,
                 carryover_c REAL,
                 cook_source TEXT,
                 cook_temp_c REAL,
                 outcome TEXT,
                 cut_weight TEXT,
                 fuel_setup TEXT,
                 cook_photo TEXT,
                 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
             );
             INSERT INTO recipe_cook_log_new
                 (id, recipe_id, user_id, rating, note, made_at, combustion_csv, cook_duration_sec, rest_duration_sec, pull_temp_c, peak_temp_c, carryover_c, cook_source, cook_temp_c, outcome, cut_weight, fuel_setup, cook_photo)
             SELECT id, recipe_id, user_id, rating, note, made_at, combustion_csv, cook_duration_sec, rest_duration_sec, pull_temp_c, peak_temp_c, carryover_c, cook_source, cook_temp_c, outcome, cut_weight, fuel_setup, cook_photo
             FROM recipe_cook_log;
             DROP TABLE recipe_cook_log;
             ALTER TABLE recipe_cook_log_new RENAME TO recipe_cook_log;
             COMMIT;
             PRAGMA foreign_keys = ON;",
        );
    }

    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_preferences (
            user_id TEXT PRIMARY KEY,
            default_unit TEXT NOT NULL DEFAULT 'original',
            default_temp TEXT NOT NULL DEFAULT 'original',
            default_recipe_public INTEGER NOT NULL DEFAULT 1,
            auto_wakelock_cook INTEGER NOT NULL DEFAULT 1,
            auto_bakers_mode INTEGER NOT NULL DEFAULT 0,
            timer_sound INTEGER NOT NULL DEFAULT 1,
            shopping_group_by_aisle INTEGER NOT NULL DEFAULT 1,
            excluded_pantry TEXT NOT NULL DEFAULT '',
            allergens TEXT NOT NULL DEFAULT '',
            week_starts_on TEXT NOT NULL DEFAULT 'monday',
            default_sort TEXT NOT NULL DEFAULT 'default',
            default_filter_tab TEXT NOT NULL DEFAULT 'all',
            show_featured_hero INTEGER NOT NULL DEFAULT 1,
            email_notifications INTEGER NOT NULL DEFAULT 1,
            hidden_sections TEXT NOT NULL DEFAULT '',
            section_order TEXT NOT NULL DEFAULT '',
            mobile_nav_items TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )?;
    for col_sql in [
        "ALTER TABLE user_preferences ADD COLUMN default_temp TEXT NOT NULL DEFAULT 'original'",
        "ALTER TABLE user_preferences ADD COLUMN default_recipe_public INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE user_preferences ADD COLUMN auto_wakelock_cook INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE user_preferences ADD COLUMN auto_bakers_mode INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE user_preferences ADD COLUMN timer_sound INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE user_preferences ADD COLUMN shopping_group_by_aisle INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE user_preferences ADD COLUMN excluded_pantry TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE user_preferences ADD COLUMN allergens TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE user_preferences ADD COLUMN week_starts_on TEXT NOT NULL DEFAULT 'monday'",
        "ALTER TABLE user_preferences ADD COLUMN default_sort TEXT NOT NULL DEFAULT 'default'",
        "ALTER TABLE user_preferences ADD COLUMN default_filter_tab TEXT NOT NULL DEFAULT 'all'",
        "ALTER TABLE user_preferences ADD COLUMN show_featured_hero INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE user_preferences ADD COLUMN email_notifications INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE user_preferences ADD COLUMN hidden_sections TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE user_preferences ADD COLUMN section_order TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE user_preferences ADD COLUMN mobile_nav_items TEXT NOT NULL DEFAULT ''",
    ] {
        let _ = conn.execute(col_sql, []);
    }

    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_linked_accounts (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            provider TEXT NOT NULL,
            provider_user_id TEXT NOT NULL,
            provider_email TEXT NOT NULL,
            linked_at INTEGER NOT NULL,
            UNIQUE(provider, provider_user_id),
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_mfa (
            user_id TEXT PRIMARY KEY,
            totp_secret TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 0,
            recovery_codes_json TEXT NOT NULL DEFAULT '[]',
            last_totp_step INTEGER,
            created_at INTEGER NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;
    let _ = conn.execute("ALTER TABLE user_mfa ADD COLUMN last_totp_step INTEGER", []);

    // #6 Shared households for meal plan & shopping list
    conn.execute(
        "CREATE TABLE IF NOT EXISTS households (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            invite_code TEXT UNIQUE NOT NULL,
            created_at INTEGER NOT NULL
        )",
        [],
    )?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS household_members (
            user_id TEXT PRIMARY KEY,
            household_id TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            joined_at INTEGER NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(household_id) REFERENCES households(id) ON DELETE CASCADE
        )",
        [],
    )?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS household_invites (
            id TEXT PRIMARY KEY,
            household_id TEXT NOT NULL,
            target_user_id TEXT NOT NULL,
            invited_by_user_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY(household_id) REFERENCES households(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // #9 Persistent MCP audit trail / activity feed
    conn.execute(
        "CREATE TABLE IF NOT EXISTS mcp_activity_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp INTEGER NOT NULL,
            user_id TEXT NOT NULL,
            auth_method TEXT NOT NULL,
            event_type TEXT NOT NULL,
            tool_name TEXT,
            summary TEXT NOT NULL,
            status TEXT NOT NULL,
            elapsed_ms INTEGER
        )",
        [],
    )?;

    // Create recipes table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipes (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT,
            image TEXT,
            source_url TEXT,
            tags TEXT,
            servings INTEGER,
            prep_time TEXT,
            cook_time TEXT,
            ingredients TEXT,
            markdown TEXT NOT NULL,
            combustion_csv TEXT,
            video_url TEXT,
            favorite INTEGER DEFAULT 0,
            owner_id TEXT NOT NULL,
            is_public INTEGER DEFAULT 1,
            desired_cook_temp_c REAL,
            pull_temp_c REAL,
            FOREIGN KEY(owner_id) REFERENCES users(id)
        )",
        [],
    )?;

    // Create normalized recipe_ingredients table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_ingredients (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recipe_id TEXT NOT NULL,
            raw_text TEXT NOT NULL,
            amount REAL,
            unit TEXT,
            name TEXT NOT NULL,
            is_header INTEGER DEFAULT 0,
            sort_order INTEGER NOT NULL,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Create normalized recipe_steps table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_steps (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recipe_id TEXT NOT NULL,
            step_number INTEGER NOT NULL,
            instruction TEXT NOT NULL,
            section TEXT,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;
    let _ = conn.execute("ALTER TABLE recipe_steps ADD COLUMN section TEXT", []);
    let _ = conn.execute("ALTER TABLE recipes ADD COLUMN nutrition_json TEXT", []);
    let _ = conn.execute(
        "ALTER TABLE recipes ADD COLUMN desired_cook_temp_c REAL",
        [],
    );
    let _ = conn.execute("ALTER TABLE recipes ADD COLUMN pull_temp_c REAL", []);

    // Repair any existing recipes whose CRLF / "**Step N**" markdown previously collapsed into <= 1 step
    if let Ok(mut repair_stmt) = conn.prepare(
        "SELECT r.id, r.markdown
         FROM recipes r
         WHERE r.markdown IS NOT NULL
           AND TRIM(r.markdown) != ''
           AND (SELECT COUNT(*) FROM recipe_steps s WHERE s.recipe_id = r.id) <= 1",
    ) && let Ok(rows) = repair_stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) {
        let candidates: Vec<(String, String)> = rows.flatten().collect();
        for (recipe_id, markdown) in candidates {
            let reparsed = crate::conversions::parse_recipe_steps(&markdown);
            if reparsed.len() > 1 {
                let _ = conn.execute(
                    "DELETE FROM recipe_steps WHERE recipe_id = ?1",
                    [&recipe_id],
                );
                for step in reparsed {
                    let _ = conn.execute(
                        "INSERT INTO recipe_steps (recipe_id, step_number, instruction, section)
                         VALUES (?1, ?2, ?3, ?4)",
                        rusqlite::params![
                            &recipe_id,
                            step.step_number,
                            &step.instruction,
                            &step.section
                        ],
                    );
                }
            }
        }
    }

    // #12 Recipe version history
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recipe_id TEXT NOT NULL,
            snapshot_json TEXT NOT NULL,
            saved_by TEXT,
            created_at INTEGER NOT NULL,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // #6 Smart recipe collections / cookbooks
    conn.execute(
        "CREATE TABLE IF NOT EXISTS collections (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            share_with_household INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;
    conn.execute(
        "CREATE TABLE IF NOT EXISTS collection_recipes (
            collection_id TEXT NOT NULL,
            recipe_id TEXT NOT NULL,
            added_at INTEGER NOT NULL,
            PRIMARY KEY(collection_id, recipe_id),
            FOREIGN KEY(collection_id) REFERENCES collections(id) ON DELETE CASCADE,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // #7 Custom supermarket aisle ordering & ingredient->aisle overrides
    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_aisle_prefs (
            user_id TEXT PRIMARY KEY,
            aisle_order_json TEXT NOT NULL DEFAULT '[]',
            ingredient_overrides_json TEXT NOT NULL DEFAULT '{}',
            updated_at INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )?;

    // #8 Active user session tracking (for device management & revocation)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_sessions (
            session_id TEXT PRIMARY KEY,
            token TEXT UNIQUE NOT NULL,
            user_id TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'local',
            user_agent TEXT NOT NULL DEFAULT '',
            ip_address TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            last_seen_at INTEGER NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Create normalized recipe_tags table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_tags (
            recipe_id TEXT NOT NULL,
            tag TEXT NOT NULL,
            PRIMARY KEY (recipe_id, tag),
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Performance indexes for hot queries
    let _ = conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_recipe_tags_recipe ON recipe_tags(recipe_id);
         CREATE INDEX IF NOT EXISTS idx_recipe_tags_tag ON recipe_tags(tag);
         CREATE INDEX IF NOT EXISTS idx_recipe_cook_log_user_recipe ON recipe_cook_log(user_id, recipe_id, made_at DESC);
         CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user_exp ON oauth_tokens(user_id, refresh_expires_at);
         CREATE INDEX IF NOT EXISTS idx_oauth_tokens_client ON oauth_tokens(client_id);
         CREATE INDEX IF NOT EXISTS idx_oauth_auth_codes_exp ON oauth_auth_codes(expires_at);
         CREATE INDEX IF NOT EXISTS idx_recipe_shares_recipe ON recipe_shares(recipe_id);
         CREATE INDEX IF NOT EXISTS idx_mcp_activity_ts ON mcp_activity_log(timestamp DESC);",
    );

    // Create user_recipe_notes table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_recipe_notes (
            user_id TEXT NOT NULL,
            recipe_id TEXT NOT NULL,
            notes TEXT NOT NULL,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY(user_id, recipe_id),
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Create system_settings table for persistent runtime configuration (e.g. OIDC)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS system_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )",
        [],
    )?;

    // Create audit_log table for persistent admin audit trail
    conn.execute(
        "CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            actor_id TEXT,
            actor_email TEXT,
            action TEXT NOT NULL,
            details TEXT
        )",
        [],
    )?;

    // Seed default admin user if no users exist and admin_email is provided
    let mut stmt = conn.prepare("SELECT COUNT(*) FROM users")?;
    let count: i64 = stmt.query_row([], |row| row.get(0))?;

    let admin_id = if count == 0 {
        if !admin_email.trim().is_empty() {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO users (id, email, password_hash, is_admin) VALUES (?1, ?2, ?3, 1)",
                (&id, admin_email.trim(), &admin_password_hash),
            )?;
            tracing::info!(
                "Seeded default administrator: {} (ID: {})",
                admin_email.trim(),
                id
            );
            id
        } else {
            tracing::info!(
                "No users in database and ADMIN_EMAIL not set; skipping default admin seed (waiting for OIDC login)."
            );
            String::new()
        }
    } else {
        if !admin_email.trim().is_empty() {
            let _ = conn.execute(
                "UPDATE users SET is_admin = 1 WHERE LOWER(email) = LOWER(?1)",
                [admin_email.trim()],
            );
        }
        let mut stmt = conn.prepare("SELECT id FROM users ORDER BY is_admin DESC LIMIT 1")?;
        stmt.query_row([], |row| row.get::<_, String>(0))?
    };

    // Create or migrate meal_plans table
    let table_info_res: Result<Vec<String>, rusqlite::Error> = conn
        .prepare("PRAGMA table_info(meal_plans)")
        .and_then(|mut stmt| {
            let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
            let mut cols = Vec::new();
            for c in rows.flatten() {
                cols.push(c);
            }
            Ok(cols)
        });

    let has_user_id = match table_info_res {
        Ok(cols) => cols.iter().any(|col| col == "user_id"),
        Err(_) => false,
    };

    if !has_user_id {
        let table_exists: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='meal_plans'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);

        if table_exists > 0 {
            // Table exists but lacks user_id. Migrate it!
            let mut stmt = conn.prepare("SELECT recipe_id, checked FROM meal_plans")?;
            let existing_meals: Vec<(String, i32)> = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .flatten()
                .collect();

            // Drop old table
            conn.execute("DROP TABLE meal_plans", [])?;

            // Create new table (no FK on user_id because it holds either user.id or household scope hh_<uuid>)
            conn.execute(
                "CREATE TABLE meal_plans (
                    user_id TEXT NOT NULL,
                    recipe_id TEXT NOT NULL,
                    checked INTEGER DEFAULT 0,
                    day_of_week TEXT,
                    PRIMARY KEY (user_id, recipe_id)
                )",
                [],
            )?;

            // Re-insert existing planned meals under the administrator
            for (recipe_id, checked) in existing_meals {
                let _ = conn.execute(
                    "INSERT INTO meal_plans (user_id, recipe_id, checked) VALUES (?1, ?2, ?3)",
                    (&admin_id, &recipe_id, checked),
                );
            }
            tracing::info!(
                "Successfully migrated existing global meal plans to administrator account."
            );
        } else {
            // Create table from scratch (no FK on user_id because it holds either user.id or household scope hh_<uuid>)
            conn.execute(
                "CREATE TABLE meal_plans (
                    user_id TEXT NOT NULL,
                    recipe_id TEXT NOT NULL,
                    checked INTEGER DEFAULT 0,
                    day_of_week TEXT,
                    PRIMARY KEY (user_id, recipe_id)
                )",
                [],
            )?;
        }
    }
    let _ = conn.execute("ALTER TABLE meal_plans ADD COLUMN day_of_week TEXT", []);

    // Idempotent migration: rebuild meal_plans without FOREIGN KEY(user_id) so household scopes (hh_*) work
    if let Ok(tbl_sql) = conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='meal_plans'",
        [],
        |row| row.get::<_, String>(0),
    ) && tbl_sql.to_ascii_uppercase().contains("FOREIGN KEY")
    {
        tracing::info!(
            "Migrating meal_plans table to remove user_id foreign key for household scope support..."
        );
        let _ = conn.execute("DROP TABLE IF EXISTS meal_plans_new", []);
        conn.execute(
            "CREATE TABLE meal_plans_new (
                user_id TEXT NOT NULL,
                recipe_id TEXT NOT NULL,
                checked INTEGER DEFAULT 0,
                day_of_week TEXT,
                PRIMARY KEY (user_id, recipe_id)
            )",
            [],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO meal_plans_new (user_id, recipe_id, checked, day_of_week)
             SELECT user_id, recipe_id, checked, day_of_week FROM meal_plans",
            [],
        )?;
        conn.execute("DROP TABLE meal_plans", [])?;
        conn.execute("ALTER TABLE meal_plans_new RENAME TO meal_plans", [])?;
    }

    // Create user_favorites table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_favorites (
            user_id TEXT NOT NULL,
            recipe_id TEXT NOT NULL,
            PRIMARY KEY (user_id, recipe_id),
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    )?;

    // Create saved_shopping_lists table (no FK on user_id because it holds either user.id or household scope hh_<uuid>)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS saved_shopping_lists (
            user_id TEXT PRIMARY KEY,
            items_json TEXT NOT NULL,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )",
        [],
    )?;

    // Idempotent migration: rebuild saved_shopping_lists without FOREIGN KEY(user_id) so household scopes (hh_*) work
    if let Ok(tbl_sql) = conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='saved_shopping_lists'",
        [],
        |row| row.get::<_, String>(0),
    ) && tbl_sql.to_ascii_uppercase().contains("FOREIGN KEY")
    {
        tracing::info!(
            "Migrating saved_shopping_lists table to remove user_id foreign key for household scope support..."
        );
        let _ = conn.execute("DROP TABLE IF EXISTS saved_shopping_lists_new", []);
        conn.execute(
            "CREATE TABLE saved_shopping_lists_new (
                user_id TEXT PRIMARY KEY,
                items_json TEXT NOT NULL,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
            [],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO saved_shopping_lists_new (user_id, items_json, updated_at)
             SELECT user_id, items_json, updated_at FROM saved_shopping_lists",
            [],
        )?;
        conn.execute("DROP TABLE saved_shopping_lists", [])?;
        conn.execute(
            "ALTER TABLE saved_shopping_lists_new RENAME TO saved_shopping_lists",
            [],
        )?;
    }

    // Create spices table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS spices (
            name TEXT PRIMARY KEY
        )",
        [],
    )?;

    // Seed default common spices if table is empty
    let mut stmt = conn.prepare("SELECT COUNT(*) FROM spices")?;
    let spice_count: i64 = stmt.query_row([], |row| row.get(0))?;
    if spice_count == 0 {
        let common_spices = vec![
            "salt",
            "pepper",
            "cumin",
            "coriander",
            "paprika",
            "oregano",
            "thyme",
            "basil",
            "cinnamon",
            "ginger",
            "nutmeg",
            "cloves",
            "cardamom",
            "cayenne",
            "chili powder",
            "turmeric",
            "garlic powder",
            "onion powder",
            "rosemary",
            "parsley",
            "dill",
            "mustard powder",
            "celery salt",
            "allspice",
            "fennel",
            "fenugreek",
            "saffron",
            "vanilla",
            "bay leaves",
            "star anise",
            "sumac",
            "chili flakes",
        ];
        for spice in common_spices {
            let _ = conn.execute("INSERT OR IGNORE INTO spices (name) VALUES (?1)", [spice]);
        }
    }

    // Migrate legacy global favorites to user_favorites
    let table_info_res: Result<Vec<String>, rusqlite::Error> = conn
        .prepare("PRAGMA table_info(recipes)")
        .and_then(|mut stmt| {
            let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
            let mut cols = Vec::new();
            for c in rows.flatten() {
                cols.push(c);
            }
            Ok(cols)
        });
    let has_favorite_column = match table_info_res {
        Ok(cols) => cols.iter().any(|col| col == "favorite"),
        Err(_) => false,
    };
    if has_favorite_column {
        if let Ok(mut stmt) = conn.prepare("SELECT id, owner_id FROM recipes WHERE favorite = 1") {
            if let Ok(mut rows) = stmt.query([]) {
                let mut migrate_favs = Vec::new();
                while let Ok(Some(row)) = rows.next() {
                    if let (Ok(recipe_id), Ok(owner_id)) =
                        (row.get::<_, String>(0), row.get::<_, String>(1))
                    {
                        migrate_favs.push((owner_id, recipe_id));
                    }
                }
                for (user_id, recipe_id) in migrate_favs {
                    let _ = conn.execute(
                        "INSERT OR IGNORE INTO user_favorites (user_id, recipe_id) VALUES (?1, ?2)",
                        [&user_id, &recipe_id],
                    );
                }
            }
        }
    }

    // AUTOMATIC DATA MIGRATION FROM FLAT MARKDOWN FILES
    // Clean up any bad legacy migration entries with empty string IDs
    let _ = conn.execute("DELETE FROM recipes WHERE id = ''", []);

    let dir = get_recipes_dir();
    if !admin_id.is_empty()
        && let Ok(entries) = std::fs::read_dir(&dir)
    {
        let mut migrated_count = 0;
        for entry in entries.flatten() {
            let path = entry.path();
            let filename = match path.file_name().and_then(|s| s.to_str()) {
                Some(f) => f,
                None => continue,
            };

            // Only migrate fresh `.md` files. Never resurrect deleted recipes from `.md.bak` backups.
            let id = if let Some(stripped) = filename.strip_suffix(".md") {
                stripped.to_string()
            } else {
                continue;
            };

            // Skip special files like ".md"
            if id.is_empty() {
                continue;
            }

            let mut stmt = conn.prepare("SELECT COUNT(*) FROM recipes WHERE id = ?1")?;
            let exists: i64 = stmt.query_row([&id], |row| row.get(0))?;
            if exists == 0 {
                if let Some(mut recipe) = read_recipe_file(&path) {
                    recipe.id = id.clone();
                    recipe.owner_id = admin_id.clone();
                    recipe.is_public = true; // backward compatibility
                    if let Err(e) = save_recipe_db(&conn, &recipe) {
                        tracing::error!(
                            "Failed to migrate recipe {} (ID: {}): {:?}",
                            recipe.title,
                            id,
                            e
                        );
                    } else {
                        migrated_count += 1;
                    }
                }
            }

            // Rename migrated .md file to .md.bak so it is never re-imported on future startups
            let mut bak_path = path.clone();
            bak_path.set_extension("md.bak");
            let _ = std::fs::rename(&path, bak_path);
        }
        if migrated_count > 0 {
            tracing::info!(
                "Successfully migrated {} Markdown recipes into SQLite!",
                migrated_count
            );
        }
    }

    // AUTOMATIC MEAL PLAN MIGRATION FROM JSON FILE
    let meal_plan_path = std::path::Path::new("data/meal_plan.json");
    if meal_plan_path.exists() {
        if let Ok(content) = std::fs::read_to_string(meal_plan_path) {
            if let Ok(meals) = serde_json::from_str::<Vec<crate::models::PlannedMeal>>(&content) {
                let mut migrated_meals_count = 0;
                for meal in meals {
                    // Check if it already exists in the table to avoid primary key conflict
                    let mut stmt = conn.prepare(
                        "SELECT COUNT(*) FROM meal_plans WHERE user_id = ?1 AND recipe_id = ?2",
                    )?;
                    let exists: i64 =
                        stmt.query_row([&admin_id, &meal.recipe_id], |row| row.get(0))?;
                    if exists == 0 {
                        let checked_int = if meal.checked { 1 } else { 0 };
                        if conn
                            .execute(
                                "INSERT INTO meal_plans (user_id, recipe_id, checked) VALUES (?1, ?2, ?3)",
                                (&admin_id, &meal.recipe_id, checked_int),
                            )
                            .is_ok()
                        {
                            migrated_meals_count += 1;
                        }
                    }
                }
                if migrated_meals_count > 0 {
                    tracing::info!(
                        "Successfully migrated {} planned meals from JSON into SQLite!",
                        migrated_meals_count
                    );
                }
            }
        }
        // Rename the meal_plan.json to meal_plan.json.bak to prevent duplicate migration runs
        let mut bak_path = meal_plan_path.to_path_buf();
        bak_path.set_extension("json.bak");
        let _ = std::fs::rename(meal_plan_path, bak_path);
    }

    // AUTOMATIC NORMALIZATION MIGRATION FOR RECIPES
    {
        let mut stmt = conn.prepare(
            "SELECT id, ingredients, markdown, tags FROM recipes 
             WHERE id NOT IN (SELECT DISTINCT recipe_id FROM recipe_ingredients)
                OR id NOT IN (SELECT DISTINCT recipe_id FROM recipe_steps)
                OR id NOT IN (SELECT DISTINCT recipe_id FROM recipe_tags)",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                row.get::<_, Option<String>>(3)?.unwrap_or_default(),
            ))
        })?;

        for r in rows.flatten() {
            let (recipe_id, ings_str, md_str, tags_str) = r;
            let ing_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM recipe_ingredients WHERE recipe_id = ?1",
                    [&recipe_id],
                    |row| row.get(0),
                )
                .unwrap_or(0);
            if ing_count == 0 {
                let lines: Vec<&str> = ings_str
                    .lines()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .collect();
                for (idx, line) in lines.iter().enumerate() {
                    let ing = crate::conversions::parse_ingredient_line(line, idx as i32);
                    let _ = conn.execute(
                        "INSERT INTO recipe_ingredients (recipe_id, raw_text, amount, unit, name, is_header, sort_order)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        rusqlite::params![
                            recipe_id,
                            ing.raw_text,
                            ing.amount,
                            ing.unit,
                            ing.name,
                            if ing.is_header { 1 } else { 0 },
                            ing.sort_order,
                        ],
                    );
                }
            }

            let step_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM recipe_steps WHERE recipe_id = ?1",
                    [&recipe_id],
                    |row| row.get(0),
                )
                .unwrap_or(0);
            if step_count == 0 {
                let steps = crate::conversions::parse_recipe_steps(&md_str);
                for step in steps {
                    let _ = conn.execute(
                        "INSERT INTO recipe_steps (recipe_id, step_number, instruction, section)
                         VALUES (?1, ?2, ?3, ?4)",
                        rusqlite::params![
                            recipe_id,
                            step.step_number,
                            step.instruction,
                            step.section
                        ],
                    );
                }
            }

            let tag_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM recipe_tags WHERE recipe_id = ?1",
                    [&recipe_id],
                    |row| row.get(0),
                )
                .unwrap_or(0);
            if tag_count == 0 {
                for tag in tags_str
                    .split(',')
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                {
                    let _ = conn.execute(
                        "INSERT OR IGNORE INTO recipe_tags (recipe_id, tag) VALUES (?1, ?2)",
                        rusqlite::params![recipe_id, tag],
                    );
                }
            }
        }
    }

    Ok(())
}

fn read_recipe_file(path: &std::path::Path) -> Option<Recipe> {
    let content = std::fs::read_to_string(path).ok()?;
    let parts: Vec<&str> = content.splitn(3, "---").collect();
    if parts.len() == 3 {
        let frontmatter = parts[1];
        let markdown = parts[2].trim_start().to_string();

        if let Ok(mut recipe) = serde_yaml_ng::from_str::<Recipe>(frontmatter) {
            recipe.markdown = markdown;
            if let Some(img) = &mut recipe.image {
                if img.starts_with("/uploads/") {
                    *img = img[1..].to_string();
                }
            }
            if let Some(csv) = &mut recipe.combustion_csv {
                if csv.starts_with("/uploads/") {
                    *csv = csv[1..].to_string();
                }
            }
            return Some(recipe);
        }
    }
    None
}

pub fn list_recipes_for_user(user_id: Option<&str>) -> Vec<Recipe> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let mut stmt = match user_id {
        Some(_) => conn.prepare(
            "SELECT r.id, r.title, r.description, r.image, r.source_url, r.tags, r.servings, 
                    r.prep_time, r.cook_time, r.ingredients, r.markdown, r.combustion_csv, 
                    r.video_url, EXISTS(SELECT 1 FROM user_favorites WHERE user_id = ?1 AND recipe_id = r.id) as favorite, r.owner_id, r.is_public, u.email, r.nutrition_json, r.desired_cook_temp_c, r.pull_temp_c 
             FROM recipes r
             LEFT JOIN users u ON r.owner_id = u.id
             WHERE r.is_public = 1 OR r.owner_id = ?1 OR EXISTS (SELECT 1 FROM recipe_user_shares WHERE recipe_id = r.id AND shared_with_user_id = ?1)",
        ),
        None => conn.prepare(
            "SELECT r.id, r.title, r.description, r.image, r.source_url, r.tags, r.servings, 
                    r.prep_time, r.cook_time, r.ingredients, r.markdown, r.combustion_csv, 
                    r.video_url, 0 as favorite, r.owner_id, r.is_public, u.email, r.nutrition_json, r.desired_cook_temp_c, r.pull_temp_c 
             FROM recipes r
             LEFT JOIN users u ON r.owner_id = u.id
             WHERE r.is_public = 1",
        ),
    }
    .unwrap();

    let row_to_recipe = |row: &rusqlite::Row| {
        let tags_str: String = row.get(5)?;
        let tags = tags_str
            .split(',')
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let ingredients_str: String = row.get(9)?;
        let ingredients = ingredients_str.lines().map(|s| s.to_string()).collect();
        let is_public_int: i32 = row.get(15)?;
        let favorite_int: i32 = row.get(13)?;
        let owner_email: Option<String> = row.get(16)?;
        let nutrition_json: Option<String> = row.get(17).unwrap_or(None);
        let nutrition = nutrition_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<crate::models::NutritionInfo>(s).ok());
        let desired_cook_temp_c: Option<f64> = row.get(18).unwrap_or(None);
        let pull_temp_c: Option<f64> = row.get(19).unwrap_or(None);

        let recipe = Recipe {
            id: row.get(0)?,
            title: row.get(1)?,
            description: row.get(2)?,
            image: row.get(3)?,
            source_url: row.get(4)?,
            tags,
            servings: row.get(6)?,
            prep_time: row.get(7)?,
            cook_time: row.get(8)?,
            ingredients,
            markdown: row.get(10)?,
            html: None,
            combustion_csv: row.get(11)?,
            video_url: row.get(12)?,
            favorite: favorite_int != 0,
            owner_id: row.get(14)?,
            is_public: is_public_int != 0,
            owner_email,
            nutrition,
            desired_cook_temp_c,
            pull_temp_c,
            ..Default::default()
        };

        Ok(recipe)
    };

    let params: Vec<&str> = match user_id {
        Some(uid) => vec![uid],
        None => vec![],
    };

    let recipe_iter = stmt
        .query_map(rusqlite::params_from_iter(params), row_to_recipe)
        .unwrap();
    let mut recipes: Vec<Recipe> = recipe_iter.flatten().collect();
    recipes.sort_by(|a, b| a.title.cmp(&b.title));
    recipes
}

pub fn read_recipe(id: &str) -> Option<Recipe> {
    read_recipe_for_user(id, None)
}

pub fn read_recipe_for_user(id: &str, user_id: Option<&str>) -> Option<Recipe> {
    let conn = open_db().ok()?;
    let mut stmt = match user_id {
        Some(_) => conn.prepare(
            "SELECT r.id, r.title, r.description, r.image, r.source_url, r.tags, r.servings, 
                    r.prep_time, r.cook_time, r.ingredients, r.markdown, r.combustion_csv, 
                    r.video_url, EXISTS(SELECT 1 FROM user_favorites WHERE user_id = ?2 AND recipe_id = r.id) as favorite, r.owner_id, r.is_public, u.email, r.nutrition_json, r.desired_cook_temp_c, r.pull_temp_c 
             FROM recipes r
             LEFT JOIN users u ON r.owner_id = u.id
             WHERE r.id = ?1",
        ),
        None => conn.prepare(
            "SELECT r.id, r.title, r.description, r.image, r.source_url, r.tags, r.servings, 
                    r.prep_time, r.cook_time, r.ingredients, r.markdown, r.combustion_csv, 
                    r.video_url, 0 as favorite, r.owner_id, r.is_public, u.email, r.nutrition_json, r.desired_cook_temp_c, r.pull_temp_c 
             FROM recipes r
             LEFT JOIN users u ON r.owner_id = u.id
             WHERE r.id = ?1",
        ),
    }.ok()?;

    let row_to_recipe = |row: &rusqlite::Row| {
        let tags_str: String = row.get(5)?;
        let tags = tags_str
            .split(',')
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let ingredients_str: String = row.get(9)?;
        let ingredients = ingredients_str.lines().map(|s| s.to_string()).collect();
        let is_public_int: i32 = row.get(15)?;
        let favorite_int: i32 = row.get(13)?;
        let owner_email: Option<String> = row.get(16)?;
        let nutrition_json: Option<String> = row.get(17).ok().flatten();
        let nutrition: Option<crate::models::NutritionInfo> =
            nutrition_json.and_then(|s| serde_json::from_str(&s).ok());
        let desired_cook_temp_c: Option<f64> = row.get(18).ok().flatten();
        let pull_temp_c: Option<f64> = row.get(19).ok().flatten();

        let mut recipe = Recipe {
            id: row.get(0)?,
            title: row.get(1)?,
            description: row.get(2)?,
            image: row.get(3)?,
            source_url: row.get(4)?,
            tags,
            servings: row.get(6)?,
            prep_time: row.get(7)?,
            cook_time: row.get(8)?,
            ingredients,
            markdown: row.get(10)?,
            html: None,
            combustion_csv: row.get(11)?,
            video_url: row.get(12)?,
            favorite: favorite_int != 0,
            owner_id: row.get(14)?,
            is_public: is_public_int != 0,
            owner_email,
            nutrition,
            desired_cook_temp_c,
            pull_temp_c,
            ..Default::default()
        };

        let parser = Parser::new(&recipe.markdown);
        let mut html_output = String::new();
        html::push_html(&mut html_output, parser);
        recipe.html = Some(ammonia::clean(&html_output));

        Ok(recipe)
    };

    let recipe = match user_id {
        Some(uid) => stmt.query_row(rusqlite::params![id, uid], row_to_recipe),
        None => stmt.query_row(rusqlite::params![id], row_to_recipe),
    }
    .ok();

    if let Some(mut recipe) = recipe {
        if let Some(img) = &mut recipe.image {
            if img.starts_with("/uploads/") {
                *img = img[1..].to_string();
            }
        }
        if let Some(csv) = &mut recipe.combustion_csv {
            if csv.starts_with("/uploads/") {
                *csv = csv[1..].to_string();
            }
        }

        // Load normalized ingredients
        if let Ok(mut ing_stmt) = conn.prepare(
            "SELECT id, raw_text, amount, unit, name, is_header, sort_order 
             FROM recipe_ingredients WHERE recipe_id = ?1 ORDER BY sort_order ASC",
        ) && let Ok(ing_rows) = ing_stmt.query_map([&recipe.id], |row| {
            Ok(crate::models::RecipeIngredient {
                id: row.get(0)?,
                recipe_id: Some(recipe.id.clone()),
                raw_text: row.get(1)?,
                amount: row.get(2)?,
                unit: row.get(3)?,
                name: row.get(4)?,
                is_header: row.get::<_, i32>(5)? != 0,
                sort_order: row.get(6)?,
            })
        }) {
            let structured_ingredients: Vec<crate::models::RecipeIngredient> =
                ing_rows.flatten().collect();
            if !structured_ingredients.is_empty() {
                recipe.ingredients = structured_ingredients
                    .iter()
                    .map(|i| i.raw_text.clone())
                    .collect();
                recipe.structured_ingredients = structured_ingredients;
            }
        }

        // Load normalized steps
        if let Ok(mut step_stmt) = conn.prepare(
            "SELECT id, step_number, instruction, section 
             FROM recipe_steps WHERE recipe_id = ?1 ORDER BY id ASC",
        ) && let Ok(step_rows) = step_stmt.query_map([&recipe.id], |row| {
            Ok(crate::models::RecipeStep {
                id: row.get(0)?,
                recipe_id: Some(recipe.id.clone()),
                step_number: row.get(1)?,
                instruction: row.get(2)?,
                section: row.get(3).ok().flatten(),
            })
        }) {
            let steps: Vec<crate::models::RecipeStep> = step_rows.flatten().collect();
            if steps.len() <= 1 && !recipe.markdown.trim().is_empty() {
                let reparsed = crate::conversions::parse_recipe_steps(&recipe.markdown);
                if reparsed.len() > 1 {
                    recipe.steps = reparsed;
                } else if !steps.is_empty() {
                    recipe.steps = steps;
                }
            } else if !steps.is_empty() {
                recipe.steps = steps;
            }
        }

        // Load normalized tags
        if let Ok(mut tag_stmt) =
            conn.prepare("SELECT tag FROM recipe_tags WHERE recipe_id = ?1 ORDER BY tag ASC")
            && let Ok(tag_rows) = tag_stmt.query_map([&recipe.id], |row| row.get::<_, String>(0))
        {
            let tags: Vec<String> = tag_rows.flatten().collect();
            if !tags.is_empty() {
                recipe.tags = tags;
            }
        }

        Some(recipe)
    } else {
        None
    }
}

pub fn save_recipe(recipe: &Recipe) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    save_recipe_db(&conn, recipe)
}

fn save_recipe_db(conn: &rusqlite::Connection, recipe: &Recipe) -> Result<(), std::io::Error> {
    // #12 Snapshot existing recipe into recipe_versions before overwriting
    if let Ok(existing_json) = conn.query_row(
        "SELECT title, description, image, source_url, tags, servings, prep_time, cook_time, ingredients, markdown, combustion_csv, video_url, is_public, nutrition_json, desired_cook_temp_c, pull_temp_c FROM recipes WHERE id = ?1",
        [&recipe.id],
        |row| {
            let tags_str: String = row.get::<_, Option<String>>(4)?.unwrap_or_default();
            let ings_str: String = row.get::<_, Option<String>>(8)?.unwrap_or_default();
            let nut_str: Option<String> = row.get(13).ok().flatten();
            let nut_val: serde_json::Value = nut_str
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or(serde_json::Value::Null);
            Ok(serde_json::json!({
                "id": recipe.id,
                "title": row.get::<_, String>(0)?,
                "description": row.get::<_, Option<String>>(1)?,
                "image": row.get::<_, Option<String>>(2)?,
                "source_url": row.get::<_, Option<String>>(3)?,
                "tags": tags_str.split(',').filter(|s| !s.is_empty()).collect::<Vec<_>>(),
                "servings": row.get::<_, Option<u32>>(5)?,
                "prep_time": row.get::<_, Option<String>>(6)?,
                "cook_time": row.get::<_, Option<String>>(7)?,
                "ingredients": ings_str.lines().collect::<Vec<_>>(),
                "markdown": row.get::<_, Option<String>>(9)?.unwrap_or_default(),
                "combustion_csv": row.get::<_, Option<String>>(10)?,
                "video_url": row.get::<_, Option<String>>(11)?,
                "is_public": row.get::<_, i32>(12).unwrap_or(1) != 0,
                "nutrition": nut_val,
                "desired_cook_temp_c": row.get::<_, Option<f64>>(14).ok().flatten(),
                "pull_temp_c": row.get::<_, Option<f64>>(15).ok().flatten(),
            })
            .to_string())
        },
    ) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        let _ = conn.execute(
            "INSERT INTO recipe_versions (recipe_id, snapshot_json, saved_by, created_at) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![&recipe.id, existing_json, &recipe.owner_id, now],
        );
        // Keep the latest 25 versions per recipe
        let _ = conn.execute(
            "DELETE FROM recipe_versions WHERE recipe_id = ?1 AND id NOT IN (SELECT id FROM recipe_versions WHERE recipe_id = ?1 ORDER BY id DESC LIMIT 25)",
            [&recipe.id],
        );
    }

    let tags_str = recipe.tags.join(",");
    let ingredients_str = recipe.ingredients.join("\n");
    let is_public_int = if recipe.is_public { 1 } else { 0 };
    let favorite_int = if recipe.favorite { 1 } else { 0 };
    let nutrition_json: Option<String> = recipe
        .nutrition
        .as_ref()
        .and_then(|n| serde_json::to_string(n).ok());

    conn.execute(
        "INSERT INTO recipes (
            id, title, description, image, source_url, tags, servings, 
            prep_time, cook_time, ingredients, markdown, combustion_csv, 
            video_url, favorite, owner_id, is_public, nutrition_json,
            desired_cook_temp_c, pull_temp_c
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            description = excluded.description,
            image = excluded.image,
            source_url = excluded.source_url,
            tags = excluded.tags,
            servings = excluded.servings,
            prep_time = excluded.prep_time,
            cook_time = excluded.cook_time,
            ingredients = excluded.ingredients,
            markdown = excluded.markdown,
            combustion_csv = excluded.combustion_csv,
            video_url = excluded.video_url,
            favorite = excluded.favorite,
            owner_id = excluded.owner_id,
            is_public = excluded.is_public,
            nutrition_json = excluded.nutrition_json,
            desired_cook_temp_c = excluded.desired_cook_temp_c,
            pull_temp_c = excluded.pull_temp_c",
        rusqlite::params![
            &recipe.id,
            &recipe.title,
            &recipe.description,
            &recipe.image,
            &recipe.source_url,
            &tags_str,
            recipe.servings,
            &recipe.prep_time,
            &recipe.cook_time,
            &ingredients_str,
            &recipe.markdown,
            &recipe.combustion_csv,
            &recipe.video_url,
            favorite_int,
            &recipe.owner_id,
            is_public_int,
            &nutrition_json,
            recipe.desired_cook_temp_c,
            recipe.pull_temp_c,
        ],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    // Clear existing normalized entries
    let _ = conn.execute(
        "DELETE FROM recipe_ingredients WHERE recipe_id = ?1",
        [&recipe.id],
    );
    let _ = conn.execute(
        "DELETE FROM recipe_steps WHERE recipe_id = ?1",
        [&recipe.id],
    );
    let _ = conn.execute("DELETE FROM recipe_tags WHERE recipe_id = ?1", [&recipe.id]);

    // Save normalized ingredients
    if !recipe.structured_ingredients.is_empty() {
        for ing in &recipe.structured_ingredients {
            let _ = conn.execute(
                "INSERT INTO recipe_ingredients (recipe_id, raw_text, amount, unit, name, is_header, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    &recipe.id,
                    &ing.raw_text,
                    ing.amount,
                    &ing.unit,
                    &ing.name,
                    if ing.is_header { 1 } else { 0 },
                    ing.sort_order,
                ],
            );
        }
    } else {
        for (idx, line) in recipe.ingredients.iter().enumerate() {
            let ing = crate::conversions::parse_ingredient_line(line, idx as i32);
            let _ = conn.execute(
                "INSERT INTO recipe_ingredients (recipe_id, raw_text, amount, unit, name, is_header, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    &recipe.id,
                    &ing.raw_text,
                    ing.amount,
                    &ing.unit,
                    &ing.name,
                    if ing.is_header { 1 } else { 0 },
                    ing.sort_order,
                ],
            );
        }
    }

    // Save normalized steps
    if !recipe.steps.is_empty() {
        for step in &recipe.steps {
            let _ = conn.execute(
                "INSERT INTO recipe_steps (recipe_id, step_number, instruction, section)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![
                    &recipe.id,
                    step.step_number,
                    &step.instruction,
                    &step.section
                ],
            );
        }
    } else {
        let steps = crate::conversions::parse_recipe_steps(&recipe.markdown);
        for step in steps {
            let _ = conn.execute(
                "INSERT INTO recipe_steps (recipe_id, step_number, instruction, section)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![
                    &recipe.id,
                    step.step_number,
                    &step.instruction,
                    &step.section
                ],
            );
        }
    }

    // Save normalized tags
    for tag in &recipe.tags {
        let tag = tag.trim();
        if !tag.is_empty() {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO recipe_tags (recipe_id, tag) VALUES (?1, ?2)",
                rusqlite::params![&recipe.id, tag],
            );
        }
    }

    bump_recipes_version();
    Ok(())
}

pub fn delete_recipe(id: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.execute("DELETE FROM recipe_ingredients WHERE recipe_id = ?1", [id]);
    let _ = conn.execute("DELETE FROM recipe_steps WHERE recipe_id = ?1", [id]);
    let _ = conn.execute("DELETE FROM recipe_tags WHERE recipe_id = ?1", [id]);
    let _ = conn.execute("DELETE FROM recipe_shares WHERE recipe_id = ?1", [id]);
    let _ = conn.execute("DELETE FROM recipe_user_shares WHERE recipe_id = ?1", [id]);
    let _ = conn.execute("DELETE FROM user_favorites WHERE recipe_id = ?1", [id]);
    // Also remove any legacy markdown / backup file so the recipe cannot be resurrected on restart
    let dir = get_recipes_dir();
    if !id.is_empty() && !id.contains('/') && !id.contains('\\') && !id.contains("..") {
        let _ = std::fs::remove_file(dir.join(format!("{id}.md")));
        let _ = std::fs::remove_file(dir.join(format!("{id}.md.bak")));
    }
    conn.execute("DELETE FROM recipes WHERE id = ?1", [id])
        .map(|_| bump_recipes_version())
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn read_meal_plan(user_id: &str) -> Vec<crate::models::PlannedMeal> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut stmt = match conn
        .prepare("SELECT recipe_id, checked, day_of_week FROM meal_plans WHERE user_id = ?1")
    {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let meal_iter = stmt.query_map([user_id], |row| {
        let checked_int: i32 = row.get(1)?;
        let day_of_week: Option<String> = row.get(2)?;
        Ok(crate::models::PlannedMeal {
            recipe_id: row.get(0)?,
            checked: checked_int != 0,
            day_of_week,
        })
    });
    match meal_iter {
        Ok(iter) => iter.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

pub fn save_meal_plan(
    user_id: &str,
    meals: &[crate::models::PlannedMeal],
) -> Result<(), std::io::Error> {
    let mut conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let tx = conn
        .transaction()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    tx.execute("DELETE FROM meal_plans WHERE user_id = ?1", [user_id])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    for meal in meals {
        let checked_int = if meal.checked { 1 } else { 0 };
        tx.execute(
            "INSERT INTO meal_plans (user_id, recipe_id, checked, day_of_week) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![user_id, &meal.recipe_id, checked_int, &meal.day_of_week],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    }

    tx.commit()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn add_meal_plan_items(user_id: &str, recipe_ids: &[String]) -> Result<(), std::io::Error> {
    let mut conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let tx = conn
        .transaction()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    for id in recipe_ids {
        tx.execute(
            "INSERT OR IGNORE INTO meal_plans (user_id, recipe_id, checked, day_of_week) VALUES (?1, ?2, 0, NULL)",
            rusqlite::params![user_id, id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    }

    tx.commit()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn assign_meal_plan_day(
    user_id: &str,
    recipe_id: &str,
    day_of_week: Option<&str>,
) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    conn.execute(
        "UPDATE meal_plans SET day_of_week = ?1 WHERE user_id = ?2 AND recipe_id = ?3",
        rusqlite::params![day_of_week, user_id, recipe_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn toggle_meal_plan_item(user_id: &str, recipe_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    conn.execute(
        "UPDATE meal_plans SET checked = CASE WHEN checked = 0 THEN 1 ELSE 0 END WHERE user_id = ?1 AND recipe_id = ?2",
        rusqlite::params![user_id, recipe_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn is_meal_plan_item_checked(user_id: &str, recipe_id: &str) -> Option<bool> {
    let conn = open_db().ok()?;
    let checked: i64 = conn
        .query_row(
            "SELECT checked FROM meal_plans WHERE user_id = ?1 AND recipe_id = ?2",
            rusqlite::params![user_id, recipe_id],
            |row| row.get(0),
        )
        .ok()?;
    Some(checked != 0)
}

pub fn has_recent_auto_cook_log(recipe_id: &str, user_id: &str, within_secs: i64) -> bool {
    let Ok(conn) = open_db() else {
        return false;
    };
    let cutoff = unix_now_secs() - within_secs;
    conn.query_row(
        "SELECT 1 FROM recipe_cook_log WHERE recipe_id = ?1 AND user_id = ?2 AND note = 'Marked as made from meal plan' AND made_at >= ?3 LIMIT 1",
        rusqlite::params![recipe_id, user_id, cutoff],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

/// Removes the most recent auto-generated "Marked as made from meal plan" cook log
/// for this recipe & user within `within_secs` (preserving any entry that already has
/// a rating or attached Combustion telemetry).
pub fn remove_recent_auto_cook_log(
    recipe_id: &str,
    user_id: &str,
    within_secs: i64,
) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let cutoff = unix_now_secs() - within_secs;
    conn.execute(
        "DELETE FROM recipe_cook_log
         WHERE id = (
             SELECT id FROM recipe_cook_log
             WHERE recipe_id = ?1
               AND user_id = ?2
               AND note = 'Marked as made from meal plan'
               AND made_at >= ?3
               AND (combustion_csv IS NULL OR combustion_csv = '')
               AND rating IS NULL
             ORDER BY made_at DESC
             LIMIT 1
         )",
        rusqlite::params![recipe_id, user_id, cutoff],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

const MAX_JOB_LOG_DETAIL_LINES: usize = 100;
const MAX_JOB_LOGS_PER_JOB: i64 = 100;

fn push_detail_line(lines: &mut Vec<String>, line: String) {
    if lines.len() < MAX_JOB_LOG_DETAIL_LINES {
        lines.push(line);
    } else if lines.len() == MAX_JOB_LOG_DETAIL_LINES {
        lines.push("... (additional entries truncated)".to_string());
    }
}

#[derive(Debug, Clone, Default)]
pub struct EntityCleanupSummary {
    pub scanned: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub failed: usize,
    pub details: Vec<String>,
}

/// Decodes HTML entities (including double-encoded entities, `&nbsp`, and common `&nsbp` typos)
/// and replaces non-breaking spaces with regular ASCII spaces.
pub fn clean_html_entities(input: &str) -> String {
    if !input.contains('&') && !input.contains('\u{00a0}') {
        return input.to_string();
    }
    let mut s = input.to_string();
    for _ in 0..2 {
        let prev = s.clone();
        // Handle common malformed non-breaking space entities (&nsbp, &nsbp;, &nbsp without semicolon)
        s = s
            .replace("&nsbp;", " ")
            .replace("&NSBP;", " ")
            .replace("&nsbp", " ")
            .replace("&NSBP", " ")
            .replace("&nbsp;", " ")
            .replace("&NBSP;", " ");
        let decoded = html_escape::decode_html_entities(&s).into_owned();
        // Catch bare &nbsp when not followed by semicolon/alnum
        let mut out = String::with_capacity(decoded.len());
        let bytes = decoded.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i..].starts_with(b"&nbsp")
                && (i + 5 >= bytes.len() || !bytes[i + 5].is_ascii_alphanumeric())
            {
                out.push(' ');
                i += 5;
            } else if let Some(ch) = decoded[i..].chars().next() {
                out.push(if ch == '\u{00a0}' { ' ' } else { ch });
                i += ch.len_utf8();
            } else {
                break;
            }
        }
        s = out;
        if s == prev {
            break;
        }
    }
    s
}

/// Scans unprocessed recipes, decodes HTML entities / stray encodings in title, description,
/// ingredients, and instructions/markdown, saves only modified recipes, and marks every scanned
/// recipe in `recipe_cleanup_processed` so it is not re-processed on future runs.
pub fn cleanup_unprocessed_recipe_entities() -> Result<EntityCleanupSummary, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let mut stmt = conn
        .prepare(
            "SELECT id FROM recipes WHERE id NOT IN (SELECT recipe_id FROM recipe_cleanup_processed)",
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let ids: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        .flatten()
        .collect();
    drop(stmt);
    drop(conn);

    let mut summary = EntityCleanupSummary {
        scanned: ids.len(),
        ..Default::default()
    };

    for id in ids {
        let Some(mut recipe) = read_recipe(&id) else {
            summary.failed += 1;
            let msg = format!("Failed to read recipe {id}");
            tracing::warn!(recipe_id = %id, "Entity cleanup: {msg}");
            push_detail_line(&mut summary.details, msg);
            continue;
        };

        let mut changed_fields: Vec<&str> = Vec::new();

        let new_title = clean_html_entities(&recipe.title);
        if new_title != recipe.title {
            recipe.title = new_title;
            changed_fields.push("title");
        }

        if let Some(ref desc) = recipe.description {
            let new_desc = clean_html_entities(desc);
            if new_desc != *desc {
                recipe.description = Some(new_desc);
                changed_fields.push("description");
            }
        }

        let new_ingredients: Vec<String> = recipe
            .ingredients
            .iter()
            .map(|i| clean_html_entities(i))
            .collect();
        if new_ingredients != recipe.ingredients {
            recipe.ingredients = new_ingredients;
            changed_fields.push("ingredients");
        }

        let new_markdown = clean_html_entities(&recipe.markdown);
        if new_markdown != recipe.markdown {
            recipe.markdown = new_markdown;
            changed_fields.push("markdown");
        }

        let changed = !changed_fields.is_empty();
        if changed {
            // Clear cached normalized vectors so save_recipe re-parses from the cleaned fields.
            recipe.structured_ingredients.clear();
            recipe.steps.clear();
            if let Err(e) = save_recipe(&recipe) {
                summary.failed += 1;
                let msg = format!("Failed to save recipe \"{}\" ({}): {e}", recipe.title, id);
                tracing::warn!(recipe_id = %id, "Entity cleanup: {msg}");
                push_detail_line(&mut summary.details, msg);
                continue;
            }
            summary.updated += 1;
            let msg = format!(
                "Cleaned \"{}\" ({}): {}",
                recipe.title,
                id,
                changed_fields.join(", ")
            );
            tracing::info!(recipe_id = %id, fields = %changed_fields.join(","), "Entity cleanup: {msg}");
            push_detail_line(&mut summary.details, msg);
        } else {
            summary.unchanged += 1;
        }

        if let Ok(conn) = open_db() {
            let now = unix_now_secs();
            let _ = conn.execute(
                "INSERT OR REPLACE INTO recipe_cleanup_processed (recipe_id, processed_at, changed) VALUES (?1, ?2, ?3)",
                rusqlite::params![&id, now, if changed { 1 } else { 0 }],
            );
        }
    }

    Ok(summary)
}

#[derive(Debug, Clone, Default)]
pub struct IntroCleanupSummary {
    pub scanned: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub failed: usize,
    pub details: Vec<String>,
}

fn is_instructions_heading(line: &str) -> bool {
    let trimmed = line.trim_start();
    let hash_count = trimmed.bytes().take_while(|b| *b == b'#').count();
    if hash_count == 0 || hash_count > 6 {
        return false;
    }
    let after_hashes = &trimmed[hash_count..];
    if !after_hashes.starts_with(char::is_whitespace) {
        return false;
    }
    let heading_text = after_hashes
        .trim()
        .trim_end_matches('#')
        .trim()
        .to_ascii_lowercase();
    for keyword in [
        "instructions",
        "directions",
        "method",
        "preparation",
        "steps",
    ] {
        if let Some(rest) = heading_text.strip_prefix(keyword) {
            if rest.is_empty()
                || !rest
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphanumeric())
            {
                return true;
            }
        }
    }
    false
}

/// Strips introductory prose/blurbs appearing before the first instructions heading
/// (`## Instructions`, `## Directions`, `## Method`, `## Preparation`, `## Steps`) in a recipe's
/// markdown body. Leaves content untouched if another Markdown heading precedes the instructions
/// heading (e.g. `## Ingredients`).
pub fn strip_recipe_intro_from_markdown(md: &str) -> (String, Option<String>) {
    let mut offset = 0usize;
    for segment in md.split_inclusive('\n') {
        let line = segment.trim_end_matches(['\r', '\n']);
        let trimmed = line.trim_start();
        if trimmed.starts_with('#') {
            if is_instructions_heading(line) {
                let before = &md[..offset];
                let intro = before.trim();
                if !intro.is_empty() {
                    return (md[offset..].to_string(), Some(intro.to_string()));
                }
            }
            // Stop at the first Markdown heading so earlier sections (e.g. Ingredients) are never stripped.
            break;
        }
        offset += segment.len();
    }
    (md.to_string(), None)
}

/// Scans unprocessed recipes, strips introductory prose before the Instructions/Directions heading
/// from `recipe.markdown` (preserving it in `recipe.description` if empty), saves only modified
/// recipes, and marks every scanned recipe in `recipe_intro_cleanup_processed` so it is not
/// re-processed on future runs.
pub fn cleanup_unprocessed_recipe_intros() -> Result<IntroCleanupSummary, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let mut stmt = conn
        .prepare(
            "SELECT id FROM recipes WHERE id NOT IN (SELECT recipe_id FROM recipe_intro_cleanup_processed)",
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let ids: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        .flatten()
        .collect();
    drop(stmt);
    drop(conn);

    let mut summary = IntroCleanupSummary {
        scanned: ids.len(),
        ..Default::default()
    };

    for id in ids {
        let Some(mut recipe) = read_recipe(&id) else {
            summary.failed += 1;
            let msg = format!("Failed to read recipe {id}");
            tracing::warn!(recipe_id = %id, "Intro cleanup: {msg}");
            push_detail_line(&mut summary.details, msg);
            continue;
        };

        let (new_markdown, stripped_intro) = strip_recipe_intro_from_markdown(&recipe.markdown);
        let changed = stripped_intro.is_some();

        if let Some(intro) = stripped_intro {
            let intro_chars = intro.chars().count();
            recipe.markdown = new_markdown;
            let desc_is_empty = recipe
                .description
                .as_deref()
                .map(|d| d.trim().is_empty())
                .unwrap_or(true);
            if desc_is_empty {
                recipe.description = Some(intro);
            }
            recipe.steps.clear();
            if let Err(e) = save_recipe(&recipe) {
                summary.failed += 1;
                let msg = format!("Failed to save recipe \"{}\" ({}): {e}", recipe.title, id);
                tracing::warn!(recipe_id = %id, "Intro cleanup: {msg}");
                push_detail_line(&mut summary.details, msg);
                continue;
            }
            summary.updated += 1;
            let note = if desc_is_empty {
                "copied to description"
            } else {
                "kept existing description"
            };
            let msg = format!(
                "Stripped intro ({intro_chars} chars) from \"{}\" ({id}) [{note}]",
                recipe.title
            );
            tracing::info!(recipe_id = %id, intro_chars = intro_chars, copied_to_description = desc_is_empty, "Intro cleanup: {msg}");
            push_detail_line(&mut summary.details, msg);
        } else {
            summary.unchanged += 1;
        }

        if let Ok(conn) = open_db() {
            let now = unix_now_secs();
            let _ = conn.execute(
                "INSERT OR REPLACE INTO recipe_intro_cleanup_processed (recipe_id, processed_at, changed) VALUES (?1, ?2, ?3)",
                rusqlite::params![&id, now, if changed { 1 } else { 0 }],
            );
        }
    }

    Ok(summary)
}

// ===========================================================================
// Scheduled Maintenance Job Helpers (#1, #2, #3, #4, #6)
// ===========================================================================

#[derive(Debug, Clone, Default)]
pub struct ExpiredCleanupSummary {
    pub oauth_tokens: usize,
    pub oauth_codes: usize,
    pub recipe_shares: usize,
}

const NUTRITION_BACKFILL_BATCH_SIZE: usize = 20;
const NUTRITION_GEMINI_CHUNK_SIZE: usize = 10;
const NUTRITION_BACKFILL_DELAY_MS: u64 = 500;
const MAX_NUTRITION_RETRY_ATTEMPTS: i64 = 3;

#[derive(Debug, Clone, Default)]
pub struct NutritionBackfillSummary {
    pub scanned: usize,
    pub estimated: usize,
    pub estimated_local: usize,
    pub estimated_gemini: usize,
    pub gemini_calls: usize,
    pub already_present: usize,
    pub skipped_no_ingredients: usize,
    pub skipped_no_api_key: bool,
    pub remaining: usize,
    pub failed: usize,
    pub details: Vec<String>,
}

/// Scans unprocessed recipes without nutritional info, marks recipes that already have
/// `nutrition_json` as processed (never re-processing them), estimates common recipes locally
/// via the bundled USDA table (0 API credits), and batches up to 10 remaining recipes per
/// Gemini call when a Gemini API key is configured.
pub fn backfill_unprocessed_recipe_nutrition() -> Result<NutritionBackfillSummary, std::io::Error> {
    backfill_recipe_nutrition_inner(false)
}

/// Recalculates nutrition info for all recipes (ignoring the processed queue and
/// overwriting existing `nutrition_json` values).
pub fn recalculate_all_recipe_nutrition() -> Result<NutritionBackfillSummary, std::io::Error> {
    backfill_recipe_nutrition_inner(true)
}

fn backfill_recipe_nutrition_inner(
    force_recalculate: bool,
) -> Result<NutritionBackfillSummary, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let rows: Vec<(String, Option<String>)> = if force_recalculate {
        let mut stmt = conn
            .prepare("SELECT r.id, r.nutrition_json FROM recipes r")
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
            .flatten()
            .collect()
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT r.id, r.nutrition_json
                 FROM recipes r
                 LEFT JOIN recipe_nutrition_processed p ON p.recipe_id = r.id
                 WHERE p.recipe_id IS NULL
                    OR (p.status = 'retry' AND p.attempts < ?1)",
            )
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        stmt.query_map([MAX_NUTRITION_RETRY_ATTEMPTS], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        .flatten()
        .collect()
    };
    drop(conn);

    let mut summary = NutritionBackfillSummary {
        scanned: rows.len(),
        ..Default::default()
    };

    let has_key = crate::importer::has_gemini_api_key();
    if !has_key {
        summary.skipped_no_api_key = true;
    }

    let mark_processed = |recipe_id: &str, status: &str| {
        if let Ok(conn) = open_db() {
            let now = unix_now_secs();
            let _ = conn.execute(
                "INSERT OR REPLACE INTO recipe_nutrition_processed (recipe_id, processed_at, status, attempts) VALUES (?1, ?2, ?3, 0)",
                rusqlite::params![recipe_id, now, status],
            );
        }
    };
    let record_retry_failure = |recipe_id: &str| -> i64 {
        let mut attempts = 1i64;
        if let Ok(conn) = open_db() {
            let now = unix_now_secs();
            attempts = conn
                .query_row(
                    "SELECT attempts FROM recipe_nutrition_processed WHERE recipe_id = ?1",
                    [recipe_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap_or(0)
                + 1;
            let status = if attempts >= MAX_NUTRITION_RETRY_ATTEMPTS {
                "failed"
            } else {
                "retry"
            };
            let _ = conn.execute(
                "INSERT OR REPLACE INTO recipe_nutrition_processed (recipe_id, processed_at, status, attempts) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![recipe_id, now, status, attempts],
            );
        }
        attempts
    };

    let format_macros = |info: &crate::models::NutritionInfo| -> String {
        let cal = info
            .calories
            .map(|v| format!("{:.0} kcal", v))
            .unwrap_or_else(|| "?".into());
        let p = info
            .protein_g
            .map(|v| format!("{:.0}g", v))
            .unwrap_or_else(|| "?".into());
        let c = info
            .carbs_g
            .map(|v| format!("{:.0}g", v))
            .unwrap_or_else(|| "?".into());
        let f = info
            .fat_g
            .map(|v| format!("{:.0}g", v))
            .unwrap_or_else(|| "?".into());
        format!("{cal}, P {p}, C {c}, F {f}")
    };

    let mut gemini_queue: Vec<crate::models::Recipe> = Vec::new();

    for (id, nutrition_json) in rows {
        let has_existing_nutrition = nutrition_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<crate::models::NutritionInfo>(s).ok())
            .is_some_and(|n| !n.is_empty());

        if !force_recalculate && has_existing_nutrition {
            mark_processed(&id, "existing");
            summary.already_present += 1;
            let msg =
                format!("Skipped recipe {id}: nutritional info already present (marked processed)");
            tracing::debug!("{msg}");
            push_detail_line(&mut summary.details, msg);
            continue;
        }

        let Some(mut recipe) = read_recipe(&id) else {
            summary.failed += 1;
            let msg = format!("Failed to read recipe {id}");
            tracing::warn!(recipe_id = %id, "Nutrition backfill: {msg}");
            push_detail_line(&mut summary.details, msg);
            continue;
        };

        if recipe.ingredients.is_empty() {
            mark_processed(&id, "no_ingredients");
            summary.skipped_no_ingredients += 1;
            let msg = format!("Skipped \"{}\" ({id}): no ingredients listed", recipe.title);
            push_detail_line(&mut summary.details, msg);
            continue;
        }

        // #5: Try local USDA lookup first (0 Gemini API credits).
        if let Some(local_info) =
            crate::nutrition::estimate_nutrition_locally(&recipe.ingredients, recipe.servings)
        {
            let macro_str = format_macros(&local_info);
            recipe.nutrition = Some(local_info);
            if let Err(e) = save_recipe(&recipe) {
                summary.failed += 1;
                let msg = format!(
                    "Failed to save local nutrition for \"{}\" ({id}): {e}",
                    recipe.title
                );
                tracing::warn!(recipe_id = %id, "Nutrition backfill: {msg}");
                push_detail_line(&mut summary.details, msg);
                continue;
            }
            mark_processed(&id, "local");
            summary.estimated += 1;
            summary.estimated_local += 1;
            let msg = format!(
                "Estimated locally (0 credits) for \"{}\" ({id}): {macro_str}",
                recipe.title
            );
            tracing::info!(recipe_id = %id, source = "local", "Nutrition backfill: {msg}");
            push_detail_line(&mut summary.details, msg);
            continue;
        }

        if !has_key {
            continue;
        }

        if gemini_queue.len() >= NUTRITION_BACKFILL_BATCH_SIZE {
            summary.remaining += 1;
            continue;
        }

        gemini_queue.push(recipe);
    }

    // #1: Batch remaining unmatched recipes into chunks of 10 per Gemini request.
    if has_key && !gemini_queue.is_empty() {
        for (chunk_idx, chunk) in gemini_queue
            .chunks_mut(NUTRITION_GEMINI_CHUNK_SIZE)
            .enumerate()
        {
            if chunk_idx > 0 {
                std::thread::sleep(std::time::Duration::from_millis(
                    NUTRITION_BACKFILL_DELAY_MS,
                ));
            }
            let batch_items: Vec<crate::importer::NutritionBatchItem> = chunk
                .iter()
                .map(|r| crate::importer::NutritionBatchItem {
                    id: r.id.clone(),
                    title: r.title.clone(),
                    servings: r.servings,
                    ingredients: r.ingredients.clone(),
                })
                .collect();
            summary.gemini_calls += 1;

            let batch_res = run_async_blocking(async move {
                crate::importer::estimate_nutrition_batch_with_gemini(&batch_items).await
            })
            .unwrap_or_else(|e| Err(format!("Async task panicked: {e}")));

            match batch_res {
                Ok(mut results) => {
                    for recipe in chunk.iter_mut() {
                        if let Some(info) = results.remove(&recipe.id) {
                            let macro_str = format_macros(&info);
                            recipe.nutrition = Some(info);
                            if let Err(e) = save_recipe(recipe) {
                                summary.failed += 1;
                                let msg = format!(
                                    "Failed to save nutrition for \"{}\" ({}): {e}",
                                    recipe.title, recipe.id
                                );
                                tracing::warn!(recipe_id = %recipe.id, "Nutrition backfill: {msg}");
                                push_detail_line(&mut summary.details, msg);
                                continue;
                            }
                            mark_processed(&recipe.id, "estimated");
                            summary.estimated += 1;
                            summary.estimated_gemini += 1;
                            let msg = format!(
                                "Estimated via Gemini batch for \"{}\" ({}): {macro_str}",
                                recipe.title, recipe.id
                            );
                            tracing::info!(recipe_id = %recipe.id, source = "gemini_batch", "Nutrition backfill: {msg}");
                            push_detail_line(&mut summary.details, msg);
                        } else {
                            let attempts = record_retry_failure(&recipe.id);
                            summary.failed += 1;
                            let suffix = if attempts >= MAX_NUTRITION_RETRY_ATTEMPTS {
                                " (max retries reached; marked failed)"
                            } else {
                                ""
                            };
                            let msg = format!(
                                "Gemini batch omitted nutrition for \"{}\" ({}) [attempt {attempts}/{MAX_NUTRITION_RETRY_ATTEMPTS}]{suffix}",
                                recipe.title, recipe.id
                            );
                            tracing::warn!(recipe_id = %recipe.id, attempts = attempts, "Nutrition backfill: {msg}");
                            push_detail_line(&mut summary.details, msg);
                        }
                    }
                }
                Err(e) => {
                    for recipe in chunk.iter() {
                        record_retry_failure(&recipe.id);
                    }
                    summary.failed += chunk.len();
                    let msg = format!(
                        "Gemini nutrition batch ({} recipes) failed: {e}",
                        chunk.len()
                    );
                    tracing::warn!("Nutrition backfill: {msg}");
                    push_detail_line(&mut summary.details, msg);
                }
            }
        }
    }

    if !has_key {
        push_detail_line(
            &mut summary.details,
            "Gemini API key not configured; recipes not matched by local USDA table were left unprocessed.".to_string(),
        );
    } else if summary.remaining > 0 {
        push_detail_line(
            &mut summary.details,
            format!(
                "Batch cap ({NUTRITION_BACKFILL_BATCH_SIZE}) reached; {} recipe(s) left queued for next run.",
                summary.remaining
            ),
        );
    }

    Ok(summary)
}

/// Runs an async future synchronously without panicking when called inside a Tokio runtime
/// (such as `spawn_blocking` workers or async tests) by running the current-thread runtime on
/// a clean OS thread when a runtime context is already entered.
fn run_async_blocking<F, T>(fut: F) -> Result<T, String>
where
    F: std::future::Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    if tokio::runtime::Handle::try_current().is_ok() {
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("Failed to build Tokio runtime: {e}"))?;
            Ok(rt.block_on(fut))
        })
        .join()
        .map_err(|_| "Background async thread panicked".to_string())?
    } else {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| format!("Failed to build Tokio runtime: {e}"))?;
        Ok(rt.block_on(fut))
    }
}

pub fn clear_all_thumbnails() -> Result<usize, std::io::Error> {
    let thumbs_dir = std::path::Path::new("data/uploads/thumbs");
    if !thumbs_dir.exists() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for entry in std::fs::read_dir(thumbs_dir)? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if path.is_file() && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    tracing::info!("Cleared {removed} thumbnail file(s) from data/uploads/thumbs");
    Ok(removed)
}

pub fn reset_processed_table(table: &str) -> Result<usize, std::io::Error> {
    let sql = match table {
        "recipe_cleanup_processed" => "DELETE FROM recipe_cleanup_processed",
        "recipe_intro_cleanup_processed" => "DELETE FROM recipe_intro_cleanup_processed",
        "recipe_nutrition_processed" => "DELETE FROM recipe_nutrition_processed",
        _ => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("Unsupported processed table: {table}"),
            ));
        }
    };
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(sql, [])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn cleanup_expired_tokens_and_shares() -> Result<ExpiredCleanupSummary, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let now = unix_now_secs();
    let oauth_tokens = conn
        .execute(
            "DELETE FROM oauth_tokens WHERE refresh_expires_at < ?1",
            [now],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let oauth_codes = conn
        .execute("DELETE FROM oauth_auth_codes WHERE expires_at < ?1", [now])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let recipe_shares = conn
        .execute(
            "DELETE FROM recipe_shares WHERE expires_at IS NOT NULL AND expires_at < ?1",
            [now],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(ExpiredCleanupSummary {
        oauth_tokens,
        oauth_codes,
        recipe_shares,
    })
}

#[derive(Debug, Clone, Default)]
pub struct OrphanCleanupSummary {
    pub scanned: usize,
    pub removed_uploads: usize,
    pub removed_thumbs: usize,
    pub details: Vec<String>,
}

/// Returns the canonical thumbnail filename (`{stem}.webp`) so `foo.jpg` -> `foo.webp`
/// and `foo.webp` -> `foo.webp` (never `.jpg.webp` or `.webp.webp`).
fn thumb_filename(source_filename: &str) -> String {
    let stem = std::path::Path::new(source_filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(source_filename);
    format!("{stem}.webp")
}

pub fn cleanup_orphaned_uploads() -> Result<OrphanCleanupSummary, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let mut referenced = std::collections::HashSet::new();
    let mut insert_ref = |raw: &str| {
        if let Some(name) = std::path::Path::new(raw)
            .file_name()
            .and_then(|s| s.to_str())
        {
            referenced.insert(name.to_lowercase());
            referenced.insert(thumb_filename(name).to_lowercase());
        }
    };

    // 1. Recipe images and recipe-level combustion CSVs
    {
        let mut stmt = conn
            .prepare("SELECT image, combustion_csv FROM recipes")
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            })
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        for row in rows {
            let (img, csv) = row.map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            for raw in [img, csv].into_iter().flatten() {
                insert_ref(&raw);
            }
        }
    }

    // 2. Cook-history CSVs and photos stored on recipe_cook_log
    {
        let mut stmt = conn
            .prepare(
                "SELECT combustion_csv, cook_photo FROM recipe_cook_log \
                 WHERE combustion_csv IS NOT NULL OR cook_photo IS NOT NULL",
            )
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            })
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        for row in rows {
            let (csv, photo) =
                row.map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            for raw in [csv, photo].into_iter().flatten() {
                insert_ref(&raw);
            }
        }
    }

    // 3. User avatars stored locally in data/uploads
    {
        let mut stmt = conn
            .prepare("SELECT avatar_url FROM users WHERE avatar_url IS NOT NULL")
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        for row in rows {
            let avatar = row.map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            insert_ref(&avatar);
        }
    }

    // 4. Recipe version history snapshots
    {
        let mut stmt = conn
            .prepare("SELECT snapshot_json FROM recipe_versions")
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        for row in rows {
            let snap_str = row.map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&snap_str) {
                for key in ["image", "combustion_csv"] {
                    if let Some(raw) = val.get(key).and_then(|v| v.as_str()) {
                        insert_ref(raw);
                    }
                }
            }
        }
    }

    // 5. Preserve custom uploaded site logo if stored in data/uploads
    if let Some(logo) = get_setting("site_logo_url") {
        insert_ref(&logo);
    }
    drop(conn);

    let mut summary = OrphanCleanupSummary::default();
    let uploads_dir = std::path::Path::new("data/uploads");
    if let Ok(entries) = std::fs::read_dir(uploads_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            summary.scanned += 1;
            if !referenced.contains(&name.to_lowercase()) && std::fs::remove_file(&path).is_ok() {
                summary.removed_uploads += 1;
                let msg = format!("Removed orphaned upload: {name}");
                tracing::info!("{msg}");
                push_detail_line(&mut summary.details, msg);
            }
        }
    }

    let thumbs_dir = uploads_dir.join("thumbs");
    if let Ok(entries) = std::fs::read_dir(thumbs_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            summary.scanned += 1;
            if !referenced.contains(&name.to_lowercase()) && std::fs::remove_file(&path).is_ok() {
                summary.removed_thumbs += 1;
                let msg = format!("Removed orphaned thumbnail: {name}");
                tracing::info!("{msg}");
                push_detail_line(&mut summary.details, msg);
            }
        }
    }

    Ok(summary)
}

pub fn optimize_sqlite_db() -> Result<String, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let mut detail = String::new();
    if let Ok((busy, log, checkpointed)) =
        conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
    {
        detail = format!("WAL checkpoint busy={busy}, log={log}, checkpointed={checkpointed}");
    }
    conn.execute_batch("PRAGMA optimize;")
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    if detail.is_empty() {
        detail = "PRAGMA optimize completed".to_string();
    } else {
        detail.push_str("; PRAGMA optimize completed");
    }
    Ok(detail)
}

#[derive(Debug, Clone, Default)]
pub struct ImageCacheBackfillSummary {
    pub scanned: usize,
    pub cached: usize,
    pub failed: usize,
    pub details: Vec<String>,
}

pub fn backfill_external_recipe_images() -> Result<ImageCacheBackfillSummary, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let mut stmt = conn
        .prepare(
            "SELECT id, image FROM recipes WHERE image LIKE 'http://%' OR image LIKE 'https://%'",
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let targets: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        .flatten()
        .collect();
    drop(stmt);
    drop(conn);

    let mut summary = ImageCacheBackfillSummary {
        scanned: targets.len(),
        ..Default::default()
    };
    if targets.is_empty() {
        return Ok(summary);
    }

    for (id, url) in targets {
        let url_clone = url.clone();
        let cached =
            run_async_blocking(
                async move { crate::importer::cache_external_image(&url_clone).await },
            )
            .ok()
            .flatten();
        match cached {
            Some(local_path) => {
                if let Ok(conn) = open_db()
                    && conn
                        .execute(
                            "UPDATE recipes SET image = ?1 WHERE id = ?2",
                            rusqlite::params![&local_path, &id],
                        )
                        .is_ok()
                {
                    bump_recipes_version();
                    summary.cached += 1;
                    let msg =
                        format!("Cached external image for recipe {id}: {url} -> {local_path}");
                    tracing::info!("{msg}");
                    push_detail_line(&mut summary.details, msg);
                } else {
                    summary.failed += 1;
                    let msg = format!("Failed to update recipe {id} image path after download");
                    tracing::warn!("{msg}");
                    push_detail_line(&mut summary.details, msg);
                }
            }
            None => {
                summary.failed += 1;
                let msg = format!("Failed to download external image for recipe {id}: {url}");
                tracing::warn!("{msg}");
                push_detail_line(&mut summary.details, msg);
            }
        }
    }

    Ok(summary)
}

pub fn prune_audit_logs(keep_max: usize) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let keep = keep_max.clamp(100, 100_000) as i64;
    conn.execute(
        "DELETE FROM audit_log WHERE id NOT IN (SELECT id FROM audit_log ORDER BY id DESC LIMIT ?1)",
        [keep],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn delete_meal_plan_item(user_id: &str, recipe_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    conn.execute(
        "DELETE FROM meal_plans WHERE user_id = ?1 AND recipe_id = ?2",
        rusqlite::params![user_id, recipe_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn save_shopping_list(
    user_id: &str,
    items: &[crate::models::ShoppingItem],
) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    let items_json = serde_json::to_string(items)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    conn.execute(
        "INSERT OR REPLACE INTO saved_shopping_lists (user_id, items_json, updated_at) VALUES (?1, ?2, datetime('now', 'localtime'))",
        [user_id, &items_json],
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn read_shopping_list(user_id: &str) -> Option<Vec<crate::models::ShoppingItem>> {
    let conn = open_db().ok()?;
    let mut stmt = conn
        .prepare("SELECT items_json FROM saved_shopping_lists WHERE user_id = ?1")
        .ok()?;
    let items_json: String = stmt.query_row([user_id], |row| row.get(0)).ok()?;
    serde_json::from_str(&items_json).ok()
}

pub fn delete_shopping_list(user_id: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "DELETE FROM saved_shopping_lists WHERE user_id = ?1",
        [user_id],
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn list_spices() -> Vec<String> {
    let mut spices = Vec::new();
    if let Ok(conn) = open_db() {
        if let Ok(mut stmt) = conn.prepare("SELECT name FROM spices ORDER BY name ASC") {
            if let Ok(mut rows) = stmt.query([]) {
                while let Ok(Some(row)) = rows.next() {
                    if let Ok(name) = row.get(0) {
                        spices.push(name);
                    }
                }
            }
        }
    }
    spices
}

fn env_matches_admin_email(email: &str) -> bool {
    std::env::var("ADMIN_EMAIL")
        .ok()
        .map(|e| e.trim().to_string())
        .filter(|e| !e.is_empty())
        .is_some_and(|admin_email| email.eq_ignore_ascii_case(&admin_email))
}

pub fn find_user_by_email(email: &str) -> Option<crate::models::User> {
    let conn = open_db().ok()?;
    let mut stmt = conn
        .prepare(
            "SELECT id, email, password_hash, created_at, COALESCE(is_admin, 0) FROM users WHERE LOWER(email) = LOWER(?1)",
        )
        .ok()?;
    stmt.query_row([email], |row| {
        let email_val: String = row.get(1)?;
        let db_admin: i32 = row.get(4)?;
        Ok(crate::models::User {
            id: row.get(0)?,
            is_admin: db_admin != 0 || env_matches_admin_email(&email_val),
            email: email_val,
            password_hash: row.get(2)?,
            created_at: row.get(3)?,
        })
    })
    .ok()
}

#[allow(dead_code)]
pub fn set_user_avatar_url(user_id: &str, avatar_url: Option<&str>) {
    let cleaned = avatar_url
        .map(str::trim)
        .filter(|u| !u.is_empty() && (u.starts_with("https://") || u.starts_with("http://")));
    let Some(url) = cleaned else {
        return;
    };
    if let Ok(conn) = open_db() {
        let _ = conn.execute(
            "UPDATE users SET avatar_url = ?1 WHERE id = ?2",
            rusqlite::params![url, user_id],
        );
    }
}

pub fn get_user_avatar_url(user_id: &str) -> Option<String> {
    let conn = open_db().ok()?;
    conn.query_row(
        "SELECT avatar_url FROM users WHERE id = ?1",
        [user_id],
        |r| r.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
    .filter(|s| !s.trim().is_empty())
}

pub fn find_user_by_id(id: &str) -> Option<crate::models::User> {
    let conn = open_db().ok()?;
    let mut stmt = conn
        .prepare("SELECT id, email, password_hash, created_at, COALESCE(is_admin, 0) FROM users WHERE id = ?1")
        .ok()?;
    stmt.query_row([id], |row| {
        let email_val: String = row.get(1)?;
        let db_admin: i32 = row.get(4)?;
        Ok(crate::models::User {
            id: row.get(0)?,
            is_admin: db_admin != 0 || env_matches_admin_email(&email_val),
            email: email_val,
            password_hash: row.get(2)?,
            created_at: row.get(3)?,
        })
    })
    .ok()
}

pub fn is_user_admin(user_id: &str) -> bool {
    find_user_by_id(user_id).is_some_and(|u| u.is_admin)
}

pub fn create_oidc_session(user_id: &str, sub: Option<&str>, sid: Option<&str>) -> String {
    let session_id = format!("oidc_sess_{}", uuid::Uuid::new_v4());
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return user_id.to_string(),
    };
    let sub_clean = sub.map(str::trim).filter(|s| !s.is_empty());
    let sid_clean = sid.map(str::trim).filter(|s| !s.is_empty());
    if conn
        .execute(
            "INSERT INTO oidc_sessions (session_id, user_id, sub, sid, revoked) VALUES (?1, ?2, ?3, ?4, 0)",
            rusqlite::params![&session_id, user_id, sub_clean, sid_clean],
        )
        .is_ok()
    {
        session_id
    } else {
        user_id.to_string()
    }
}

pub fn resolve_session_user_id(session_token: &str) -> Option<String> {
    let trimmed = session_token.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("sess_") {
        let uid = resolve_user_session(trimmed)?;
        return find_user_by_id(&uid).map(|u| u.id);
    }
    if trimmed.starts_with("oidc_sess_") {
        let conn = open_db().ok()?;
        let mut stmt = conn
            .prepare(
                "SELECT user_id, COALESCE(revoked, 0) FROM oidc_sessions WHERE session_id = ?1",
            )
            .ok()?;
        let (user_id, revoked): (String, i32) = stmt
            .query_row([trimmed], |row| Ok((row.get(0)?, row.get(1)?)))
            .ok()?;
        if revoked == 0 {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64;
            let _ = conn.execute(
                "UPDATE user_sessions SET last_seen_at = ?1 WHERE token = ?2 AND last_seen_at < ?3",
                rusqlite::params![now, trimmed, now - 60],
            );
            find_user_by_id(&user_id).map(|u| u.id)
        } else {
            None
        }
    } else {
        None
    }
}

pub fn revoke_all_user_sessions(user_id: &str) {
    if let Ok(conn) = open_db() {
        let _ = conn.execute("DELETE FROM user_sessions WHERE user_id = ?1", [user_id]);
        let _ = conn.execute(
            "UPDATE oidc_sessions SET revoked = 1 WHERE user_id = ?1",
            [user_id],
        );
    }
}

pub fn revoke_oidc_session_by_token(session_token: &str) {
    delete_user_session_by_token(session_token);
    if !session_token.starts_with("oidc_sess_") {
        return;
    }
    if let Ok(conn) = open_db() {
        let _ = conn.execute(
            "UPDATE oidc_sessions SET revoked = 1 WHERE session_id = ?1",
            [session_token],
        );
    }
}

pub fn revoke_oidc_sessions(sub: Option<&str>, sid: Option<&str>) -> usize {
    let sub_clean = sub.map(str::trim).filter(|s| !s.is_empty());
    let sid_clean = sid.map(str::trim).filter(|s| !s.is_empty());
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return 0,
    };
    match (sub_clean, sid_clean) {
        (Some(sub_val), Some(sid_val)) => conn
            .execute(
                "UPDATE oidc_sessions SET revoked = 1 WHERE sid = ?1 OR (sub = ?2 AND (sid IS NULL OR sid = ''))",
                rusqlite::params![sid_val, sub_val],
            )
            .unwrap_or(0),
        (None, Some(sid_val)) => conn
            .execute(
                "UPDATE oidc_sessions SET revoked = 1 WHERE sid = ?1",
                rusqlite::params![sid_val],
            )
            .unwrap_or(0),
        (Some(sub_val), None) => conn
            .execute(
                "UPDATE oidc_sessions SET revoked = 1 WHERE sub = ?1 OR user_id = ?1",
                rusqlite::params![sub_val],
            )
            .unwrap_or(0),
        (None, None) => 0,
    }
}

pub fn save_user(user: &crate::models::User) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let is_admin_int = if user.is_admin || env_matches_admin_email(&user.email) {
        1
    } else {
        0
    };
    conn.execute(
        "INSERT INTO users (id, email, password_hash, created_at, is_admin) \
         VALUES (?1, ?2, ?3, COALESCE(NULLIF(?4, ''), datetime('now', 'localtime')), ?5) \
         ON CONFLICT(id) DO UPDATE SET \
             email = excluded.email, \
             password_hash = excluded.password_hash, \
             is_admin = excluded.is_admin",
        (
            &user.id,
            &user.email,
            &user.password_hash,
            &user.created_at,
            is_admin_int,
        ),
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn list_users() -> Vec<crate::models::User> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut stmt = match conn
        .prepare("SELECT id, email, password_hash, created_at, COALESCE(is_admin, 0) FROM users ORDER BY email ASC")
    {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let user_iter = stmt.query_map([], |row| {
        let email_val: String = row.get(1)?;
        let db_admin: i32 = row.get(4)?;
        Ok(crate::models::User {
            id: row.get(0)?,
            is_admin: db_admin != 0 || env_matches_admin_email(&email_val),
            email: email_val,
            password_hash: row.get(2)?,
            created_at: row.get(3)?,
        })
    });
    match user_iter {
        Ok(iter) => iter.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct UserDataSummary {
    pub recipe_count: usize,
    pub public_recipe_count: usize,
    pub private_recipe_count: usize,
    pub favorite_count: usize,
    pub cook_log_count: usize,
    pub notes_count: usize,
    pub meal_plan_count: usize,
    pub shopping_list_count: usize,
    pub api_token_count: usize,
    pub oauth_grant_count: usize,
    pub share_link_count: usize,
    pub household_name: Option<String>,
}

pub fn get_user_data_summary(user_id: &str) -> UserDataSummary {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return UserDataSummary::default(),
    };
    let count_one = |sql: &str, param: &str| -> usize {
        conn.query_row(sql, [param], |row| row.get::<_, i64>(0))
            .unwrap_or(0) as usize
    };
    let now = unix_now_secs();
    let scope_id = resolve_household_scope(user_id);

    let recipe_count = count_one("SELECT COUNT(*) FROM recipes WHERE owner_id = ?1", user_id);
    let public_recipe_count = count_one(
        "SELECT COUNT(*) FROM recipes WHERE owner_id = ?1 AND COALESCE(is_public, 1) != 0",
        user_id,
    );
    let private_recipe_count = recipe_count.saturating_sub(public_recipe_count);
    let favorite_count = count_one(
        "SELECT COUNT(*) FROM user_favorites WHERE user_id = ?1",
        user_id,
    );
    let cook_log_count = count_one(
        "SELECT COUNT(*) FROM recipe_cook_log WHERE user_id = ?1",
        user_id,
    );
    let notes_count = count_one(
        "SELECT COUNT(*) FROM user_recipe_notes WHERE user_id = ?1 AND TRIM(notes) != ''",
        user_id,
    );
    let meal_plan_count = count_one(
        "SELECT COUNT(*) FROM meal_plans WHERE user_id = ?1",
        &scope_id,
    );
    let shopping_list_count = count_one(
        "SELECT COUNT(*) FROM saved_shopping_lists WHERE user_id = ?1",
        &scope_id,
    );
    let api_token_count = count_one(
        "SELECT COUNT(*) FROM user_api_tokens WHERE user_id = ?1",
        user_id,
    );
    let oauth_grant_count = conn
        .query_row(
            "SELECT COUNT(*) FROM oauth_tokens WHERE user_id = ?1 AND refresh_expires_at >= ?2",
            rusqlite::params![user_id, now],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0) as usize;
    let share_link_count = conn
        .query_row(
            "SELECT COUNT(*) FROM recipe_shares WHERE created_by = ?1 AND (expires_at IS NULL OR expires_at >= ?2)",
            rusqlite::params![user_id, now],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0) as usize;
    let household_name: Option<String> = conn
        .query_row(
            "SELECT h.name FROM households h JOIN household_members m ON m.household_id = h.id WHERE m.user_id = ?1",
            [user_id],
            |row| row.get(0),
        )
        .ok();

    UserDataSummary {
        recipe_count,
        public_recipe_count,
        private_recipe_count,
        favorite_count,
        cook_log_count,
        notes_count,
        meal_plan_count,
        shopping_list_count,
        api_token_count,
        oauth_grant_count,
        share_link_count,
        household_name,
    }
}

pub fn delete_user(id: &str) -> Result<(), std::io::Error> {
    let mut conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let tx = conn
        .transaction()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    // Delete user's meal plans
    tx.execute("DELETE FROM meal_plans WHERE user_id = ?1", [id])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    // Delete user's favorites
    tx.execute("DELETE FROM user_favorites WHERE user_id = ?1", [id])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    // Delete user's recipes
    tx.execute("DELETE FROM recipes WHERE owner_id = ?1", [id])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    // Delete user's passkeys
    tx.execute("DELETE FROM user_passkeys WHERE user_id = ?1", [id])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    // Delete user's OIDC sessions, web sessions, MFA, preferences, linked accounts, invites, etc.
    let _ = tx.execute("DELETE FROM oidc_sessions WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM user_sessions WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM user_mfa WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM user_linked_accounts WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM user_preferences WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM user_recipe_notes WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM recipe_cook_logs WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM saved_shopping_lists WHERE user_id = ?1", [id]);
    let _ = tx.execute(
        "DELETE FROM household_invites WHERE target_user_id = ?1 OR invited_by_user_id = ?1",
        [id],
    );
    let _ = tx.execute("DELETE FROM household_members WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM households WHERE id NOT IN (SELECT DISTINCT household_id FROM household_members)", []);
    let _ = tx.execute("DELETE FROM oauth_tokens WHERE user_id = ?1", [id]);
    let _ = tx.execute("DELETE FROM oauth_auth_codes WHERE user_id = ?1", [id]);

    // Delete user's API tokens
    let _ = tx.execute("DELETE FROM user_api_tokens WHERE user_id = ?1", [id]);

    // Delete the user
    tx.execute("DELETE FROM users WHERE id = ?1", [id])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    tx.commit()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    invalidate_household_cache(id);
    invalidate_api_token_cache_for_db();
    Ok(())
}

pub fn update_user_password(id: &str, password_hash: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "UPDATE users SET password_hash = ?1 WHERE id = ?2",
        [password_hash, id],
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn update_user_admin(id: &str, is_admin: bool) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let flag: i64 = if is_admin { 1 } else { 0 };
    conn.execute(
        "UPDATE users SET is_admin = ?1 WHERE id = ?2",
        rusqlite::params![flag, id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn get_setting(key: &str) -> Option<String> {
    let conn = open_db().ok()?;
    let val: String = conn
        .query_row(
            "SELECT value FROM system_settings WHERE key = ?1",
            [key],
            |row| row.get(0),
        )
        .ok()?;
    if is_encrypted_setting_key(key) {
        Some(decrypt_secret_field(&val))
    } else {
        Some(val)
    }
}

pub fn set_setting(key: &str, value: &str) -> Result<(), std::io::Error> {
    let stored = if is_encrypted_setting_key(key) {
        encrypt_secret_field(value)
    } else {
        value.to_string()
    };
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "INSERT INTO system_settings (key, value, updated_at) VALUES (?1, ?2, CURRENT_TIMESTAMP)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP",
        rusqlite::params![key, stored],
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn delete_setting(key: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute("DELETE FROM system_settings WHERE key = ?1", [key])
        .map(|_| ())
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SystemStats {
    pub recipe_count: i64,
    pub public_recipe_count: i64,
    pub user_count: i64,
    pub admin_count: i64,
    pub passkey_count: i64,
    pub api_token_count: i64,
    pub db_size_bytes: u64,
    pub db_path: String,
    pub sqlite_version: String,
}

pub fn get_system_stats() -> SystemStats {
    let db_path = get_db_path();
    let db_size_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
    let conn = match rusqlite::Connection::open(&db_path) {
        Ok(c) => c,
        Err(_) => {
            return SystemStats {
                recipe_count: 0,
                public_recipe_count: 0,
                user_count: 0,
                admin_count: 0,
                passkey_count: 0,
                api_token_count: 0,
                db_size_bytes,
                db_path,
                sqlite_version: String::new(),
            };
        }
    };
    let count_sql = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap_or(0) };
    let sqlite_version: String = conn
        .query_row("SELECT sqlite_version()", [], |r| r.get(0))
        .unwrap_or_else(|_| "unknown".to_string());

    SystemStats {
        recipe_count: count_sql("SELECT COUNT(*) FROM recipes"),
        public_recipe_count: count_sql("SELECT COUNT(*) FROM recipes WHERE is_public = 1"),
        user_count: count_sql("SELECT COUNT(*) FROM users"),
        admin_count: count_sql("SELECT COUNT(*) FROM users WHERE is_admin = 1"),
        passkey_count: count_sql("SELECT COUNT(*) FROM user_passkeys"),
        api_token_count: count_sql("SELECT COUNT(*) FROM user_api_tokens"),
        db_size_bytes,
        db_path,
        sqlite_version,
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct BackupFileInfo {
    pub filename: String,
    pub size_bytes: u64,
    pub created_at: String,
}

fn backups_dir() -> PathBuf {
    #[cfg(test)]
    {
        PathBuf::from("target/test_backups")
    }
    #[cfg(not(test))]
    {
        PathBuf::from("data/backups")
    }
}

pub fn list_db_backups() -> Vec<BackupFileInfo> {
    let dir = backups_dir();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.ends_with(".db") && !name.ends_with(".zip") {
            continue;
        }
        let meta = entry.metadata().ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified_secs = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        items.push(BackupFileInfo {
            filename: name.to_string(),
            size_bytes,
            created_at: format!("{modified_secs}"),
        });
    }
    items.sort_by(|a, b| b.filename.cmp(&a.filename));
    items
}

pub fn create_db_backup() -> Result<BackupFileInfo, std::io::Error> {
    let dir = backups_dir();
    std::fs::create_dir_all(&dir)?;
    let dur = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let filename = format!(
        "recipes_backup_{}_{}.db",
        dur.as_secs(),
        &uuid::Uuid::new_v4().to_string()[..8]
    );
    let dest = dir.join(&filename);
    let dest_str = dest.to_string_lossy().replace('\'', "''");
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute_batch(&format!("VACUUM INTO '{dest_str}'"))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600));
    }
    let size_bytes = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    Ok(BackupFileInfo {
        filename,
        size_bytes,
        created_at: format!("{}", dur.as_secs()),
    })
}

/// Opens a SQLite backup file read-only and runs `PRAGMA integrity_check;`.
pub fn verify_backup_integrity(filename: &str) -> Result<String, String> {
    if filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || !filename.ends_with(".db")
    {
        return Err("Invalid backup filename".to_string());
    }
    let path = backups_dir().join(filename);
    if !path.is_file() {
        return Err(format!("Backup file not found: {filename}"));
    }
    let conn =
        rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("Failed to open backup for integrity check: {e}"))?;
    let result: String = conn
        .query_row("PRAGMA integrity_check;", [], |row| row.get(0))
        .map_err(|e| format!("PRAGMA integrity_check failed: {e}"))?;
    if result.eq_ignore_ascii_case("ok") {
        Ok(result)
    } else {
        Err(format!("Backup integrity check failed: {result}"))
    }
}

pub fn delete_db_backup(filename: &str) -> Result<bool, std::io::Error> {
    // Reject path traversal
    if filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || (!filename.ends_with(".db") && !filename.ends_with(".zip"))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid backup filename",
        ));
    }
    let path = backups_dir().join(filename);
    if !path.is_file() {
        return Ok(false);
    }
    std::fs::remove_file(path)?;
    Ok(true)
}

/// Removes older SQLite backups beyond `keep_latest` (sorted newest first).
/// Returns the number of backup files deleted.
pub fn prune_old_backups(keep_latest: usize) -> usize {
    let backups = list_db_backups();
    let keep = keep_latest.max(1);
    let mut removed = 0usize;
    for old in backups.into_iter().skip(keep) {
        if let Ok(true) = delete_db_backup(&old.filename) {
            tracing::info!("Pruned old backup: {}", old.filename);
            removed += 1;
        }
    }
    removed
}

pub fn resolve_db_backup_path(filename: &str) -> Result<PathBuf, std::io::Error> {
    if filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || (!filename.ends_with(".db") && !filename.ends_with(".zip"))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid backup filename",
        ));
    }
    let path = backups_dir().join(filename);
    if !path.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "Backup not found",
        ));
    }
    Ok(path)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AuditLogEntry {
    pub id: i64,
    pub timestamp: String,
    pub actor_id: Option<String>,
    pub actor_email: Option<String>,
    pub action: String,
    pub details: Option<String>,
}

pub fn append_audit_log(
    actor_id: Option<&str>,
    actor_email: Option<&str>,
    action: &str,
    details: Option<&str>,
) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let _ = conn.execute(
        "CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            actor_id TEXT,
            actor_email TEXT,
            action TEXT NOT NULL,
            details TEXT
        )",
        [],
    );
    conn.execute(
        "INSERT INTO audit_log (actor_id, actor_email, action, details) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![actor_id, actor_email, action, details],
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn list_audit_logs(limit: usize) -> Vec<AuditLogEntry> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.execute(
        "CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            actor_id TEXT,
            actor_email TEXT,
            action TEXT NOT NULL,
            details TEXT
        )",
        [],
    );
    let mut stmt = match conn.prepare(
        "SELECT id, timestamp, actor_id, actor_email, action, details FROM ( \
             SELECT id, timestamp, actor_id, actor_email, action, details \
             FROM audit_log ORDER BY id DESC LIMIT ?1 \
         ) ORDER BY id ASC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = stmt.query_map([limit as i64], |row| {
        Ok(AuditLogEntry {
            id: row.get(0)?,
            timestamp: row.get(1)?,
            actor_id: row.get(2)?,
            actor_email: row.get(3)?,
            action: row.get(4)?,
            details: row.get(5)?,
        })
    });
    match rows {
        Ok(iter) => iter.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

pub fn restore_db_backup(filename: &str) -> Result<BackupFileInfo, std::io::Error> {
    if !filename.ends_with(".db") {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Only .db backup files can be restored",
        ));
    }
    let backup_path = resolve_db_backup_path(filename)?;

    // Validate that the selected backup is a readable SQLite database containing expected schema
    let backup_conn = rusqlite::Connection::open_with_flags(
        &backup_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(|e| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("Invalid SQLite backup file: {e}"),
        )
    })?;
    let has_recipes: i64 = backup_conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='recipes'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("Backup validation failed: {e}"),
            )
        })?;
    if has_recipes == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Backup file does not contain a valid Recipe Manager schema",
        ));
    }
    drop(backup_conn);

    // Snapshot the current database first for safety
    let safety_snapshot = create_db_backup()?;

    let db_path = PathBuf::from(get_db_path());
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp_path = db_path.with_extension("db.restore.tmp");
    std::fs::copy(&backup_path, &tmp_path)?;
    std::fs::rename(&tmp_path, &db_path)?;

    // Drain pooled connections and caches before atomically replacing DB
    drain_db_pool_and_caches();

    // Clean up any stale WAL/SHM sidecar files after atomic replace
    let wal_path = PathBuf::from(format!("{}-wal", db_path.display()));
    let shm_path = PathBuf::from(format!("{}-shm", db_path.display()));
    let _ = std::fs::remove_file(wal_path);
    let _ = std::fs::remove_file(shm_path);

    Ok(safety_snapshot)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ZipImportSummary {
    pub imported: usize,
    pub updated: usize,
    pub failed: usize,
    pub errors: Vec<String>,
}

pub fn import_all_recipes_zip(
    zip_bytes: &[u8],
    fallback_owner_id: &str,
) -> Result<ZipImportSummary, Box<dyn std::error::Error + Send + Sync>> {
    use std::io::Read;
    let cursor = std::io::Cursor::new(zip_bytes);
    let mut archive = zip::ZipArchive::new(cursor)?;
    let mut imported = 0usize;
    let mut updated = 0usize;
    let mut failed = 0usize;
    let mut errors = Vec::new();

    const MAX_ZIP_ENTRIES: usize = 2_000;
    const MAX_ENTRY_BYTES: u64 = 10 * 1024 * 1024;
    const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
    let mut total_bytes: u64 = 0;

    let entry_count = archive.len().min(MAX_ZIP_ENTRIES);
    for i in 0..entry_count {
        if total_bytes >= MAX_TOTAL_BYTES {
            errors.push("Archive exceeded cumulative decompression limit (100 MB)".to_string());
            break;
        }
        let entry = match archive.by_index(i) {
            Ok(e) => e,
            Err(e) => {
                failed += 1;
                errors.push(format!("Entry {i}: {e}"));
                continue;
            }
        };
        if entry.is_dir() {
            continue;
        }
        let name = match entry.name() {
            Ok(n) => n.to_string(),
            Err(e) => {
                failed += 1;
                errors.push(format!("Entry {i}: invalid filename ({e})"));
                continue;
            }
        };
        if !name.ends_with(".json") {
            continue;
        }
        let mut raw_buf = Vec::new();
        if let Err(e) = entry.take(MAX_ENTRY_BYTES + 1).read_to_end(&mut raw_buf) {
            failed += 1;
            errors.push(format!("{name}: failed to read ({e})"));
            continue;
        }
        if (raw_buf.len() as u64) > MAX_ENTRY_BYTES {
            failed += 1;
            errors.push(format!("{name}: entry exceeds 10 MB decompressed limit"));
            continue;
        }
        total_bytes = total_bytes.saturating_add(raw_buf.len() as u64);
        if total_bytes > MAX_TOTAL_BYTES {
            failed += 1;
            errors.push("Archive exceeded cumulative decompression limit (100 MB)".to_string());
            break;
        }
        let contents = match String::from_utf8(raw_buf) {
            Ok(s) => s,
            Err(e) => {
                failed += 1;
                errors.push(format!("{name}: invalid UTF-8 ({e})"));
                continue;
            }
        };
        let mut recipe: Recipe = match serde_json::from_str(&contents) {
            Ok(r) => r,
            Err(e) => {
                failed += 1;
                errors.push(format!("{name}: invalid recipe JSON ({e})"));
                continue;
            }
        };
        if recipe.title.trim().is_empty() {
            failed += 1;
            errors.push(format!("{name}: recipe title is empty"));
            continue;
        }
        if recipe.id.trim().is_empty() {
            recipe.id = slug::slugify(&recipe.title);
            if recipe.id.is_empty() {
                recipe.id = uuid::Uuid::new_v4().to_string();
            }
        }
        if recipe.owner_id.trim().is_empty() || find_user_by_id(&recipe.owner_id).is_none() {
            recipe.owner_id = fallback_owner_id.to_string();
        }
        let existed = read_recipe(&recipe.id).is_some();
        match save_recipe(&recipe) {
            Ok(()) => {
                if existed {
                    updated += 1;
                } else {
                    imported += 1;
                }
            }
            Err(e) => {
                failed += 1;
                errors.push(format!("{name}: failed to save ({e})"));
            }
        }
    }

    Ok(ZipImportSummary {
        imported,
        updated,
        failed,
        errors,
    })
}

pub fn export_all_recipes_zip() -> Result<Vec<u8>, Box<dyn std::error::Error + Send + Sync>> {
    use std::io::Write;
    let recipes = list_recipes_for_user(None);
    // For full admin export, query every recipe regardless of visibility
    let conn = open_db()?;
    let _ = conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -16000;",
    );
    let mut stmt = conn.prepare("SELECT id FROM recipes ORDER BY title ASC")?;
    let ids: Vec<String> = stmt
        .query_map([], |row| row.get(0))?
        .filter_map(|r| r.ok())
        .collect();
    let _ = recipes;

    let mut buf = Vec::new();
    {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for id in ids {
            // Read via direct query using owner_id bypass
            let owner: Option<String> = conn
                .query_row("SELECT owner_id FROM recipes WHERE id = ?1", [&id], |r| {
                    r.get(0)
                })
                .ok();
            if let Some(recipe) = read_recipe_for_user(&id, owner.as_deref()) {
                let json = serde_json::to_string_pretty(&recipe)?;
                zip.start_file(format!("recipes/{}.json", recipe.id), options)?;
                zip.write_all(json.as_bytes())?;
            }
        }
        zip.finish()?;
    }
    Ok(buf)
}

pub fn save_passkey(passkey: &crate::models::UserPasskey) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "INSERT OR REPLACE INTO user_passkeys (id, user_id, name, passkey_json, created_at) VALUES (?1, ?2, ?3, ?4, COALESCE(NULLIF(?5, ''), datetime('now', 'localtime')))",
        (&passkey.id, &passkey.user_id, &passkey.name, &passkey.passkey_json, &passkey.created_at),
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn find_passkeys_by_user_id(user_id: &str) -> Vec<crate::models::UserPasskey> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut stmt = match conn.prepare("SELECT id, user_id, name, passkey_json, created_at FROM user_passkeys WHERE user_id = ?1 ORDER BY created_at DESC") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let passkey_iter = stmt.query_map([user_id], |row| {
        Ok(crate::models::UserPasskey {
            id: row.get(0)?,
            user_id: row.get(1)?,
            name: row.get(2)?,
            passkey_json: row.get(3)?,
            created_at: row.get(4)?,
        })
    });
    match passkey_iter {
        Ok(iter) => iter.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

pub fn delete_passkey_by_id(id: &str, user_id: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "DELETE FROM user_passkeys WHERE id = ?1 AND user_id = ?2",
        [id, user_id],
    )
    .map(|_| ())
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

fn hash_api_token(raw_token: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(raw_token.trim().as_bytes());
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{:02x}", b);
    }
    hex
}

pub fn create_user_api_token(
    user_id: &str,
    name: &str,
) -> Result<(crate::models::UserApiToken, String), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let id = uuid::Uuid::new_v4().to_string();
    let raw_token = format!(
        "rm_{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let token_hash = hash_api_token(&raw_token);
    let token_prefix: String = raw_token.chars().take(11).collect();

    conn.execute(
        "INSERT INTO user_api_tokens (id, user_id, name, token_hash, token_prefix, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, datetime('now', 'localtime'))",
        rusqlite::params![&id, user_id, name.trim(), &token_hash, &token_prefix],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    let created_at: String = conn
        .query_row(
            "SELECT created_at FROM user_api_tokens WHERE id = ?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap_or_default();

    Ok((
        crate::models::UserApiToken {
            id,
            user_id: user_id.to_string(),
            name: name.trim().to_string(),
            token_prefix,
            created_at,
            last_used_at: None,
        },
        raw_token,
    ))
}

pub fn list_user_api_tokens(user_id: &str) -> Vec<crate::models::UserApiToken> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut stmt = match conn.prepare(
        "SELECT id, user_id, name, token_prefix, created_at, last_used_at \
         FROM user_api_tokens WHERE user_id = ?1 ORDER BY created_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = stmt.query_map([user_id], |row| {
        Ok(crate::models::UserApiToken {
            id: row.get(0)?,
            user_id: row.get(1)?,
            name: row.get(2)?,
            token_prefix: row.get(3)?,
            created_at: row.get(4)?,
            last_used_at: row.get(5)?,
        })
    });
    match rows {
        Ok(iter) => iter.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

pub fn delete_user_api_token(id: &str, user_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let deleted = conn
        .execute(
            "DELETE FROM user_api_tokens WHERE id = ?1 AND user_id = ?2",
            [id, user_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    if deleted > 0 {
        invalidate_api_token_cache_for_db();
    }
    Ok(deleted)
}

pub fn find_user_by_api_token(raw_token: &str) -> Option<crate::models::User> {
    let trimmed = raw_token.trim();
    if trimmed.is_empty() {
        return None;
    }
    let token_hash = hash_api_token(trimmed);
    let cache_key = (get_db_path(), token_hash.clone());
    if let Ok(cache) = api_token_cache().read()
        && let Some((uid, cached_at)) = cache.get(&cache_key)
        && cached_at.elapsed() < API_TOKEN_CACHE_TTL
    {
        return find_user_by_id(uid);
    }
    let conn = open_db().ok()?;
    let (token_id, user_id): (String, String) = conn
        .query_row(
            "SELECT id, user_id FROM user_api_tokens WHERE token_hash = ?1",
            [&token_hash],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    let _ = conn.execute(
        "UPDATE user_api_tokens SET last_used_at = datetime('now', 'localtime') WHERE id = ?1",
        [&token_id],
    );
    if let Ok(mut cache) = api_token_cache().write() {
        cache.insert(cache_key, (user_id.clone(), Instant::now()));
    }
    find_user_by_id(&user_id)
}

#[derive(Clone, Debug)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_name: String,
    pub redirect_uris: Vec<String>,
    pub client_secret_hash: Option<String>,
    pub token_endpoint_auth_method: String,
    #[allow(dead_code)]
    pub created_at: i64,
}

#[derive(Clone, Debug)]
pub struct OAuthAuthCode {
    pub client_id: String,
    pub user_id: String,
    pub redirect_uri: String,
    pub code_challenge: String,
    pub scope: String,
    pub expires_at: i64,
}

#[derive(Clone, Debug)]
pub struct OAuthTokenPair {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
    pub scope: String,
}

fn unix_now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn create_oauth_client(
    client_name: &str,
    redirect_uris: &[String],
    token_endpoint_auth_method: &str,
) -> Result<(OAuthClient, Option<String>), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let created_at = unix_now_secs();
    // Prune unused OAuth clients older than 90 days before enforcing cap
    let cutoff = created_at - (90 * 24 * 3600);
    let _ = conn.execute(
        "DELETE FROM oauth_clients WHERE created_at < ?1 AND client_id NOT IN (SELECT DISTINCT client_id FROM oauth_tokens)",
        [cutoff],
    );
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM oauth_clients", [], |r| r.get(0))
        .unwrap_or(0);
    if count >= 100 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Other,
            "Maximum number of registered OAuth clients (100) reached",
        ));
    }
    let client_id = format!("rm_client_{}", uuid::Uuid::new_v4().as_simple());
    let needs_secret = token_endpoint_auth_method != "none";
    let raw_secret = if needs_secret {
        Some(format!(
            "rm_cs_{}{}",
            uuid::Uuid::new_v4().as_simple(),
            uuid::Uuid::new_v4().as_simple()
        ))
    } else {
        None
    };
    let secret_hash = raw_secret.as_deref().map(hash_api_token);
    let redirect_uris_json = serde_json::to_string(redirect_uris)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    let name = if client_name.trim().is_empty() {
        "MCP Client".to_string()
    } else {
        client_name.trim().to_string()
    };

    conn.execute(
        "INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, client_secret_hash, token_endpoint_auth_method, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![
            &client_id,
            &name,
            &redirect_uris_json,
            &secret_hash,
            token_endpoint_auth_method,
            created_at
        ],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    Ok((
        OAuthClient {
            client_id,
            client_name: name,
            redirect_uris: redirect_uris.to_vec(),
            client_secret_hash: secret_hash,
            token_endpoint_auth_method: token_endpoint_auth_method.to_string(),
            created_at,
        },
        raw_secret,
    ))
}

pub fn get_oauth_client(client_id: &str) -> Option<OAuthClient> {
    let conn = open_db().ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    conn.query_row(
        "SELECT client_id, client_name, redirect_uris_json, client_secret_hash, token_endpoint_auth_method, created_at \
         FROM oauth_clients WHERE client_id = ?1",
        [client_id],
        |row| {
            let uris_json: String = row.get(2)?;
            let redirect_uris: Vec<String> = serde_json::from_str(&uris_json).unwrap_or_default();
            Ok(OAuthClient {
                client_id: row.get(0)?,
                client_name: row.get(1)?,
                redirect_uris,
                client_secret_hash: row.get(3)?,
                token_endpoint_auth_method: row.get(4)?,
                created_at: row.get(5)?,
            })
        },
    )
    .ok()
}

pub fn verify_oauth_client_secret(client: &OAuthClient, provided_secret: Option<&str>) -> bool {
    match &client.client_secret_hash {
        None => true,
        Some(expected_hash) => match provided_secret {
            Some(s) if !s.is_empty() => {
                ct_eq(hash_api_token(s).as_bytes(), expected_hash.as_bytes())
            }
            _ => false,
        },
    }
}

pub fn create_oauth_auth_code(
    client_id: &str,
    user_id: &str,
    redirect_uri: &str,
    code_challenge: &str,
    scope: &str,
    ttl_secs: i64,
) -> Result<String, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let now = unix_now_secs();
    let _ = conn.execute("DELETE FROM oauth_auth_codes WHERE expires_at < ?1", [now]);
    let raw_code = format!(
        "rm_code_{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let code_hash = hash_api_token(&raw_code);
    let expires_at = now + ttl_secs;
    conn.execute(
        "INSERT INTO oauth_auth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, expires_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![
            &code_hash,
            client_id,
            user_id,
            redirect_uri,
            code_challenge,
            scope,
            expires_at
        ],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(raw_code)
}

pub fn consume_oauth_auth_code(raw_code: &str) -> Option<OAuthAuthCode> {
    let trimmed = raw_code.trim();
    if trimmed.is_empty() {
        return None;
    }
    let code_hash = hash_api_token(trimmed);
    let mut conn = open_db().ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let tx = conn.transaction().ok()?;
    let record: OAuthAuthCode = tx
        .query_row(
            "SELECT client_id, user_id, redirect_uri, code_challenge, scope, expires_at \
             FROM oauth_auth_codes WHERE code_hash = ?1",
            [&code_hash],
            |row| {
                Ok(OAuthAuthCode {
                    client_id: row.get(0)?,
                    user_id: row.get(1)?,
                    redirect_uri: row.get(2)?,
                    code_challenge: row.get(3)?,
                    scope: row.get(4)?,
                    expires_at: row.get(5)?,
                })
            },
        )
        .ok()?;
    // Single-use: always delete on consumption
    let _ = tx.execute(
        "DELETE FROM oauth_auth_codes WHERE code_hash = ?1",
        [&code_hash],
    );
    let _ = tx.commit();
    if record.expires_at < unix_now_secs() {
        return None;
    }
    Some(record)
}

pub fn issue_oauth_token_pair(
    client_id: &str,
    user_id: &str,
    scope: &str,
    access_ttl_secs: i64,
    refresh_ttl_secs: i64,
) -> Result<OAuthTokenPair, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let now = unix_now_secs();
    let _ = conn.execute(
        "DELETE FROM oauth_tokens WHERE refresh_expires_at < ?1",
        [now],
    );
    let id = uuid::Uuid::new_v4().to_string();
    let access_token = format!(
        "rm_oa_{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let refresh_token = format!(
        "rm_or_{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let access_hash = hash_api_token(&access_token);
    let refresh_hash = hash_api_token(&refresh_token);

    conn.execute(
        "INSERT INTO oauth_tokens (id, access_token_hash, refresh_token_hash, client_id, user_id, scope, access_expires_at, refresh_expires_at, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            &id,
            &access_hash,
            &refresh_hash,
            client_id,
            user_id,
            scope,
            now + access_ttl_secs,
            now + refresh_ttl_secs,
            now
        ],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    Ok(OAuthTokenPair {
        access_token,
        refresh_token,
        expires_in: access_ttl_secs,
        scope: scope.to_string(),
    })
}

pub fn find_user_by_oauth_access_token_with_scopes(
    raw_token: &str,
) -> Option<(crate::models::User, Vec<String>)> {
    let trimmed = raw_token.trim();
    if trimmed.is_empty() {
        return None;
    }
    let token_hash = hash_api_token(trimmed);
    let now = unix_now_secs();
    let conn = open_db().ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let (user_id, scope_str): (String, String) = conn
        .query_row(
            "SELECT user_id, scope FROM oauth_tokens WHERE access_token_hash = ?1 AND access_expires_at >= ?2",
            rusqlite::params![&token_hash, now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    let user = find_user_by_id(&user_id)?;
    let scopes: Vec<String> = scope_str
        .split_whitespace()
        .map(|s| s.to_string())
        .collect();
    Some((user, scopes))
}

#[allow(dead_code)]
pub fn find_user_by_oauth_access_token(raw_token: &str) -> Option<crate::models::User> {
    find_user_by_oauth_access_token_with_scopes(raw_token).map(|(u, _)| u)
}

pub fn rotate_oauth_refresh_token(
    raw_refresh_token: &str,
    client_id: &str,
    access_ttl_secs: i64,
    refresh_ttl_secs: i64,
) -> Option<OAuthTokenPair> {
    let trimmed = raw_refresh_token.trim();
    if trimmed.is_empty() {
        return None;
    }
    let refresh_hash = hash_api_token(trimmed);
    let now = unix_now_secs();
    let mut conn = open_db().ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let tx = conn.transaction().ok()?;
    let (id, row_client_id, user_id, scope, refresh_expires_at): (
        String,
        String,
        String,
        String,
        i64,
    ) = tx
        .query_row(
            "SELECT id, client_id, user_id, scope, refresh_expires_at \
             FROM oauth_tokens WHERE refresh_token_hash = ?1",
            [&refresh_hash],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .ok()?;
    if row_client_id != client_id || refresh_expires_at < now {
        return None;
    }
    let _ = tx.execute("DELETE FROM oauth_tokens WHERE id = ?1", [&id]);
    let new_id = uuid::Uuid::new_v4().to_string();
    let access_token = format!(
        "rm_oa_{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let refresh_token = format!(
        "rm_or_{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let access_hash = hash_api_token(&access_token);
    let new_refresh_hash = hash_api_token(&refresh_token);
    tx.execute(
        "INSERT INTO oauth_tokens (id, access_token_hash, refresh_token_hash, client_id, user_id, scope, access_expires_at, refresh_expires_at, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            &new_id,
            &access_hash,
            &new_refresh_hash,
            client_id,
            &user_id,
            &scope,
            now + access_ttl_secs,
            now + refresh_ttl_secs,
            now
        ],
    )
    .ok()?;
    tx.commit().ok()?;
    Some(OAuthTokenPair {
        access_token,
        refresh_token,
        expires_in: access_ttl_secs,
        scope,
    })
}

pub fn revoke_oauth_token(raw_token: &str) {
    let trimmed = raw_token.trim();
    if trimmed.is_empty() {
        return;
    }
    let token_hash = hash_api_token(trimmed);
    if let Ok(conn) = open_db() {
        let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
        let _ = conn.execute(
            "DELETE FROM oauth_tokens WHERE access_token_hash = ?1 OR refresh_token_hash = ?1",
            [&token_hash],
        );
    }
}

// ===========================================================================
// #1 Connected OAuth Apps Manager helpers
// ===========================================================================

#[derive(Clone, Debug, serde::Serialize)]
pub struct OAuthClientSummary {
    pub client_id: String,
    pub client_name: String,
    pub redirect_uris: Vec<String>,
    pub token_endpoint_auth_method: String,
    pub created_at: i64,
    pub active_token_count: usize,
    pub last_token_issued_at: Option<i64>,
}

pub fn list_oauth_clients_with_counts() -> Vec<OAuthClientSummary> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let now = unix_now_secs();
    let mut stmt = match conn.prepare(
        "SELECT c.client_id, c.client_name, c.redirect_uris_json, c.token_endpoint_auth_method, c.created_at, \
                COUNT(CASE WHEN t.refresh_expires_at >= ?1 THEN 1 END), MAX(t.created_at) \
         FROM oauth_clients c \
         LEFT JOIN oauth_tokens t ON t.client_id = c.client_id \
         GROUP BY c.client_id \
         ORDER BY c.created_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([now], |row| {
        let uris_json: String = row.get(2)?;
        let redirect_uris: Vec<String> = serde_json::from_str(&uris_json).unwrap_or_default();
        Ok(OAuthClientSummary {
            client_id: row.get(0)?,
            client_name: row.get(1)?,
            redirect_uris,
            token_endpoint_auth_method: row.get(3)?,
            created_at: row.get(4)?,
            active_token_count: row.get::<_, i64>(5)? as usize,
            last_token_issued_at: row.get(6)?,
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn revoke_oauth_client(client_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let _ = conn.execute(
        "DELETE FROM oauth_auth_codes WHERE client_id = ?1",
        [client_id],
    );
    let _ = conn.execute("DELETE FROM oauth_tokens WHERE client_id = ?1", [client_id]);
    conn.execute(
        "DELETE FROM oauth_clients WHERE client_id = ?1",
        [client_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct UserOAuthGrant {
    pub id: String,
    pub client_id: String,
    pub client_name: String,
    pub scope: String,
    pub created_at: i64,
    pub expires_at: i64,
}

pub fn list_oauth_grants_for_user(user_id: &str) -> Vec<UserOAuthGrant> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let now = unix_now_secs();
    let mut stmt = match conn.prepare(
        "SELECT t.id, t.client_id, c.client_name, t.scope, t.created_at, t.refresh_expires_at \
         FROM oauth_tokens t \
         JOIN oauth_clients c ON c.client_id = t.client_id \
         WHERE t.user_id = ?1 AND t.refresh_expires_at >= ?2 \
         ORDER BY t.created_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map(rusqlite::params![user_id, now], |row| {
        Ok(UserOAuthGrant {
            id: row.get(0)?,
            client_id: row.get(1)?,
            client_name: row.get(2)?,
            scope: row.get(3)?,
            created_at: row.get(4)?,
            expires_at: row.get(5)?,
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn revoke_oauth_grant(
    grant_id: &str,
    user_id: &str,
    is_admin: bool,
) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    if is_admin {
        conn.execute("DELETE FROM oauth_tokens WHERE id = ?1", [grant_id])
    } else {
        conn.execute(
            "DELETE FROM oauth_tokens WHERE id = ?1 AND user_id = ?2",
            [grant_id, user_id],
        )
    }
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

// ===========================================================================
// #3 Recipe Sharing Links (Read-Only Private Share Tokens)
// ===========================================================================

#[derive(Clone, Debug, serde::Serialize)]
pub struct RecipeShareInfo {
    pub id: String,
    pub recipe_id: String,
    pub created_by: String,
    pub expires_at: Option<i64>,
    pub created_at: i64,
}

pub fn create_recipe_share(
    recipe_id: &str,
    created_by: &str,
    ttl_days: Option<i64>,
) -> Result<(RecipeShareInfo, String), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let id = uuid::Uuid::new_v4().to_string();
    let raw_token = format!(
        "rms_{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let token_hash = hash_api_token(&raw_token);
    let now = unix_now_secs();
    let expires_at = ttl_days.filter(|d| *d > 0).map(|d| now + d * 86_400);
    conn.execute(
        "INSERT INTO recipe_shares (id, token_hash, recipe_id, created_by, expires_at, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![&id, &token_hash, recipe_id, created_by, expires_at, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok((
        RecipeShareInfo {
            id,
            recipe_id: recipe_id.to_string(),
            created_by: created_by.to_string(),
            expires_at,
            created_at: now,
        },
        raw_token,
    ))
}

pub fn list_recipe_shares(recipe_id: &str) -> Vec<RecipeShareInfo> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let mut stmt = match conn.prepare(
        "SELECT id, recipe_id, created_by, expires_at, created_at \
         FROM recipe_shares WHERE recipe_id = ?1 ORDER BY created_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([recipe_id], |row| {
        Ok(RecipeShareInfo {
            id: row.get(0)?,
            recipe_id: row.get(1)?,
            created_by: row.get(2)?,
            expires_at: row.get(3)?,
            created_at: row.get(4)?,
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn delete_recipe_share(share_id: &str, recipe_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    conn.execute(
        "DELETE FROM recipe_shares WHERE id = ?1 AND recipe_id = ?2",
        [share_id, recipe_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn resolve_recipe_share_token(raw_token: &str) -> Option<String> {
    let trimmed = raw_token.trim();
    if trimmed.is_empty() {
        return None;
    }
    let token_hash = hash_api_token(trimmed);
    let now = unix_now_secs();
    let conn = open_db().ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let (recipe_id, expires_at): (String, Option<i64>) = conn
        .query_row(
            "SELECT recipe_id, expires_at FROM recipe_shares WHERE token_hash = ?1",
            [&token_hash],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    if let Some(exp) = expires_at
        && exp < now
    {
        return None;
    }
    Some(recipe_id)
}

// ===========================================================================
// Direct Recipe Sharing Between Registered Users
// ===========================================================================

#[derive(Clone, Debug, serde::Serialize)]
pub struct RecipeUserShareInfo {
    pub recipe_id: String,
    pub user_id: String,
    pub email: String,
    pub shared_by_user_id: String,
    pub created_at: i64,
}

pub fn share_recipe_with_user(
    recipe_id: &str,
    target_user_id: &str,
    shared_by_user_id: &str,
) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let now = unix_now_secs();
    conn.execute(
        "INSERT OR REPLACE INTO recipe_user_shares (recipe_id, shared_with_user_id, shared_by_user_id, created_at) \
         VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![recipe_id, target_user_id, shared_by_user_id, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    bump_recipes_version();
    Ok(())
}

pub fn unshare_recipe_with_user(
    recipe_id: &str,
    target_user_id: &str,
) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let deleted = conn
        .execute(
            "DELETE FROM recipe_user_shares WHERE recipe_id = ?1 AND shared_with_user_id = ?2",
            rusqlite::params![recipe_id, target_user_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    if deleted > 0 {
        bump_recipes_version();
    }
    Ok(deleted)
}

pub fn list_recipe_user_shares(recipe_id: &str) -> Vec<RecipeUserShareInfo> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut stmt = match conn.prepare(
        "SELECT s.recipe_id, s.shared_with_user_id, COALESCE(u.email, s.shared_with_user_id), s.shared_by_user_id, s.created_at \
         FROM recipe_user_shares s \
         LEFT JOIN users u ON u.id = s.shared_with_user_id \
         WHERE s.recipe_id = ?1 \
         ORDER BY s.created_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([recipe_id], |row| {
        Ok(RecipeUserShareInfo {
            recipe_id: row.get(0)?,
            user_id: row.get(1)?,
            email: row.get(2)?,
            shared_by_user_id: row.get(3)?,
            created_at: row.get(4)?,
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn is_recipe_shared_with_user(recipe_id: &str, user_id: &str) -> bool {
    let Ok(conn) = open_db() else {
        return false;
    };
    conn.query_row(
        "SELECT 1 FROM recipe_user_shares WHERE recipe_id = ?1 AND shared_with_user_id = ?2 LIMIT 1",
        rusqlite::params![recipe_id, user_id],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

pub fn list_recipe_ids_shared_with_user(user_id: &str) -> std::collections::HashSet<String> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return std::collections::HashSet::new(),
    };
    let mut stmt = match conn
        .prepare("SELECT recipe_id FROM recipe_user_shares WHERE shared_with_user_id = ?1")
    {
        Ok(s) => s,
        Err(_) => return std::collections::HashSet::new(),
    };
    stmt.query_map([user_id], |row| row.get::<_, String>(0))
        .map(|iter| iter.flatten().collect())
        .unwrap_or_default()
}

// ===========================================================================
// #4 Cooking History & Personal Ratings ("Made It" Log)
// ===========================================================================

#[derive(Clone, Debug, serde::Serialize)]
pub struct CookLogEntry {
    pub id: String,
    pub recipe_id: String,
    pub user_id: String,
    pub rating: Option<i32>,
    pub note: String,
    pub made_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub combustion_csv: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_duration_sec: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rest_duration_sec: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pull_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peak_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub carryover_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut_weight: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fuel_setup: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_photo: Option<String>,
}

#[derive(Clone, Debug, Default, serde::Deserialize)]
pub struct CookLogMeta {
    pub combustion_csv: Option<String>,
    pub cook_duration_sec: Option<i64>,
    pub rest_duration_sec: Option<i64>,
    pub pull_temp_c: Option<f64>,
    pub peak_temp_c: Option<f64>,
    pub carryover_c: Option<f64>,
    pub cook_source: Option<String>,
    pub cook_temp_c: Option<f64>,
    pub outcome: Option<String>,
    pub cut_weight: Option<String>,
    pub fuel_setup: Option<String>,
    pub cook_photo: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct CookLogUpdate {
    pub rating: Option<i32>,
    pub note: String,
    pub made_at: Option<i64>,
    pub cook_duration_sec: Option<Option<i64>>,
    pub pull_temp_c: Option<Option<f64>>,
    pub cook_source: Option<Option<String>>,
    pub cook_temp_c: Option<Option<f64>>,
    pub outcome: Option<Option<String>>,
    pub cut_weight: Option<Option<String>>,
    pub fuel_setup: Option<Option<String>>,
    pub cook_photo: Option<Option<String>>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct CookStatRecipe {
    pub recipe_id: String,
    pub recipe_title: String,
    pub cook_count: usize,
    pub avg_rating: Option<f64>,
    pub last_made_at: i64,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct MonthlyCookCount {
    pub month: String,
    pub count: usize,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct CookTagCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct UserCookStats {
    pub total_cooks: usize,
    pub unique_recipes: usize,
    pub avg_rating: Option<f64>,
    pub top_recipes: Vec<CookStatRecipe>,
    pub highest_rated: Vec<CookStatRecipe>,
    pub monthly_counts: Vec<MonthlyCookCount>,
    pub top_tags: Vec<CookTagCount>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct RecentCookLogEntry {
    pub id: String,
    pub recipe_id: String,
    pub recipe_title: String,
    pub rating: Option<i32>,
    pub note: String,
    pub made_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub combustion_csv: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_duration_sec: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rest_duration_sec: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pull_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peak_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub carryover_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut_weight: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fuel_setup: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cook_photo: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RecipeCookSummary {
    pub recipe_id: String,
    pub cook_count: usize,
    pub last_made_at: i64,
    pub avg_rating: Option<f64>,
}

pub fn add_cook_log(
    recipe_id: &str,
    user_id: &str,
    rating: Option<i32>,
    note: &str,
) -> Result<CookLogEntry, std::io::Error> {
    add_cook_log_with_meta(recipe_id, user_id, rating, note, &CookLogMeta::default())
}

pub fn add_cook_log_with_meta(
    recipe_id: &str,
    user_id: &str,
    rating: Option<i32>,
    note: &str,
    meta: &CookLogMeta,
) -> Result<CookLogEntry, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let id = uuid::Uuid::new_v4().to_string();
    let now = unix_now_secs();
    let clamped_rating = rating.map(|r| r.clamp(1, 5));
    let clean_note = note.trim().to_string();
    let csv = meta
        .combustion_csv
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_opt = |opt: &Option<String>, max_len: usize| -> Option<String> {
        opt.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(max_len).collect::<String>())
    };
    let cook_source = clean_opt(&meta.cook_source, 64);
    let cook_temp_c = meta
        .cook_temp_c
        .filter(|v| v.is_finite())
        .map(|v| (v * 10.0).round() / 10.0);
    let cook_duration_sec = meta.cook_duration_sec.filter(|&d| d > 0);
    let outcome = clean_opt(&meta.outcome, 40);
    let cut_weight = clean_opt(&meta.cut_weight, 48);
    let fuel_setup = clean_opt(&meta.fuel_setup, 80);
    let cook_photo = meta
        .cook_photo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    conn.execute(
        "INSERT INTO recipe_cook_log \
            (id, recipe_id, user_id, rating, note, made_at, combustion_csv, cook_duration_sec, rest_duration_sec, pull_temp_c, peak_temp_c, carryover_c, cook_source, cook_temp_c, outcome, cut_weight, fuel_setup, cook_photo) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
        rusqlite::params![
            &id,
            recipe_id,
            user_id,
            clamped_rating,
            &clean_note,
            now,
            &csv,
            cook_duration_sec,
            meta.rest_duration_sec,
            meta.pull_temp_c,
            meta.peak_temp_c,
            meta.carryover_c,
            &cook_source,
            cook_temp_c,
            &outcome,
            &cut_weight,
            &fuel_setup,
            &cook_photo,
        ],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    bump_recipes_version();
    Ok(CookLogEntry {
        id,
        recipe_id: recipe_id.to_string(),
        user_id: user_id.to_string(),
        rating: clamped_rating,
        note: clean_note,
        made_at: now,
        combustion_csv: csv,
        cook_duration_sec,
        rest_duration_sec: meta.rest_duration_sec,
        pull_temp_c: meta.pull_temp_c,
        peak_temp_c: meta.peak_temp_c,
        carryover_c: meta.carryover_c,
        cook_source,
        cook_temp_c,
        outcome,
        cut_weight,
        fuel_setup,
        cook_photo,
    })
}

pub fn list_cook_logs(recipe_id: &str, user_id: &str) -> Vec<CookLogEntry> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let mut stmt = match conn.prepare(
        "SELECT id, recipe_id, user_id, rating, note, made_at, \
                combustion_csv, cook_duration_sec, rest_duration_sec, pull_temp_c, peak_temp_c, carryover_c, \
                cook_source, cook_temp_c, outcome, cut_weight, fuel_setup, cook_photo \
         FROM recipe_cook_log WHERE recipe_id = ?1 AND user_id = ?2 ORDER BY made_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([recipe_id, user_id], |row| {
        Ok(CookLogEntry {
            id: row.get(0)?,
            recipe_id: row.get(1)?,
            user_id: row.get(2)?,
            rating: row.get(3)?,
            note: row.get(4)?,
            made_at: row.get(5)?,
            combustion_csv: row.get(6).ok().flatten(),
            cook_duration_sec: row.get(7).ok().flatten(),
            rest_duration_sec: row.get(8).ok().flatten(),
            pull_temp_c: row.get(9).ok().flatten(),
            peak_temp_c: row.get(10).ok().flatten(),
            carryover_c: row.get(11).ok().flatten(),
            cook_source: row.get(12).ok().flatten(),
            cook_temp_c: row.get(13).ok().flatten(),
            outcome: row.get(14).ok().flatten(),
            cut_weight: row.get(15).ok().flatten(),
            fuel_setup: row.get(16).ok().flatten(),
            cook_photo: row.get(17).ok().flatten(),
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn get_user_cook_stats(user_id: &str) -> UserCookStats {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => {
            return UserCookStats {
                total_cooks: 0,
                unique_recipes: 0,
                avg_rating: None,
                top_recipes: Vec::new(),
                highest_rated: Vec::new(),
                monthly_counts: Vec::new(),
                top_tags: Vec::new(),
            };
        }
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));

    let (total_cooks, unique_recipes, avg_rating): (usize, usize, Option<f64>) = conn
        .query_row(
            "SELECT COUNT(*), COUNT(DISTINCT recipe_id), AVG(rating) FROM recipe_cook_log WHERE user_id = ?1",
            [user_id],
            |row| Ok((row.get::<_, i64>(0)? as usize, row.get::<_, i64>(1)? as usize, row.get(2)?)),
        )
        .unwrap_or((0, 0, None));

    let mut top_recipes = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT c.recipe_id, COALESCE(r.title, c.recipe_id), COUNT(*) AS cnt, AVG(c.rating), MAX(c.made_at) \
         FROM recipe_cook_log c LEFT JOIN recipes r ON r.id = c.recipe_id \
         WHERE c.user_id = ?1 GROUP BY c.recipe_id ORDER BY cnt DESC, MAX(c.made_at) DESC LIMIT 5",
    ) {
        if let Ok(iter) = stmt.query_map([user_id], |row| {
            Ok(CookStatRecipe {
                recipe_id: row.get(0)?,
                recipe_title: row.get(1)?,
                cook_count: row.get::<_, i64>(2)? as usize,
                avg_rating: row.get(3)?,
                last_made_at: row.get(4)?,
            })
        }) {
            top_recipes = iter.flatten().collect();
        }
    }

    let mut highest_rated = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT c.recipe_id, COALESCE(r.title, c.recipe_id), COUNT(*) AS cnt, AVG(c.rating) AS avg_r, MAX(c.made_at) \
         FROM recipe_cook_log c LEFT JOIN recipes r ON r.id = c.recipe_id \
         WHERE c.user_id = ?1 AND c.rating IS NOT NULL \
         GROUP BY c.recipe_id ORDER BY avg_r DESC, cnt DESC LIMIT 5",
    ) {
        if let Ok(iter) = stmt.query_map([user_id], |row| {
            Ok(CookStatRecipe {
                recipe_id: row.get(0)?,
                recipe_title: row.get(1)?,
                cook_count: row.get::<_, i64>(2)? as usize,
                avg_rating: row.get(3)?,
                last_made_at: row.get(4)?,
            })
        }) {
            highest_rated = iter.flatten().collect();
        }
    }

    let mut monthly_counts = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT strftime('%Y-%m', made_at, 'unixepoch') AS m, COUNT(*) \
         FROM recipe_cook_log WHERE user_id = ?1 \
         GROUP BY m ORDER BY m DESC LIMIT 6",
    ) {
        if let Ok(iter) = stmt.query_map([user_id], |row| {
            Ok(MonthlyCookCount {
                month: row.get(0)?,
                count: row.get::<_, i64>(1)? as usize,
            })
        }) {
            monthly_counts = iter.flatten().collect();
            monthly_counts.reverse();
        }
    }

    let mut tag_map: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT r.tags FROM recipe_cook_log c JOIN recipes r ON r.id = c.recipe_id WHERE c.user_id = ?1",
    ) {
        if let Ok(iter) = stmt.query_map([user_id], |row| row.get::<_, String>(0)) {
            for tags_str in iter.flatten() {
                for raw in tags_str.split(',') {
                    let t = raw.trim().to_lowercase();
                    if !t.is_empty() {
                        *tag_map.entry(t).or_insert(0) += 1;
                    }
                }
            }
        }
    }
    let mut top_tags: Vec<CookTagCount> = tag_map
        .into_iter()
        .map(|(tag, count)| CookTagCount { tag, count })
        .collect();
    top_tags.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
    top_tags.truncate(6);

    UserCookStats {
        total_cooks,
        unique_recipes,
        avg_rating,
        top_recipes,
        highest_rated,
        monthly_counts,
        top_tags,
    }
}

pub fn list_recent_cook_logs(user_id: &str, limit: usize) -> Vec<RecentCookLogEntry> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let mut stmt = match conn.prepare(
        "SELECT c.id, c.recipe_id, COALESCE(r.title, CASE WHEN c.recipe_id = 'unassigned' THEN 'Unassigned' ELSE c.recipe_id END), c.rating, c.note, c.made_at, \
                c.combustion_csv, c.cook_duration_sec, c.rest_duration_sec, \
                c.pull_temp_c, c.peak_temp_c, c.carryover_c, \
                c.cook_source, c.cook_temp_c, c.outcome, c.cut_weight, c.fuel_setup, c.cook_photo \
         FROM recipe_cook_log c \
         LEFT JOIN recipes r ON r.id = c.recipe_id \
         WHERE c.user_id = ?1 \
         ORDER BY c.made_at DESC \
         LIMIT ?2",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map(rusqlite::params![user_id, limit as i64], |row| {
        Ok(RecentCookLogEntry {
            id: row.get(0)?,
            recipe_id: row.get(1)?,
            recipe_title: row.get(2)?,
            rating: row.get(3)?,
            note: row.get(4)?,
            made_at: row.get(5)?,
            combustion_csv: row.get(6)?,
            cook_duration_sec: row.get(7)?,
            rest_duration_sec: row.get(8)?,
            pull_temp_c: row.get(9)?,
            peak_temp_c: row.get(10)?,
            carryover_c: row.get(11)?,
            cook_source: row.get(12).ok().flatten(),
            cook_temp_c: row.get(13).ok().flatten(),
            outcome: row.get(14).ok().flatten(),
            cut_weight: row.get(15).ok().flatten(),
            fuel_setup: row.get(16).ok().flatten(),
            cook_photo: row.get(17).ok().flatten(),
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn update_cook_log(
    log_id: &str,
    user_id: &str,
    patch: &CookLogUpdate,
) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    struct ExistingCookLogRow {
        made_at: i64,
        cook_duration_sec: Option<i64>,
        pull_temp_c: Option<f64>,
        peak_temp_c: Option<f64>,
        carryover_c: Option<f64>,
        cook_source: Option<String>,
        cook_temp_c: Option<f64>,
        outcome: Option<String>,
        cut_weight: Option<String>,
        fuel_setup: Option<String>,
        cook_photo: Option<String>,
    }
    let existing: Option<ExistingCookLogRow> = match conn.query_row(
        "SELECT made_at, cook_duration_sec, pull_temp_c, peak_temp_c, carryover_c, \
                cook_source, cook_temp_c, outcome, cut_weight, fuel_setup, cook_photo \
         FROM recipe_cook_log WHERE id = ?1 AND user_id = ?2",
        rusqlite::params![log_id, user_id],
        |row| {
            Ok(ExistingCookLogRow {
                made_at: row.get(0)?,
                cook_duration_sec: row.get(1)?,
                pull_temp_c: row.get(2)?,
                peak_temp_c: row.get(3)?,
                carryover_c: row.get(4)?,
                cook_source: row.get(5)?,
                cook_temp_c: row.get(6)?,
                outcome: row.get(7)?,
                cut_weight: row.get(8)?,
                fuel_setup: row.get(9)?,
                cook_photo: row.get(10)?,
            })
        },
    ) {
        Ok(v) => Some(v),
        Err(rusqlite::Error::QueryReturnedNoRows) => None,
        Err(e) => return Err(std::io::Error::new(std::io::ErrorKind::Other, e)),
    };
    let Some(ex) = existing else {
        return Ok(0);
    };
    let clamped_rating = patch.rating.map(|r| r.clamp(1, 5));
    let clean_note = patch.note.trim();
    let next_made_at = patch.made_at.filter(|&t| t > 0).unwrap_or(ex.made_at);
    let next_cook_duration_sec = match patch.cook_duration_sec {
        None => ex.cook_duration_sec,
        Some(None) => None,
        Some(Some(d)) if d <= 0 => None,
        Some(Some(d)) => Some(d),
    };
    let (next_pull, next_carryover) = match patch.pull_temp_c {
        None => (ex.pull_temp_c, ex.carryover_c),
        Some(None) => (None, None),
        Some(Some(raw)) => {
            let rounded = (raw * 10.0).round() / 10.0;
            let carry = ex
                .peak_temp_c
                .map(|peak| ((peak - rounded).max(0.0) * 10.0).round() / 10.0);
            (Some(rounded), carry)
        }
    };
    let apply_str_patch = |patch_val: &Option<Option<String>>,
                           existing_val: Option<String>,
                           max_len: usize|
     -> Option<String> {
        match patch_val {
            None => existing_val,
            Some(None) => None,
            Some(Some(s)) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.chars().take(max_len).collect::<String>())
                }
            }
        }
    };
    let next_source = apply_str_patch(&patch.cook_source, ex.cook_source, 64);
    let next_cook_temp = match patch.cook_temp_c {
        None => ex.cook_temp_c,
        Some(None) => None,
        Some(Some(raw)) => Some((raw * 10.0).round() / 10.0),
    };
    let next_outcome = apply_str_patch(&patch.outcome, ex.outcome, 40);
    let next_cut_weight = apply_str_patch(&patch.cut_weight, ex.cut_weight, 48);
    let next_fuel_setup = apply_str_patch(&patch.fuel_setup, ex.fuel_setup, 80);
    let next_cook_photo = match &patch.cook_photo {
        None => ex.cook_photo,
        Some(None) => None,
        Some(Some(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
    };
    let updated = conn
        .execute(
            "UPDATE recipe_cook_log \
             SET rating = ?1, note = ?2, made_at = ?3, cook_duration_sec = ?4, \
                 pull_temp_c = ?5, carryover_c = ?6, cook_source = ?7, cook_temp_c = ?8, \
                 outcome = ?9, cut_weight = ?10, fuel_setup = ?11, cook_photo = ?12 \
             WHERE id = ?13 AND user_id = ?14",
            rusqlite::params![
                clamped_rating,
                clean_note,
                next_made_at,
                next_cook_duration_sec,
                next_pull,
                next_carryover,
                next_source,
                next_cook_temp,
                next_outcome,
                next_cut_weight,
                next_fuel_setup,
                next_cook_photo,
                log_id,
                user_id
            ],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    if updated > 0 {
        bump_recipes_version();
    }
    Ok(updated)
}

pub struct CookLogMergeSummary {
    pub scanned: usize,
    pub merged: usize,
    pub details: Vec<String>,
}

/// Automatically links Combustion probe cooks (either `unassigned` or already
/// assigned to a recipe) with nearby non-probe cook logs (e.g. "Marked as made
/// from meal plan") for the same user within `window_secs`.
/// - Unassigned probe cooks match any assigned non-probe log for the same user.
/// - Assigned probe cooks match a non-probe log for the same user and same recipe.
pub fn link_unassigned_probe_cooks(
    window_secs: i64,
) -> Result<CookLogMergeSummary, std::io::Error> {
    let mut conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));

    struct ProbeCookRow {
        id: String,
        recipe_id: String,
        user_id: String,
        made_at: i64,
        rating: Option<i32>,
        note: String,
        csv: String,
        cook_dur: Option<i64>,
        rest_dur: Option<i64>,
        pull_c: Option<f64>,
        peak_c: Option<f64>,
        carry_c: Option<f64>,
        cook_source: Option<String>,
        cook_temp_c: Option<f64>,
        outcome: Option<String>,
        cut_weight: Option<String>,
        fuel_setup: Option<String>,
        cook_photo: Option<String>,
    }
    let probe_cooks: Vec<ProbeCookRow> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, recipe_id, user_id, made_at, rating, note, combustion_csv, \
                        cook_duration_sec, rest_duration_sec, pull_temp_c, peak_temp_c, carryover_c, \
                        cook_source, cook_temp_c, outcome, cut_weight, fuel_setup, cook_photo \
                 FROM recipe_cook_log \
                 WHERE combustion_csv IS NOT NULL \
                   AND TRIM(combustion_csv) != '' \
                 ORDER BY CASE WHEN recipe_id = 'unassigned' THEN 1 ELSE 0 END ASC, made_at ASC",
            )
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ProbeCookRow {
                    id: r.get(0)?,
                    recipe_id: r.get(1)?,
                    user_id: r.get(2)?,
                    made_at: r.get(3)?,
                    rating: r.get(4)?,
                    note: r.get(5)?,
                    csv: r.get(6)?,
                    cook_dur: r.get(7)?,
                    rest_dur: r.get(8)?,
                    pull_c: r.get(9)?,
                    peak_c: r.get(10)?,
                    carry_c: r.get(11)?,
                    cook_source: r.get(12)?,
                    cook_temp_c: r.get(13)?,
                    outcome: r.get(14)?,
                    cut_weight: r.get(15)?,
                    fuel_setup: r.get(16)?,
                    cook_photo: r.get(17)?,
                })
            })
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        rows.flatten().collect()
    };

    let scanned = probe_cooks.len();
    let mut merged = 0usize;
    let mut details = Vec::new();
    let mut consumed_targets = std::collections::HashSet::<String>::new();
    let tx = conn
        .transaction()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    for p in probe_cooks {
        let p_id = p.id;
        let p_recipe_id = p.recipe_id;
        let user_id = p.user_id;
        let p_made_at = p.made_at;
        let p_rating = p.rating;
        let p_note = p.note;
        let csv = p.csv;
        let cook_dur = p.cook_dur;
        let rest_dur = p.rest_dur;
        let pull_c = p.pull_c;
        let peak_c = p.peak_c;
        let carry_c = p.carry_c;
        let p_cook_source = p.cook_source;
        let p_cook_temp_c = p.cook_temp_c;
        let p_outcome = p.outcome;
        let p_cut_weight = p.cut_weight;
        let p_fuel_setup = p.fuel_setup;
        let p_cook_photo = p.cook_photo;
        let is_unassigned = p_recipe_id == "unassigned";
        let target: Option<(String, String, Option<i32>, String, i64)> = if is_unassigned {
            tx.query_row(
                "SELECT id, recipe_id, rating, note, made_at \
                 FROM recipe_cook_log \
                 WHERE user_id = ?1 \
                   AND id != ?2 \
                   AND recipe_id != 'unassigned' \
                   AND (combustion_csv IS NULL OR TRIM(combustion_csv) = '') \
                   AND ABS(made_at - ?3) <= ?4 \
                 ORDER BY ABS(made_at - ?3) ASC, \
                          CASE WHEN note LIKE '%meal plan%' THEN 0 ELSE 1 END ASC \
                 LIMIT 1",
                rusqlite::params![user_id, p_id, p_made_at, window_secs],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .ok()
        } else {
            tx.query_row(
                "SELECT id, recipe_id, rating, note, made_at \
                 FROM recipe_cook_log \
                 WHERE user_id = ?1 \
                   AND id != ?2 \
                   AND recipe_id = ?3 \
                   AND (combustion_csv IS NULL OR TRIM(combustion_csv) = '') \
                   AND ABS(made_at - ?4) <= ?5 \
                 ORDER BY ABS(made_at - ?4) ASC, \
                          CASE WHEN note LIKE '%meal plan%' THEN 0 ELSE 1 END ASC \
                 LIMIT 1",
                rusqlite::params![user_id, p_id, p_recipe_id, p_made_at, window_secs],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .ok()
        };

        let Some((t_id, t_recipe_id, t_rating, t_note, t_made_at)) = target else {
            continue;
        };
        if !consumed_targets.insert(t_id.clone()) {
            continue;
        }

        let is_generic_probe_note = |s: &str| {
            s.eq_ignore_ascii_case("Live probe cook")
                || s.eq_ignore_ascii_case("Live probe session")
        };

        let merged_rating = t_rating.or(p_rating);
        let p_clean = p_note.trim();
        let t_clean = t_note.trim();
        let merged_note = if t_clean.is_empty()
            || t_clean.eq_ignore_ascii_case("Marked as made from meal plan")
        {
            if !p_clean.is_empty() && !is_generic_probe_note(p_clean) {
                p_clean.to_string()
            } else {
                t_clean.to_string()
            }
        } else if !p_clean.is_empty() && !is_generic_probe_note(p_clean) && p_clean != t_clean {
            format!("{t_clean} — {p_clean}")
        } else {
            t_clean.to_string()
        };

        tx.execute(
            "UPDATE recipe_cook_log \
             SET combustion_csv = ?1, \
                 cook_duration_sec = COALESCE(cook_duration_sec, ?2), \
                 rest_duration_sec = COALESCE(rest_duration_sec, ?3), \
                 pull_temp_c = COALESCE(pull_temp_c, ?4), \
                 peak_temp_c = COALESCE(peak_temp_c, ?5), \
                 carryover_c = COALESCE(carryover_c, ?6), \
                 cook_source = COALESCE(cook_source, ?7), \
                 cook_temp_c = COALESCE(cook_temp_c, ?8), \
                 outcome = COALESCE(outcome, ?9), \
                 cut_weight = COALESCE(cut_weight, ?10), \
                 fuel_setup = COALESCE(fuel_setup, ?11), \
                 cook_photo = COALESCE(cook_photo, ?12), \
                 rating = ?13, \
                 note = ?14 \
             WHERE id = ?15 AND user_id = ?16",
            rusqlite::params![
                csv,
                cook_dur,
                rest_dur,
                pull_c,
                peak_c,
                carry_c,
                p_cook_source,
                p_cook_temp_c,
                p_outcome,
                p_cut_weight,
                p_fuel_setup,
                p_cook_photo,
                merged_rating,
                merged_note,
                t_id,
                user_id
            ],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

        tx.execute(
            "DELETE FROM recipe_cook_log WHERE id = ?1 AND user_id = ?2",
            rusqlite::params![p_id, user_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

        merged += 1;
        let delta_min = (p_made_at - t_made_at).abs() / 60;
        let kind = if is_unassigned {
            "unassigned"
        } else {
            "same-recipe"
        };
        details.push(format!(
            "Merged {kind} probe cook {p_id} → recipe {t_recipe_id} (Δ{delta_min}m)"
        ));
    }

    tx.commit()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    if merged > 0 {
        bump_recipes_version();
    }
    Ok(CookLogMergeSummary {
        scanned,
        merged,
        details,
    })
}

pub fn delete_cook_log(log_id: &str, user_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    conn.execute(
        "DELETE FROM recipe_cook_log WHERE id = ?1 AND user_id = ?2",
        [log_id, user_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

pub fn get_user_cook_summaries(user_id: &str) -> Vec<RecipeCookSummary> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let mut stmt = match conn.prepare(
        "SELECT recipe_id, COUNT(*), MAX(made_at), AVG(rating) \
         FROM recipe_cook_log WHERE user_id = ?1 GROUP BY recipe_id ORDER BY MAX(made_at) DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([user_id], |row| {
        Ok(RecipeCookSummary {
            recipe_id: row.get(0)?,
            cook_count: row.get::<_, i64>(1)? as usize,
            last_made_at: row.get(2)?,
            avg_rating: row.get(3)?,
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

// ===========================================================================
// #6 Shared Household helpers (Meal Plan & Shopping List collaboration)
// ===========================================================================

#[derive(Clone, Debug, serde::Serialize)]
pub struct HouseholdMemberInfo {
    pub user_id: String,
    pub email: String,
    pub role: String,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct HouseholdInfo {
    pub id: String,
    pub name: String,
    pub invite_code: String,
    pub members: Vec<HouseholdMemberInfo>,
}

/// Returns the shared scope ID for a user's meal plan & shopping list:
/// the household ID (`hh_<uuid>`) if they belong to a household, otherwise `user_id`.
pub fn resolve_household_scope(user_id: &str) -> String {
    let path = get_db_path();
    let cache_key = (path.clone(), user_id.to_string());
    if let Ok(cache) = household_scope_cache().read()
        && let Some(scope) = cache.get(&cache_key)
    {
        return scope.clone();
    }
    let scope = open_db()
        .ok()
        .and_then(|conn| {
            conn.query_row(
                "SELECT household_id FROM household_members WHERE user_id = ?1",
                [user_id],
                |row| row.get::<_, String>(0),
            )
            .ok()
        })
        .unwrap_or_else(|| user_id.to_string());
    if let Ok(mut cache) = household_scope_cache().write() {
        cache.insert(cache_key, scope.clone());
    }
    scope
}

pub fn get_user_household(user_id: &str) -> Option<HouseholdInfo> {
    let conn = open_db().ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let (id, name, invite_code): (String, String, String) = conn
        .query_row(
            "SELECT h.id, h.name, h.invite_code \
             FROM households h \
             JOIN household_members m ON m.household_id = h.id \
             WHERE m.user_id = ?1",
            [user_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .ok()?;
    let mut stmt = conn
        .prepare(
            "SELECT m.user_id, COALESCE(u.email, m.user_id), m.role \
             FROM household_members m \
             LEFT JOIN users u ON u.id = m.user_id \
             WHERE m.household_id = ?1 \
             ORDER BY m.joined_at ASC",
        )
        .ok()?;
    let members: Vec<HouseholdMemberInfo> = stmt
        .query_map([&id], |row| {
            Ok(HouseholdMemberInfo {
                user_id: row.get(0)?,
                email: row.get(1)?,
                role: row.get(2)?,
            })
        })
        .map(|iter| iter.flatten().collect())
        .unwrap_or_default();
    Some(HouseholdInfo {
        id,
        name,
        invite_code,
        members,
    })
}

pub fn create_household(user_id: &str, name: &str) -> Result<HouseholdInfo, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let id = format!("hh_{}", uuid::Uuid::new_v4().as_simple());
    let invite_code = uuid::Uuid::new_v4().as_simple().to_string()[..10].to_uppercase();
    let clean_name = if name.trim().is_empty() {
        "My Household".to_string()
    } else {
        name.trim().to_string()
    };
    let now = unix_now_secs();
    conn.execute(
        "INSERT INTO households (id, name, invite_code, created_at) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![&id, &clean_name, &invite_code, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "INSERT OR REPLACE INTO household_members (user_id, household_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)",
        rusqlite::params![user_id, &id, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    invalidate_household_cache(user_id);
    get_user_household(user_id)
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "failed to load household"))
}

pub fn join_household_by_code(
    user_id: &str,
    invite_code: &str,
) -> Result<HouseholdInfo, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let code = invite_code.trim().to_uppercase();
    let household_id: String = conn
        .query_row(
            "SELECT id FROM households WHERE UPPER(invite_code) = ?1",
            [&code],
            |row| row.get(0),
        )
        .map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "Invalid household invite code",
            )
        })?;
    let now = unix_now_secs();
    conn.execute(
        "INSERT OR REPLACE INTO household_members (user_id, household_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)",
        rusqlite::params![user_id, &household_id, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    invalidate_household_cache(user_id);
    get_user_household(user_id)
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "failed to load household"))
}

pub fn leave_household(user_id: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.execute(
        "DELETE FROM household_members WHERE user_id = ?1",
        [user_id],
    );
    let _ = conn.execute(
        "DELETE FROM households WHERE id NOT IN (SELECT DISTINCT household_id FROM household_members)",
        [],
    );
    invalidate_household_cache(user_id);
    Ok(())
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct PendingHouseholdInvite {
    pub id: String,
    pub household_id: String,
    pub household_name: String,
    pub invited_by_email: String,
    pub created_at: String,
}

pub fn list_pending_household_invites(user_id: &str) -> Vec<PendingHouseholdInvite> {
    let Ok(conn) = open_db() else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT i.id, i.household_id, h.name, COALESCE(u.email, i.invited_by_user_id), i.created_at \
         FROM household_invites i \
         JOIN households h ON h.id = i.household_id \
         LEFT JOIN users u ON u.id = i.invited_by_user_id \
         WHERE i.target_user_id = ?1 \
         ORDER BY i.created_at DESC",
    ) else {
        return Vec::new();
    };
    stmt.query_map([user_id], |row| {
        Ok(PendingHouseholdInvite {
            id: row.get(0)?,
            household_id: row.get(1)?,
            household_name: row.get(2)?,
            invited_by_email: row.get(3)?,
            created_at: row.get(4)?,
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn create_household_invite_by_email(
    actor_user_id: &str,
    email: &str,
) -> Result<(HouseholdInfo, String), std::io::Error> {
    let clean_email = email.trim().to_lowercase();
    if clean_email.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Email is required",
        ));
    }
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let (household_id, actor_role): (String, String) = conn
        .query_row(
            "SELECT household_id, role FROM household_members WHERE user_id = ?1",
            [actor_user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "Create a household first before inviting members",
            )
        })?;
    if actor_role != "owner" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "Only the household owner can invite members",
        ));
    }
    let target_user_id: String = conn
        .query_row(
            "SELECT id FROM users WHERE LOWER(email) = ?1",
            [&clean_email],
            |row| row.get(0),
        )
        .map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("No registered user found with email '{clean_email}'"),
            )
        })?;
    let invite_id = format!("hhi_{}", uuid::Uuid::new_v4().as_simple());
    let created_at = crate::logs::format_unix_secs_rfc3339(unix_now_secs() as u64, 0);
    // Avoid duplicate pending invites from the same household to the same user
    let _ = conn.execute(
        "DELETE FROM household_invites WHERE household_id = ?1 AND target_user_id = ?2",
        rusqlite::params![&household_id, &target_user_id],
    );
    conn.execute(
        "INSERT INTO household_invites (id, household_id, target_user_id, invited_by_user_id, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![&invite_id, &household_id, &target_user_id, actor_user_id, &created_at],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let hh = get_user_household(actor_user_id).ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::Other, "failed to load household")
    })?;
    Ok((hh, invite_id))
}

pub fn accept_household_invite(
    user_id: &str,
    invite_id: &str,
) -> Result<HouseholdInfo, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let household_id: String = conn
        .query_row(
            "SELECT household_id FROM household_invites WHERE id = ?1 AND target_user_id = ?2",
            rusqlite::params![invite_id, user_id],
            |row| row.get(0),
        )
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::NotFound, "Invite not found"))?;
    let now = unix_now_secs();
    conn.execute(
        "INSERT OR REPLACE INTO household_members (user_id, household_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)",
        rusqlite::params![user_id, &household_id, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.execute(
        "DELETE FROM household_invites WHERE id = ?1 AND target_user_id = ?2",
        rusqlite::params![invite_id, user_id],
    );
    invalidate_household_cache(user_id);
    get_user_household(user_id)
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "failed to load household"))
}

pub fn decline_household_invite(user_id: &str, invite_id: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let deleted = conn
        .execute(
            "DELETE FROM household_invites WHERE id = ?1 AND target_user_id = ?2",
            rusqlite::params![invite_id, user_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    if deleted == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "Invite not found",
        ));
    }
    Ok(())
}

#[allow(dead_code)]
pub fn add_household_member_by_email(
    actor_user_id: &str,
    email: &str,
) -> Result<HouseholdInfo, std::io::Error> {
    let (hh, _invite_id) = create_household_invite_by_email(actor_user_id, email)?;
    Ok(hh)
}

pub fn remove_household_member(
    actor_user_id: &str,
    target_user_id: &str,
) -> Result<Option<HouseholdInfo>, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let (household_id, actor_role): (String, String) = conn
        .query_row(
            "SELECT household_id, role FROM household_members WHERE user_id = ?1",
            [actor_user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "You are not in a household")
        })?;
    if target_user_id != actor_user_id && actor_role != "owner" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "Only the household owner can remove other members",
        ));
    }
    let deleted = conn
        .execute(
            "DELETE FROM household_members WHERE household_id = ?1 AND user_id = ?2",
            rusqlite::params![&household_id, target_user_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    if deleted == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "Member not found in your household",
        ));
    }
    let _ = conn.execute(
        "DELETE FROM households WHERE id NOT IN (SELECT DISTINCT household_id FROM household_members)",
        [],
    );
    invalidate_household_cache(target_user_id);
    Ok(get_user_household(actor_user_id))
}

fn pref_true() -> bool {
    true
}
fn pref_unit_default() -> String {
    "original".to_string()
}
fn pref_week_default() -> String {
    "monday".to_string()
}
fn pref_sort_default() -> String {
    "default".to_string()
}
fn pref_tab_default() -> String {
    "all".to_string()
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct UserPreferences {
    #[serde(default = "pref_unit_default")]
    pub default_unit: String,
    #[serde(default = "pref_unit_default")]
    pub default_temp: String,
    #[serde(default = "pref_true")]
    pub default_recipe_public: bool,
    #[serde(default = "pref_true")]
    pub auto_wakelock_cook: bool,
    #[serde(default)]
    pub auto_bakers_mode: bool,
    #[serde(default = "pref_true")]
    pub timer_sound: bool,
    #[serde(default = "pref_true")]
    pub shopping_group_by_aisle: bool,
    #[serde(default)]
    pub excluded_pantry: String,
    #[serde(default)]
    pub allergens: String,
    #[serde(default = "pref_week_default")]
    pub week_starts_on: String,
    #[serde(default = "pref_sort_default")]
    pub default_sort: String,
    #[serde(default = "pref_tab_default")]
    pub default_filter_tab: String,
    #[serde(default = "pref_true")]
    pub show_featured_hero: bool,
    #[serde(default = "pref_true")]
    pub email_notifications: bool,
    #[serde(default)]
    pub hidden_sections: String,
    #[serde(default)]
    pub section_order: String,
    #[serde(default)]
    pub mobile_nav_items: String,
}

impl Default for UserPreferences {
    fn default() -> Self {
        Self {
            default_unit: "original".to_string(),
            default_temp: "original".to_string(),
            default_recipe_public: true,
            auto_wakelock_cook: true,
            auto_bakers_mode: false,
            timer_sound: true,
            shopping_group_by_aisle: true,
            excluded_pantry: String::new(),
            allergens: String::new(),
            week_starts_on: "monday".to_string(),
            default_sort: "default".to_string(),
            default_filter_tab: "all".to_string(),
            show_featured_hero: true,
            email_notifications: true,
            hidden_sections: String::new(),
            section_order: String::new(),
            mobile_nav_items: String::new(),
        }
    }
}

pub fn get_user_preferences(user_id: &str) -> UserPreferences {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return UserPreferences::default(),
    };
    conn.query_row(
        "SELECT default_unit, default_temp, default_recipe_public, auto_wakelock_cook, \
                auto_bakers_mode, timer_sound, shopping_group_by_aisle, excluded_pantry, \
                week_starts_on, default_sort, default_filter_tab, show_featured_hero, \
                email_notifications, allergens, hidden_sections, section_order, mobile_nav_items \
         FROM user_preferences WHERE user_id = ?1",
        [user_id],
        |row| {
            Ok(UserPreferences {
                default_unit: row.get(0)?,
                default_temp: row.get(1)?,
                default_recipe_public: row.get::<_, i64>(2)? != 0,
                auto_wakelock_cook: row.get::<_, i64>(3)? != 0,
                auto_bakers_mode: row.get::<_, i64>(4)? != 0,
                timer_sound: row.get::<_, i64>(5)? != 0,
                shopping_group_by_aisle: row.get::<_, i64>(6)? != 0,
                excluded_pantry: row.get(7)?,
                week_starts_on: row.get(8)?,
                default_sort: row.get(9)?,
                default_filter_tab: row.get(10)?,
                show_featured_hero: row.get::<_, i64>(11)? != 0,
                email_notifications: row.get::<_, i64>(12)? != 0,
                allergens: row.get::<_, String>(13).unwrap_or_default(),
                hidden_sections: row.get::<_, String>(14).unwrap_or_default(),
                section_order: row.get::<_, String>(15).unwrap_or_default(),
                mobile_nav_items: row.get::<_, String>(16).unwrap_or_default(),
            })
        },
    )
    .unwrap_or_default()
}

pub fn save_user_preferences(
    user_id: &str,
    prefs: &UserPreferences,
) -> Result<UserPreferences, std::io::Error> {
    let normalized = UserPreferences {
        default_unit: match prefs.default_unit.trim().to_lowercase().as_str() {
            "metric" => "metric",
            "imperial" => "imperial",
            _ => "original",
        }
        .to_string(),
        default_temp: match prefs.default_temp.trim().to_lowercase().as_str() {
            "c" => "c",
            "f" => "f",
            _ => "original",
        }
        .to_string(),
        default_recipe_public: prefs.default_recipe_public,
        auto_wakelock_cook: prefs.auto_wakelock_cook,
        auto_bakers_mode: prefs.auto_bakers_mode,
        timer_sound: prefs.timer_sound,
        shopping_group_by_aisle: prefs.shopping_group_by_aisle,
        excluded_pantry: prefs.excluded_pantry.trim().to_string(),
        allergens: prefs.allergens.trim().to_string(),
        week_starts_on: match prefs.week_starts_on.trim().to_lowercase().as_str() {
            "sunday" => "sunday",
            _ => "monday",
        }
        .to_string(),
        default_sort: match prefs.default_sort.trim().to_lowercase().as_str() {
            "recent" => "recent",
            "least-recent" => "least-recent",
            "rating" => "rating",
            _ => "default",
        }
        .to_string(),
        default_filter_tab: match prefs.default_filter_tab.trim().to_lowercase().as_str() {
            "favorites" => "favorites",
            "shared" => "shared",
            _ => "all",
        }
        .to_string(),
        show_featured_hero: prefs.show_featured_hero,
        email_notifications: prefs.email_notifications,
        hidden_sections: prefs.hidden_sections.trim().to_string(),
        section_order: prefs.section_order.trim().to_string(),
        mobile_nav_items: prefs.mobile_nav_items.trim().to_string(),
    };
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let now = unix_now_secs();
    conn.execute(
        "INSERT INTO user_preferences ( \
            user_id, default_unit, default_temp, default_recipe_public, auto_wakelock_cook, \
            auto_bakers_mode, timer_sound, shopping_group_by_aisle, excluded_pantry, \
            week_starts_on, default_sort, default_filter_tab, show_featured_hero, \
            email_notifications, allergens, hidden_sections, section_order, mobile_nav_items, updated_at \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19) \
         ON CONFLICT(user_id) DO UPDATE SET \
            default_unit = excluded.default_unit, \
            default_temp = excluded.default_temp, \
            default_recipe_public = excluded.default_recipe_public, \
            auto_wakelock_cook = excluded.auto_wakelock_cook, \
            auto_bakers_mode = excluded.auto_bakers_mode, \
            timer_sound = excluded.timer_sound, \
            shopping_group_by_aisle = excluded.shopping_group_by_aisle, \
            excluded_pantry = excluded.excluded_pantry, \
            week_starts_on = excluded.week_starts_on, \
            default_sort = excluded.default_sort, \
            default_filter_tab = excluded.default_filter_tab, \
            show_featured_hero = excluded.show_featured_hero, \
            email_notifications = excluded.email_notifications, \
            allergens = excluded.allergens, \
            hidden_sections = excluded.hidden_sections, \
            section_order = excluded.section_order, \
            mobile_nav_items = excluded.mobile_nav_items, \
            updated_at = excluded.updated_at",
        rusqlite::params![
            user_id,
            &normalized.default_unit,
            &normalized.default_temp,
            normalized.default_recipe_public as i64,
            normalized.auto_wakelock_cook as i64,
            normalized.auto_bakers_mode as i64,
            normalized.timer_sound as i64,
            normalized.shopping_group_by_aisle as i64,
            &normalized.excluded_pantry,
            &normalized.week_starts_on,
            &normalized.default_sort,
            &normalized.default_filter_tab,
            normalized.show_featured_hero as i64,
            normalized.email_notifications as i64,
            &normalized.allergens,
            &normalized.hidden_sections,
            &normalized.section_order,
            &normalized.mobile_nav_items,
            now,
        ],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(normalized)
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct LinkedAccount {
    pub id: String,
    pub user_id: String,
    pub provider: String,
    pub provider_user_id: String,
    pub provider_email: String,
    pub linked_at: i64,
}

pub fn list_linked_accounts(user_id: &str) -> Vec<LinkedAccount> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut stmt = match conn.prepare(
        "SELECT id, user_id, provider, provider_user_id, provider_email, linked_at \
         FROM user_linked_accounts WHERE user_id = ?1 ORDER BY linked_at ASC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([user_id], |row| {
        Ok(LinkedAccount {
            id: row.get(0)?,
            user_id: row.get(1)?,
            provider: row.get(2)?,
            provider_user_id: row.get(3)?,
            provider_email: row.get(4)?,
            linked_at: row.get(5)?,
        })
    })
    .map(|iter| iter.flatten().collect())
    .unwrap_or_default()
}

pub fn find_user_by_linked_account(
    provider: &str,
    provider_user_id: &str,
) -> Option<crate::models::User> {
    let conn = open_db().ok()?;
    let user_id: String = conn
        .query_row(
            "SELECT user_id FROM user_linked_accounts WHERE LOWER(provider) = LOWER(?1) AND provider_user_id = ?2",
            rusqlite::params![provider, provider_user_id],
            |row| row.get(0),
        )
        .ok()?;
    find_user_by_id(&user_id)
}

pub fn link_account(
    user_id: &str,
    provider: &str,
    provider_user_id: &str,
    provider_email: &str,
) -> Result<LinkedAccount, std::io::Error> {
    let prov = provider.trim().to_lowercase();
    let prov_uid = provider_user_id.trim();
    let prov_email = provider_email.trim();
    if prov.is_empty() || prov_uid.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Provider and external account ID are required",
        ));
    }
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));

    if let Ok((existing_id, existing_owner, existing_at)) = conn.query_row(
        "SELECT id, user_id, linked_at FROM user_linked_accounts WHERE provider = ?1 AND provider_user_id = ?2",
        rusqlite::params![&prov, prov_uid],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?)),
    ) {
        if existing_owner != user_id {
            return Err(std::io::Error::new(
                std::io::ErrorKind::AlreadyExists,
                "This external account is already linked to another user",
            ));
        }
        let _ = conn.execute(
            "UPDATE user_linked_accounts SET provider_email = ?1 WHERE id = ?2",
            rusqlite::params![prov_email, &existing_id],
        );
        return Ok(LinkedAccount {
            id: existing_id,
            user_id: existing_owner,
            provider: prov,
            provider_user_id: prov_uid.to_string(),
            provider_email: prov_email.to_string(),
            linked_at: existing_at,
        });
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = unix_now_secs();
    conn.execute(
        "INSERT INTO user_linked_accounts (id, user_id, provider, provider_user_id, provider_email, linked_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![&id, user_id, &prov, prov_uid, prov_email, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    Ok(LinkedAccount {
        id,
        user_id: user_id.to_string(),
        provider: prov,
        provider_user_id: prov_uid.to_string(),
        provider_email: prov_email.to_string(),
        linked_at: now,
    })
}

pub fn unlink_account(user_id: &str, account_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "DELETE FROM user_linked_accounts WHERE id = ?1 AND user_id = ?2",
        rusqlite::params![account_id, user_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

#[derive(Clone, Debug)]
pub struct UserMfaRecord {
    #[allow(dead_code)]
    pub user_id: String,
    pub totp_secret: String,
    pub enabled: bool,
    pub recovery_codes: Vec<String>,
    pub last_totp_step: Option<u64>,
}

pub fn get_user_mfa(user_id: &str) -> Option<UserMfaRecord> {
    let conn = open_db().ok()?;
    conn.query_row(
        "SELECT user_id, totp_secret, enabled, recovery_codes_json, last_totp_step FROM user_mfa WHERE user_id = ?1",
        [user_id],
        |row| {
            let stored_secret: String = row.get(1)?;
            let raw_codes: String = row.get(3)?;
            let last_step: Option<i64> = row.get(4)?;
            let recovery_codes: Vec<String> = serde_json::from_str(&raw_codes).unwrap_or_default();
            Ok(UserMfaRecord {
                user_id: row.get(0)?,
                totp_secret: decrypt_secret_field(&stored_secret),
                enabled: row.get::<_, i64>(2)? != 0,
                recovery_codes,
                last_totp_step: last_step.map(|v| v as u64),
            })
        },
    )
    .ok()
}

pub fn save_user_mfa_pending(user_id: &str, totp_secret: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let now = unix_now_secs();
    let enc_secret = encrypt_secret_field(totp_secret);
    conn.execute(
        "INSERT INTO user_mfa (user_id, totp_secret, enabled, recovery_codes_json, last_totp_step, created_at) \
         VALUES (?1, ?2, 0, '[]', NULL, ?3) \
         ON CONFLICT(user_id) DO UPDATE SET totp_secret = excluded.totp_secret, enabled = 0, recovery_codes_json = '[]', last_totp_step = NULL, created_at = excluded.created_at",
        rusqlite::params![user_id, enc_secret, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(())
}

pub fn update_user_mfa_last_step(user_id: &str, step: u64) {
    if let Ok(conn) = open_db() {
        let _ = conn.execute(
            "UPDATE user_mfa SET last_totp_step = ?1 WHERE user_id = ?2",
            rusqlite::params![step as i64, user_id],
        );
    }
}

pub fn enable_user_mfa(
    user_id: &str,
    recovery_codes_hashed: &[String],
) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let json = serde_json::to_string(recovery_codes_hashed).unwrap_or_else(|_| "[]".to_string());
    conn.execute(
        "UPDATE user_mfa SET enabled = 1, recovery_codes_json = ?1 WHERE user_id = ?2",
        rusqlite::params![&json, user_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(())
}

pub fn disable_user_mfa(user_id: &str) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute("DELETE FROM user_mfa WHERE user_id = ?1", [user_id])
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(())
}

pub fn consume_recovery_code(user_id: &str, code: &str) -> bool {
    let Some(mut rec) = get_user_mfa(user_id) else {
        return false;
    };
    if let Some(pos) = rec
        .recovery_codes
        .iter()
        .position(|h| crate::mfa::verify_recovery_code(h, code))
    {
        rec.recovery_codes.remove(pos);
        if let Ok(conn) = open_db() {
            let json =
                serde_json::to_string(&rec.recovery_codes).unwrap_or_else(|_| "[]".to_string());
            let _ = conn.execute(
                "UPDATE user_mfa SET recovery_codes_json = ?1 WHERE user_id = ?2",
                rusqlite::params![&json, user_id],
            );
        }
        return true;
    }
    false
}

// ===========================================================================
// #9 Persistent MCP Activity Feed / Audit Trail
// ===========================================================================

#[derive(Clone, Debug, serde::Serialize)]
pub struct McpActivityEntry {
    pub id: i64,
    pub timestamp: i64,
    pub user_id: String,
    pub user_email: String,
    pub auth_method: String,
    pub event_type: String,
    pub tool_name: Option<String>,
    pub summary: String,
    pub status: String,
    pub elapsed_ms: Option<i64>,
}

#[allow(clippy::too_many_arguments)]
pub fn record_mcp_activity(
    user_id: &str,
    auth_method: &str,
    event_type: &str,
    tool_name: Option<&str>,
    summary: &str,
    status: &str,
    elapsed_ms: Option<i64>,
) {
    let Ok(conn) = open_db() else {
        return;
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let now = unix_now_secs();
    let _ = conn.execute(
        "INSERT INTO mcp_activity_log (timestamp, user_id, auth_method, event_type, tool_name, summary, status, elapsed_ms) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            now,
            user_id,
            auth_method,
            event_type,
            tool_name,
            summary,
            status,
            elapsed_ms
        ],
    );
    // Keep last 500 events
    let _ = conn.execute(
        "DELETE FROM mcp_activity_log WHERE id NOT IN (SELECT id FROM mcp_activity_log ORDER BY id DESC LIMIT 500)",
        [],
    );
}

pub fn list_mcp_activity(
    limit: usize,
    event_type: Option<&str>,
    search: Option<&str>,
) -> Vec<McpActivityEntry> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let cap = limit.clamp(1, 500) as i64;
    let mut stmt = match conn.prepare(
        "SELECT m.id, m.timestamp, m.user_id, COALESCE(u.email, m.user_id), m.auth_method, m.event_type, m.tool_name, m.summary, m.status, m.elapsed_ms \
         FROM mcp_activity_log m \
         LEFT JOIN users u ON u.id = m.user_id \
         ORDER BY m.id DESC LIMIT ?1",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let ev_filter = event_type
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(|s| s.to_lowercase());
    let search_filter = search
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase());

    stmt.query_map([cap], |row| {
        Ok(McpActivityEntry {
            id: row.get(0)?,
            timestamp: row.get(1)?,
            user_id: row.get(2)?,
            user_email: row.get(3)?,
            auth_method: row.get(4)?,
            event_type: row.get(5)?,
            tool_name: row.get(6)?,
            summary: row.get(7)?,
            status: row.get(8)?,
            elapsed_ms: row.get(9)?,
        })
    })
    .map(|iter| {
        iter.flatten()
            .filter(|e| {
                if let Some(ref f) = ev_filter
                    && e.event_type.to_lowercase() != *f
                {
                    return false;
                }
                if let Some(ref s) = search_filter {
                    let hay = format!(
                        "{} {} {} {} {}",
                        e.summary,
                        e.tool_name.as_deref().unwrap_or(""),
                        e.user_id,
                        e.user_email,
                        e.status
                    )
                    .to_lowercase();
                    if !hay.contains(s) {
                        return false;
                    }
                }
                true
            })
            .collect()
    })
    .unwrap_or_default()
}

pub fn get_recipe_notes(user_id: &str, recipe_id: &str) -> Option<String> {
    let conn = open_db().ok()?;
    let mut stmt = conn
        .prepare("SELECT notes FROM user_recipe_notes WHERE user_id = ?1 AND recipe_id = ?2")
        .ok()?;
    stmt.query_row([user_id, recipe_id], |row| row.get(0)).ok()
}

pub fn save_recipe_notes(
    user_id: &str,
    recipe_id: &str,
    notes: &str,
) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    if notes.trim().is_empty() {
        conn.execute(
            "DELETE FROM user_recipe_notes WHERE user_id = ?1 AND recipe_id = ?2",
            [user_id, recipe_id],
        )
        .map(|_| ())
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
    } else {
        conn.execute(
            "INSERT INTO user_recipe_notes (user_id, recipe_id, notes) VALUES (?1, ?2, ?3) \
             ON CONFLICT(user_id, recipe_id) DO UPDATE SET notes = excluded.notes, updated_at = datetime('now', 'localtime')",
            [user_id, recipe_id, notes],
        )
        .map(|_| ())
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
    }
}

pub fn export_user_data(user_id: &str) -> Result<crate::models::UserDataExport, rusqlite::Error> {
    let conn = open_db()?;
    let _ = conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -16000;",
    );
    let user = find_user_by_id(user_id);
    let recipes = list_recipes_for_user(Some(user_id))
        .into_iter()
        .filter(|r| r.owner_id == user_id)
        .collect();

    let favorites = {
        let mut stmt = conn.prepare("SELECT recipe_id FROM user_favorites WHERE user_id = ?1")?;
        let rows = stmt.query_map([user_id], |row| row.get::<_, String>(0))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let shopping_list = read_shopping_list(user_id).unwrap_or_default();
    let meal_plan = read_meal_plan(user_id);

    let recipe_notes = {
        let mut stmt = conn.prepare(
            "SELECT recipe_id, notes, updated_at FROM user_recipe_notes WHERE user_id = ?1 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([user_id], |row| {
            Ok(crate::models::UserRecipeNote {
                recipe_id: row.get(0)?,
                notes: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let now_str = match time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
    {
        Ok(s) => s,
        Err(_) => time::OffsetDateTime::now_utc().to_string(),
    };

    let cook_logs = list_recent_cook_logs(user_id, 10_000);
    let cook_stats = get_user_cook_stats(user_id);
    let preferences = get_user_preferences(user_id);
    let collections = list_collections_for_user(user_id);

    Ok(crate::models::UserDataExport {
        exported_at: now_str,
        user_id: user_id.to_string(),
        email: user.map(|u| u.email),
        recipes,
        favorites,
        shopping_list,
        meal_plan,
        recipe_notes,
        cook_logs,
        cook_stats,
        preferences,
        collections,
    })
}

pub fn process_image(data: &[u8]) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let img = image::load_from_memory(data)?;

    let (width, height) = img.dimensions();
    let img = if width > 1200 || height > 1200 {
        img.resize(1200, 1200, image::imageops::FilterType::Lanczos3)
    } else {
        img
    };

    let mut buf = Vec::new();
    let mut cursor = Cursor::new(&mut buf);
    img.write_to(&mut cursor, ImageFormat::WebP)?;

    Ok(buf)
}

/// Generates (or serves from cache) a 480px-max WebP thumbnail for a local upload filename.
/// Leaves the full-resolution image in `data/uploads/` untouched for detail/hero views.
pub fn generate_or_get_thumbnail(filename: &str) -> Result<Vec<u8>, std::io::Error> {
    if filename.is_empty()
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid image filename",
        ));
    }

    let thumbs_dir = std::path::Path::new("data/uploads/thumbs");
    let thumb_path = thumbs_dir.join(thumb_filename(filename));
    if thumb_path.is_file() {
        return std::fs::read(&thumb_path);
    }

    let src_path = std::path::Path::new("data/uploads").join(filename);
    if !src_path.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "Image not found",
        ));
    }

    let src_bytes = std::fs::read(&src_path)?;
    let img = image::load_from_memory(&src_bytes)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let (w, h) = img.dimensions();
    let thumb = if w > 480 || h > 480 {
        img.resize(480, 480, image::imageops::FilterType::Triangle)
    } else {
        img
    };

    let mut buf = Vec::new();
    thumb
        .write_to(&mut Cursor::new(&mut buf), ImageFormat::WebP)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    let _ = std::fs::create_dir_all(thumbs_dir);
    let _ = std::fs::write(&thumb_path, &buf);
    Ok(buf)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ScheduledJobLogEntry {
    pub id: i64,
    pub job_id: String,
    pub started_at: i64,
    pub finished_at: i64,
    pub duration_ms: i64,
    pub status: String,
    pub trigger: String,
    pub summary: String,
    pub details: Option<String>,
}

pub struct NewJobLog<'a> {
    pub job_id: &'a str,
    pub started_at: u64,
    pub finished_at: u64,
    pub duration_ms: u64,
    pub status: &'a str,
    pub trigger: &'a str,
    pub summary: &'a str,
    pub details: Option<&'a str>,
}

pub fn append_job_log(entry: &NewJobLog<'_>) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
    let _ = conn.execute(
        "CREATE TABLE IF NOT EXISTS scheduled_job_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            finished_at INTEGER NOT NULL,
            duration_ms INTEGER NOT NULL,
            status TEXT NOT NULL,
            trigger TEXT NOT NULL,
            summary TEXT NOT NULL,
            details TEXT
        )",
        [],
    );
    let _ = conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_scheduled_job_logs_job_id ON scheduled_job_logs(job_id, id DESC)",
        [],
    );
    conn.execute(
        "INSERT INTO scheduled_job_logs (job_id, started_at, finished_at, duration_ms, status, trigger, summary, details)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            entry.job_id,
            entry.started_at as i64,
            entry.finished_at as i64,
            entry.duration_ms as i64,
            entry.status,
            entry.trigger,
            entry.summary,
            entry.details
        ],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    // Keep the most recent MAX_JOB_LOGS_PER_JOB entries per job
    let _ = conn.execute(
        "DELETE FROM scheduled_job_logs
         WHERE job_id = ?1
           AND id NOT IN (
               SELECT id FROM scheduled_job_logs WHERE job_id = ?1 ORDER BY id DESC LIMIT ?2
           )",
        rusqlite::params![entry.job_id, MAX_JOB_LOGS_PER_JOB],
    );
    Ok(())
}

pub fn list_job_logs(job_id: &str, limit: usize) -> Vec<ScheduledJobLogEntry> {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let _ = conn.execute(
        "CREATE TABLE IF NOT EXISTS scheduled_job_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            finished_at INTEGER NOT NULL,
            duration_ms INTEGER NOT NULL,
            status TEXT NOT NULL,
            trigger TEXT NOT NULL,
            summary TEXT NOT NULL,
            details TEXT
        )",
        [],
    );
    let clamped = limit.clamp(1, 200) as i64;
    let mut stmt = match conn.prepare(
        "SELECT id, job_id, started_at, finished_at, duration_ms, status, trigger, summary, details
         FROM scheduled_job_logs
         WHERE job_id = ?1
         ORDER BY id DESC
         LIMIT ?2",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = stmt.query_map(rusqlite::params![job_id, clamped], |row| {
        Ok(ScheduledJobLogEntry {
            id: row.get(0)?,
            job_id: row.get(1)?,
            started_at: row.get(2)?,
            finished_at: row.get(3)?,
            duration_ms: row.get(4)?,
            status: row.get(5)?,
            trigger: row.get(6)?,
            summary: row.get(7)?,
            details: row.get(8)?,
        })
    });
    match rows {
        Ok(iter) => iter.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

pub fn get_latest_job_log(job_id: &str) -> Option<ScheduledJobLogEntry> {
    list_job_logs(job_id, 1).into_iter().next()
}

pub fn clear_job_logs(job_id: &str) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "DELETE FROM scheduled_job_logs WHERE job_id = ?1",
        rusqlite::params![job_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
}

/// Trims `scheduled_job_logs` so every `job_id` retains at most `keep_per_job` most recent rows,
/// and removes rows for `active_jobs` check? Keeps all distinct `job_id`s capped cleanly.
pub fn prune_all_job_logs(keep_per_job: usize) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let keep = keep_per_job.clamp(10, 500) as i64;
    let mut stmt = conn
        .prepare("SELECT DISTINCT job_id FROM scheduled_job_logs")
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let job_ids: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        .flatten()
        .collect();
    drop(stmt);

    let mut total_removed = 0usize;
    for jid in job_ids {
        let removed = conn
            .execute(
                "DELETE FROM scheduled_job_logs
                 WHERE job_id = ?1
                   AND id NOT IN (
                       SELECT id FROM scheduled_job_logs WHERE job_id = ?1 ORDER BY id DESC LIMIT ?2
                   )",
                rusqlite::params![jid, keep],
            )
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        total_removed += removed;
    }
    Ok(total_removed)
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct TagBackfillSummary {
    pub scanned: usize,
    pub tagged: usize,
    pub tagged_local: usize,
    pub tagged_gemini: usize,
    pub gemini_calls: usize,
    pub already_tagged: usize,
    pub remaining: usize,
    pub failed: usize,
    pub skipped_no_api_key: bool,
    pub details: Vec<String>,
}

fn parse_simple_duration_mins(s: &str) -> Option<u32> {
    let lower = s.to_lowercase();
    let mut total = 0u32;
    let mut num = String::new();
    let mut saw_any = false;
    let tokens: Vec<&str> = lower.split_whitespace().collect();
    for (i, tok) in tokens.iter().enumerate() {
        let digits: String = tok.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            if let Ok(v) = digits.parse::<u32>() {
                let unit = if tok.len() > digits.len() {
                    &tok[digits.len()..]
                } else {
                    tokens.get(i + 1).copied().unwrap_or("")
                };
                if unit.starts_with('h') {
                    total += v * 60;
                    saw_any = true;
                } else if unit.starts_with('m') || unit.is_empty() {
                    total += v;
                    saw_any = true;
                }
            }
        } else {
            num.clear();
        }
    }
    if saw_any && total > 0 {
        Some(total)
    } else {
        None
    }
}

fn compute_local_objective_tags(recipe: &crate::models::Recipe) -> Vec<String> {
    let mut tags = Vec::new();
    let prep = recipe
        .prep_time
        .as_deref()
        .and_then(parse_simple_duration_mins)
        .unwrap_or(0);
    let cook = recipe
        .cook_time
        .as_deref()
        .and_then(parse_simple_duration_mins)
        .unwrap_or(0);
    if prep + cook > 0 && prep + cook <= 30 {
        tags.push("quick".to_string());
    }
    if let Some(ref nut) = recipe.nutrition {
        if let Some(p) = nut.protein_g
            && p >= 25.0
        {
            tags.push("high-protein".to_string());
        }
        if let Some(c) = nut.carbs_g
            && c <= 20.0
            && nut.calories.unwrap_or(0.0) >= 150.0
        {
            tags.push("low-carb".to_string());
        }
    }
    tags
}

/// Scans unprocessed recipes missing tags, applies safe objective local tags (time/macros),
/// and batches remaining recipes (up to 10 per Gemini call) when a Gemini API key is configured.
pub fn backfill_unprocessed_recipe_tags() -> Result<TagBackfillSummary, std::io::Error> {
    const MAX_TAG_RETRIES: i64 = 3;
    const TAG_BACKFILL_BATCH_SIZE: usize = 30;
    const TAG_GEMINI_CHUNK_SIZE: usize = 10;

    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let _ = conn.execute(
        "CREATE TABLE IF NOT EXISTS recipe_tag_processed (
            recipe_id TEXT PRIMARY KEY,
            processed_at INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'ok',
            attempts INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
        )",
        [],
    );
    let mut stmt = conn
        .prepare(
            "SELECT r.id
             FROM recipes r
             LEFT JOIN recipe_tag_processed p ON p.recipe_id = r.id
             WHERE p.recipe_id IS NULL
                OR (p.status = 'retry' AND p.attempts < ?1)",
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let ids: Vec<String> = stmt
        .query_map([MAX_TAG_RETRIES], |row| row.get(0))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        .flatten()
        .collect();
    drop(stmt);
    drop(conn);

    let mut summary = TagBackfillSummary {
        scanned: ids.len(),
        ..Default::default()
    };

    let has_key = crate::importer::has_gemini_api_key();
    if !has_key {
        summary.skipped_no_api_key = true;
    }

    let mark_processed = |recipe_id: &str, status: &str| {
        if let Ok(conn) = open_db() {
            let now = unix_now_secs();
            let _ = conn.execute(
                "INSERT OR REPLACE INTO recipe_tag_processed (recipe_id, processed_at, status, attempts) VALUES (?1, ?2, ?3, 0)",
                rusqlite::params![recipe_id, now, status],
            );
        }
    };
    let record_retry = |recipe_id: &str| {
        if let Ok(conn) = open_db() {
            let now = unix_now_secs();
            let attempts = conn
                .query_row(
                    "SELECT attempts FROM recipe_tag_processed WHERE recipe_id = ?1",
                    [recipe_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap_or(0)
                + 1;
            let status = if attempts >= MAX_TAG_RETRIES {
                "failed"
            } else {
                "retry"
            };
            let _ = conn.execute(
                "INSERT OR REPLACE INTO recipe_tag_processed (recipe_id, processed_at, status, attempts) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![recipe_id, now, status, attempts],
            );
        }
    };

    let merge_tags = |recipe: &mut crate::models::Recipe, new_tags: &[String]| -> Vec<String> {
        let mut added = Vec::new();
        for t in new_tags {
            let norm = t.trim().to_lowercase();
            if norm.is_empty() {
                continue;
            }
            if !recipe
                .tags
                .iter()
                .any(|existing| existing.eq_ignore_ascii_case(&norm))
            {
                recipe.tags.push(norm.clone());
                added.push(norm);
            }
        }
        added
    };

    let mut gemini_queue: Vec<crate::models::Recipe> = Vec::new();
    for id in ids {
        let Some(mut recipe) = read_recipe(&id) else {
            summary.failed += 1;
            continue;
        };

        if recipe.tags.len() >= 2 {
            mark_processed(&id, "existing");
            summary.already_tagged += 1;
            continue;
        }

        let local_tags = compute_local_objective_tags(&recipe);
        if !local_tags.is_empty() {
            let added = merge_tags(&mut recipe, &local_tags);
            if !added.is_empty() {
                if save_recipe(&recipe).is_ok() {
                    summary.tagged += 1;
                    summary.tagged_local += 1;
                    push_detail_line(
                        &mut summary.details,
                        format!(
                            "Local tags for \"{}\" ({id}): {}",
                            recipe.title,
                            added.join(", ")
                        ),
                    );
                } else {
                    summary.failed += 1;
                    continue;
                }
            }
        }

        if !has_key {
            if !local_tags.is_empty() {
                mark_processed(&id, "local");
            }
            continue;
        }

        if gemini_queue.len() >= TAG_BACKFILL_BATCH_SIZE {
            summary.remaining += 1;
            continue;
        }
        gemini_queue.push(recipe);
    }

    if has_key && !gemini_queue.is_empty() {
        for chunk in gemini_queue.chunks_mut(TAG_GEMINI_CHUNK_SIZE) {
            let batch_items: Vec<crate::importer::TagBatchItem> = chunk
                .iter()
                .map(|r| crate::importer::TagBatchItem {
                    id: r.id.clone(),
                    title: r.title.clone(),
                    prep_time: r.prep_time.clone(),
                    cook_time: r.cook_time.clone(),
                    ingredients: r.ingredients.clone(),
                })
                .collect();
            summary.gemini_calls += 1;
            let batch_res = run_async_blocking(async move {
                crate::importer::classify_tags_batch_with_gemini(&batch_items).await
            })
            .unwrap_or_else(|e| Err(format!("Async task panicked: {e}")));

            match batch_res {
                Ok(mut results) => {
                    for recipe in chunk.iter_mut() {
                        if let Some(tags) = results.remove(&recipe.id) {
                            let added = merge_tags(recipe, &tags);
                            if !added.is_empty() {
                                if save_recipe(recipe).is_ok() {
                                    mark_processed(&recipe.id, "gemini");
                                    summary.tagged += 1;
                                    summary.tagged_gemini += 1;
                                    push_detail_line(
                                        &mut summary.details,
                                        format!(
                                            "Gemini tags for \"{}\" ({}): {}",
                                            recipe.title,
                                            recipe.id,
                                            added.join(", ")
                                        ),
                                    );
                                } else {
                                    summary.failed += 1;
                                }
                            } else {
                                mark_processed(&recipe.id, "existing");
                            }
                        } else {
                            record_retry(&recipe.id);
                            summary.failed += 1;
                        }
                    }
                }
                Err(e) => {
                    for recipe in chunk.iter() {
                        record_retry(&recipe.id);
                    }
                    summary.failed += chunk.len();
                    push_detail_line(
                        &mut summary.details,
                        format!("Gemini tag batch failed: {e}"),
                    );
                }
            }
        }
    }

    Ok(summary)
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct AisleBackfillSummary {
    pub users_scanned: usize,
    pub unclassified_found: usize,
    pub classified: usize,
    pub skipped_no_api_key: bool,
    pub failed: usize,
    pub details: Vec<String>,
}

/// Mirrors the frontend heuristic in `ShoppingListView.tsx` so we only send truly
/// uncategorized ("Other") ingredients to Gemini.
fn is_categorized_locally_for_aisle(raw_name: &str) -> bool {
    let s = raw_name.to_lowercase();
    const KEYWORDS: &[&str] = &[
        // Meat & Fish
        "chicken",
        "beef",
        "pork",
        "lamb",
        "salmon",
        "cod",
        "tuna",
        "shrimp",
        "prawn",
        "bacon",
        "sausage",
        "turkey",
        "steak",
        "mince",
        "ham",
        "duck",
        "fish",
        // Dairy & Eggs
        "milk",
        "butter",
        "cheese",
        "cream",
        "yogurt",
        "yoghurt",
        "egg",
        "mozzarella",
        "parmesan",
        "cheddar",
        "feta",
        "ricotta",
        "creme fraiche",
        "ghee",
        // Produce
        "onion",
        "garlic",
        "tomato",
        "potato",
        "carrot",
        "pepper",
        "lemon",
        "lime",
        "apple",
        "banana",
        "lettuce",
        "spinach",
        "kale",
        "broccoli",
        "cucumber",
        "mushroom",
        "zucchini",
        "courgette",
        "aubergine",
        "eggplant",
        "celery",
        "leek",
        "shallot",
        "avocado",
        "ginger",
        "chilli",
        "chili",
        "herb",
        "parsley",
        "coriander",
        "cilantro",
        "basil",
        "thyme",
        "rosemary",
        "mint",
        "spring onion",
        "scallion",
        "berry",
        "orange",
        // Bakery
        "bread",
        "bun",
        "roll",
        "bagel",
        "tortilla",
        "pita",
        "naan",
        "baguette",
        "sourdough",
        "wrap",
        "croissant",
        "ciabatta",
        // Frozen
        "frozen",
        "ice cream",
        "peas",
        "sweetcorn",
        // Drinks
        "juice",
        "wine",
        "beer",
        "coffee",
        "tea",
        "soda",
        "water",
        "broth",
        "stock",
        "coconut milk",
        // Spices & Herbs
        "salt",
        "cumin",
        "paprika",
        "turmeric",
        "cinnamon",
        "oregano",
        "cardamom",
        "clove",
        "nutmeg",
        "curry",
        "chili powder",
        "cayenne",
        "garam masala",
        "mustard seed",
        "bay leaf",
        "spice",
        "seasoning",
        // Pantry
        "flour",
        "sugar",
        "rice",
        "pasta",
        "noodle",
        "oil",
        "vinegar",
        "soy sauce",
        "honey",
        "syrup",
        "lentil",
        "bean",
        "chickpea",
        "tin",
        "can",
        "sauce",
        "paste",
        "ketchup",
        "mayo",
        "mustard",
        "baking",
        "yeast",
        "oat",
        "cereal",
        "nut",
        "seed",
        "almond",
        "peanut",
        "chocolate",
        "cocoa",
        "cornstarch",
        "cornflour",
    ];
    KEYWORDS.iter().any(|k| s.contains(k))
}

/// Scans users' active shopping lists for ingredients not matched by local aisle rules or
/// existing user overrides, classifies up to 40 per run via Gemini, and saves them into
/// `user_aisle_prefs.ingredient_overrides_json`.
pub fn backfill_shopping_aisle_overrides() -> Result<AisleBackfillSummary, std::io::Error> {
    let mut summary = AisleBackfillSummary::default();
    if !crate::importer::has_gemini_api_key() {
        summary.skipped_no_api_key = true;
        return Ok(summary);
    }

    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let mut stmt = conn
        .prepare("SELECT user_id, items_json FROM saved_shopping_lists")
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let rows: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        .flatten()
        .collect();
    drop(stmt);
    drop(conn);

    summary.users_scanned = rows.len();
    for (user_id, items_json) in rows {
        let items: Vec<crate::models::ShoppingItem> =
            serde_json::from_str(&items_json).unwrap_or_default();
        let mut prefs = get_user_aisle_prefs(&user_id);
        let mut to_classify: Vec<String> = Vec::new();
        for item in items {
            let key = item.name.trim().to_lowercase();
            if key.is_empty()
                || prefs.ingredient_overrides.contains_key(&key)
                || is_categorized_locally_for_aisle(&key)
                || to_classify.contains(&key)
            {
                continue;
            }
            if to_classify.len() >= 40 {
                break;
            }
            to_classify.push(key);
        }

        if to_classify.is_empty() {
            continue;
        }
        summary.unclassified_found += to_classify.len();

        let batch = to_classify.clone();
        let res = run_async_blocking(async move {
            crate::importer::classify_aisles_batch_with_gemini(&batch).await
        })
        .unwrap_or_else(|e| Err(format!("Async task panicked: {e}")));

        match res {
            Ok(mapped) => {
                let mut added_count = 0usize;
                for (name, aisle) in mapped {
                    if !prefs.ingredient_overrides.contains_key(&name) {
                        prefs
                            .ingredient_overrides
                            .insert(name.clone(), aisle.clone());
                        added_count += 1;
                        push_detail_line(&mut summary.details, format!("{name} -> {aisle}"));
                    }
                }
                if added_count > 0 {
                    let _ = save_user_aisle_prefs(&user_id, &prefs);
                    summary.classified += added_count;
                }
            }
            Err(e) => {
                summary.failed += 1;
                push_detail_line(
                    &mut summary.details,
                    format!("Aisle classification failed for user {user_id}: {e}"),
                );
            }
        }
    }

    Ok(summary)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ThumbnailBackfillSummary {
    pub scanned: usize,
    pub created: usize,
    pub skipped: usize,
    pub failed: usize,
    pub details: Vec<String>,
}

/// Scans `data/uploads/` and generates 480px WebP thumbnails in `data/uploads/thumbs/`
/// for any image that does not already have one. Original full-resolution images are untouched.
pub fn backfill_thumbnails() -> Result<ThumbnailBackfillSummary, std::io::Error> {
    let uploads_dir = std::path::Path::new("data/uploads");
    let thumbs_dir = uploads_dir.join("thumbs");
    if !uploads_dir.exists() {
        return Ok(ThumbnailBackfillSummary {
            scanned: 0,
            created: 0,
            skipped: 0,
            failed: 0,
            details: vec!["Uploads directory does not exist yet".to_string()],
        });
    }
    let _ = std::fs::create_dir_all(&thumbs_dir);

    let mut summary = ThumbnailBackfillSummary {
        scanned: 0,
        created: 0,
        skipped: 0,
        failed: 0,
        details: Vec::new(),
    };

    for entry in std::fs::read_dir(uploads_dir)? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(filename) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = filename.to_lowercase();
        if !(lower.ends_with(".webp")
            || lower.ends_with(".jpg")
            || lower.ends_with(".jpeg")
            || lower.ends_with(".png")
            || lower.ends_with(".gif"))
        {
            continue;
        }

        summary.scanned += 1;
        let thumb_path = thumbs_dir.join(thumb_filename(filename));
        if thumb_path.is_file() {
            summary.skipped += 1;
            continue;
        }

        match generate_or_get_thumbnail(filename) {
            Ok(_) => {
                summary.created += 1;
                let msg = format!("Generated thumbnail for {filename}");
                tracing::info!("{msg}");
                push_detail_line(&mut summary.details, msg);
            }
            Err(e) => {
                let msg = format!("Thumbnail backfill failed for {filename}: {e}");
                tracing::warn!("{msg}");
                push_detail_line(&mut summary.details, msg);
                summary.failed += 1;
            }
        }
    }

    Ok(summary)
}

pub fn is_recipe_favorite(user_id: &str, recipe_id: &str) -> bool {
    let conn = match open_db() {
        Ok(c) => c,
        Err(_) => return false,
    };
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM user_favorites WHERE user_id = ?1 AND recipe_id = ?2",
            [user_id, recipe_id],
            |row| row.get(0),
        )
        .unwrap_or(0);
    count > 0
}

pub fn toggle_recipe_favorite(user_id: &str, recipe_id: &str) -> Result<bool, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

    let is_fav = is_recipe_favorite(user_id, recipe_id);
    if is_fav {
        conn.execute(
            "DELETE FROM user_favorites WHERE user_id = ?1 AND recipe_id = ?2",
            [user_id, recipe_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        bump_recipes_version();
        Ok(false)
    } else {
        conn.execute(
            "INSERT INTO user_favorites (user_id, recipe_id) VALUES (?1, ?2)",
            [user_id, recipe_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        bump_recipes_version();
        Ok(true)
    }
}

// ---------------------------------------------------------------------------
// #12 Recipe version history
// ---------------------------------------------------------------------------
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RecipeVersionSummary {
    pub id: i64,
    pub recipe_id: String,
    pub title: String,
    pub saved_by: Option<String>,
    pub created_at: i64,
    pub snapshot: serde_json::Value,
}

pub fn list_recipe_versions(recipe_id: &str) -> Vec<RecipeVersionSummary> {
    let Ok(conn) = open_db() else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, recipe_id, snapshot_json, saved_by, created_at FROM recipe_versions WHERE recipe_id = ?1 ORDER BY id DESC LIMIT 25",
    ) else {
        return Vec::new();
    };
    stmt.query_map([recipe_id], |row| {
        let snap_str: String = row.get(2)?;
        let snapshot: serde_json::Value = serde_json::from_str(&snap_str).unwrap_or_default();
        let title = snapshot["title"].as_str().unwrap_or("").to_string();
        Ok(RecipeVersionSummary {
            id: row.get(0)?,
            recipe_id: row.get(1)?,
            title,
            saved_by: row.get(3).ok().flatten(),
            created_at: row.get(4)?,
            snapshot,
        })
    })
    .map(|rows| rows.flatten().collect())
    .unwrap_or_default()
}

pub fn restore_recipe_version(recipe_id: &str, version_id: i64) -> Result<Recipe, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let snap_str: String = conn
        .query_row(
            "SELECT snapshot_json FROM recipe_versions WHERE id = ?1 AND recipe_id = ?2",
            rusqlite::params![version_id, recipe_id],
            |row| row.get(0),
        )
        .map_err(|_| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "Recipe version not found")
        })?;
    let existing = read_recipe(recipe_id)
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "Recipe not found"))?;
    let snap: serde_json::Value = serde_json::from_str(&snap_str)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let restored = Recipe {
        id: existing.id.clone(),
        title: snap["title"]
            .as_str()
            .unwrap_or(&existing.title)
            .to_string(),
        description: snap["description"].as_str().map(|s| s.to_string()),
        image: snap["image"].as_str().map(|s| s.to_string()),
        source_url: snap["source_url"].as_str().map(|s| s.to_string()),
        tags: snap["tags"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default(),
        servings: snap["servings"].as_u64().map(|v| v as u32),
        prep_time: snap["prep_time"].as_str().map(|s| s.to_string()),
        cook_time: snap["cook_time"].as_str().map(|s| s.to_string()),
        ingredients: snap["ingredients"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default(),
        markdown: snap["markdown"].as_str().unwrap_or("").to_string(),
        html: None,
        combustion_csv: snap["combustion_csv"].as_str().map(|s| s.to_string()),
        video_url: snap["video_url"].as_str().map(|s| s.to_string()),
        favorite: existing.favorite,
        owner_id: existing.owner_id.clone(),
        is_public: snap["is_public"].as_bool().unwrap_or(existing.is_public),
        owner_email: existing.owner_email.clone(),
        nutrition: serde_json::from_value(snap["nutrition"].clone()).ok(),
        desired_cook_temp_c: snap["desired_cook_temp_c"].as_f64(),
        pull_temp_c: snap["pull_temp_c"].as_f64(),
        structured_ingredients: Vec::new(),
        steps: Vec::new(),
    };
    save_recipe_db(&conn, &restored)?;
    bump_recipes_version();
    Ok(restored)
}

// ---------------------------------------------------------------------------
// #6 Smart recipe collections / cookbooks
// ---------------------------------------------------------------------------
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RecipeCollection {
    pub id: String,
    pub owner_id: String,
    pub name: String,
    pub description: String,
    pub share_with_household: bool,
    pub created_at: i64,
    pub recipe_ids: Vec<String>,
}

pub fn list_collections_for_user(user_id: &str) -> Vec<RecipeCollection> {
    let Ok(conn) = open_db() else {
        return Vec::new();
    };
    let hh_id = get_user_household(user_id).map(|h| h.id);
    let mut member_ids = vec![user_id.to_string()];
    if let Some(ref hid) = hh_id {
        if let Ok(mut mstmt) =
            conn.prepare("SELECT user_id FROM household_members WHERE household_id = ?1")
            && let Ok(rows) = mstmt.query_map([hid], |r| r.get::<_, String>(0))
        {
            for uid in rows.flatten() {
                if !member_ids.contains(&uid) {
                    member_ids.push(uid);
                }
            }
        }
    }
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, owner_id, name, description, share_with_household, created_at FROM collections ORDER BY name COLLATE NOCASE ASC",
    ) else {
        return Vec::new();
    };
    let cols: Vec<RecipeCollection> = stmt
        .query_map([], |row| {
            Ok(RecipeCollection {
                id: row.get(0)?,
                owner_id: row.get(1)?,
                name: row.get(2)?,
                description: row.get(3)?,
                share_with_household: row.get::<_, i32>(4).unwrap_or(0) != 0,
                created_at: row.get(5)?,
                recipe_ids: Vec::new(),
            })
        })
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default();

    cols.into_iter()
        .filter(|c| {
            c.owner_id == user_id || (c.share_with_household && member_ids.contains(&c.owner_id))
        })
        .map(|mut c| {
            if let Ok(mut rstmt) = conn.prepare(
                "SELECT recipe_id FROM collection_recipes WHERE collection_id = ?1 ORDER BY added_at ASC",
            ) && let Ok(rrows) = rstmt.query_map([&c.id], |r| r.get::<_, String>(0))
            {
                c.recipe_ids = rrows.flatten().collect();
            }
            c
        })
        .collect()
}

pub fn create_collection(
    owner_id: &str,
    name: &str,
    description: &str,
    share_with_household: bool,
) -> Result<RecipeCollection, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    conn.execute(
        "INSERT INTO collections (id, owner_id, name, description, share_with_household, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![id, owner_id, name.trim(), description.trim(), if share_with_household { 1 } else { 0 }, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(RecipeCollection {
        id,
        owner_id: owner_id.to_string(),
        name: name.trim().to_string(),
        description: description.trim().to_string(),
        share_with_household,
        created_at: now,
        recipe_ids: Vec::new(),
    })
}

pub fn delete_collection(user_id: &str, collection_id: &str) -> Result<bool, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let n = conn
        .execute(
            "DELETE FROM collections WHERE id = ?1 AND owner_id = ?2",
            rusqlite::params![collection_id, user_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(n > 0)
}

pub fn add_recipe_to_collection(
    user_id: &str,
    collection_id: &str,
    recipe_id: &str,
) -> Result<bool, std::io::Error> {
    let cols = list_collections_for_user(user_id);
    if !cols.iter().any(|c| c.id == collection_id) {
        return Ok(false);
    }
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    conn.execute(
        "INSERT OR IGNORE INTO collection_recipes (collection_id, recipe_id, added_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![collection_id, recipe_id, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(true)
}

pub fn remove_recipe_from_collection(
    user_id: &str,
    collection_id: &str,
    recipe_id: &str,
) -> Result<bool, std::io::Error> {
    let cols = list_collections_for_user(user_id);
    if !cols.iter().any(|c| c.id == collection_id) {
        return Ok(false);
    }
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    conn.execute(
        "DELETE FROM collection_recipes WHERE collection_id = ?1 AND recipe_id = ?2",
        rusqlite::params![collection_id, recipe_id],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(true)
}

// ---------------------------------------------------------------------------
// #7 Custom supermarket aisle ordering & ingredient->aisle overrides
// ---------------------------------------------------------------------------
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct UserAislePrefs {
    pub aisle_order: Vec<String>,
    pub ingredient_overrides: HashMap<String, String>,
}

pub fn get_user_aisle_prefs(user_id: &str) -> UserAislePrefs {
    let Ok(conn) = open_db() else {
        return UserAislePrefs::default();
    };
    conn.query_row(
        "SELECT aisle_order_json, ingredient_overrides_json FROM user_aisle_prefs WHERE user_id = ?1",
        [user_id],
        |row| {
            let order_s: String = row.get(0)?;
            let ov_s: String = row.get(1)?;
            Ok(UserAislePrefs {
                aisle_order: serde_json::from_str(&order_s).unwrap_or_default(),
                ingredient_overrides: serde_json::from_str(&ov_s).unwrap_or_default(),
            })
        },
    )
    .unwrap_or_default()
}

pub fn save_user_aisle_prefs(user_id: &str, prefs: &UserAislePrefs) -> Result<(), std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let order_json = serde_json::to_string(&prefs.aisle_order).unwrap_or_else(|_| "[]".to_string());
    let ov_json =
        serde_json::to_string(&prefs.ingredient_overrides).unwrap_or_else(|_| "{}".to_string());
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    conn.execute(
        "INSERT INTO user_aisle_prefs (user_id, aisle_order_json, ingredient_overrides_json, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(user_id) DO UPDATE SET aisle_order_json = excluded.aisle_order_json, ingredient_overrides_json = excluded.ingredient_overrides_json, updated_at = excluded.updated_at",
        rusqlite::params![user_id, order_json, ov_json, now],
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// #8 Active user session tracking
// ---------------------------------------------------------------------------
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct UserSessionInfo {
    pub session_id: String,
    pub provider: String,
    pub user_agent: String,
    pub ip_address: String,
    pub created_at: i64,
    pub last_seen_at: i64,
    pub is_current: bool,
}

pub fn create_user_session(
    token: &str,
    user_id: &str,
    provider: &str,
    user_agent: &str,
    ip_address: &str,
) -> String {
    let session_id = uuid::Uuid::new_v4().to_string();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    if let Ok(conn) = open_db() {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO user_sessions (session_id, token, user_id, provider, user_agent, ip_address, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![session_id, token, user_id, provider, user_agent.chars().take(240).collect::<String>(), ip_address.chars().take(64).collect::<String>(), now, now],
        );
    }
    session_id
}

pub fn resolve_user_session(token: &str) -> Option<String> {
    let conn = open_db().ok()?;
    let user_id: String = conn
        .query_row(
            "SELECT user_id FROM user_sessions WHERE token = ?1",
            [token],
            |r| r.get(0),
        )
        .ok()?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let _ = conn.execute(
        "UPDATE user_sessions SET last_seen_at = ?1 WHERE token = ?2 AND last_seen_at < ?3",
        rusqlite::params![now, token, now - 60],
    );
    Some(user_id)
}

pub fn list_user_sessions(user_id: &str, current_token: Option<&str>) -> Vec<UserSessionInfo> {
    let Ok(conn) = open_db() else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT session_id, token, provider, user_agent, ip_address, created_at, last_seen_at FROM user_sessions WHERE user_id = ?1 ORDER BY last_seen_at DESC",
    ) else {
        return Vec::new();
    };
    stmt.query_map([user_id], |row| {
        let tok: String = row.get(1)?;
        Ok(UserSessionInfo {
            session_id: row.get(0)?,
            provider: row.get(2)?,
            user_agent: row.get(3)?,
            ip_address: row.get(4)?,
            created_at: row.get(5)?,
            last_seen_at: row.get(6)?,
            is_current: current_token.is_some_and(|ct| ct == tok),
        })
    })
    .map(|rows| rows.flatten().collect())
    .unwrap_or_default()
}

pub fn delete_user_session_by_id(user_id: &str, session_id: &str) -> Result<bool, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let tok: Option<String> = conn
        .query_row(
            "SELECT token FROM user_sessions WHERE user_id = ?1 AND session_id = ?2",
            rusqlite::params![user_id, session_id],
            |r| r.get(0),
        )
        .ok();
    if let Some(ref t) = tok {
        let _ = conn.execute(
            "UPDATE oidc_sessions SET revoked = 1 WHERE session_id = ?1",
            [t],
        );
    }
    let n = conn
        .execute(
            "DELETE FROM user_sessions WHERE user_id = ?1 AND session_id = ?2",
            rusqlite::params![user_id, session_id],
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(n > 0)
}

pub fn delete_user_session_by_token(token: &str) {
    if let Ok(conn) = open_db() {
        let _ = conn.execute("DELETE FROM user_sessions WHERE token = ?1", [token]);
    }
}

pub fn delete_other_user_sessions(
    user_id: &str,
    keep_token: Option<&str>,
) -> Result<usize, std::io::Error> {
    let conn = open_db().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let n = match keep_token {
        Some(kt) => {
            let _ = conn.execute(
                "UPDATE oidc_sessions SET revoked = 1 WHERE user_id = ?1 AND session_id != ?2",
                rusqlite::params![user_id, kt],
            );
            conn.execute(
                "DELETE FROM user_sessions WHERE user_id = ?1 AND token != ?2",
                rusqlite::params![user_id, kt],
            )
        }
        None => {
            let _ = conn.execute(
                "UPDATE oidc_sessions SET revoked = 1 WHERE user_id = ?1",
                [user_id],
            );
            conn.execute("DELETE FROM user_sessions WHERE user_id = ?1", [user_id])
        }
    }
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Recipe;

    #[test]
    fn test_save_and_read_recipe() {
        let _ = std::fs::create_dir_all("data");

        db_init(
            "$2b$12$xeIhvWgV.yZ2FMHbwZL39.WZSDZWSKIokohV5S7aIwR.spHXuW72G",
            "admin@example.com",
        )
        .unwrap();

        let admin_id = find_user_by_email("admin@example.com").unwrap().id;

        let test_id = "test-recipe-123";
        let recipe = Recipe {
            id: test_id.to_string(),
            title: "Test Recipe".to_string(),
            description: Some("Test description".to_string()),
            image: None,
            source_url: None,
            tags: vec!["test".to_string()],
            servings: Some(4),
            prep_time: None,
            cook_time: None,
            ingredients: vec!["Ingredient 1".to_string()],
            markdown: "## Directions\n1. Do something".to_string(),
            html: None,
            combustion_csv: None,
            video_url: None,
            favorite: false,
            owner_id: admin_id,
            is_public: true,
            owner_email: None,
            ..Default::default()
        };

        save_recipe(&recipe).unwrap();

        let read = read_recipe(test_id).unwrap();
        assert_eq!(read.title, "Test Recipe");
        assert_eq!(read.tags, vec!["test".to_string()]);
        assert_eq!(read.favorite, false);
        assert_eq!(read.is_public, true);
        assert!(!read.structured_ingredients.is_empty());
        assert_eq!(read.structured_ingredients[0].raw_text, "Ingredient 1");
        assert!(!read.steps.is_empty());

        delete_recipe(test_id).unwrap();
        assert!(read_recipe(test_id).is_none());
    }

    #[test]
    fn test_crlf_bold_step_recipe_reads_multiple_steps() {
        let _ = std::fs::create_dir_all("data");
        db_init(
            "$2b$12$xeIhvWgV.yZ2FMHbwZL39.WZSDZWSKIokohV5S7aIwR.spHXuW72G",
            "admin@example.com",
        )
        .unwrap();
        let slug = "test-crlf-bold-steps-check";
        let admin_id = find_user_by_email("admin@example.com").unwrap().id;
        let recipe = Recipe {
            id: slug.to_string(),
            title: "CRLF Bold Steps".to_string(),
            description: None,
            image: None,
            source_url: None,
            tags: vec![],
            servings: None,
            prep_time: None,
            cook_time: None,
            ingredients: vec!["1 Aubergine".to_string()],
            structured_ingredients: vec![],
            steps: vec![],
            markdown: "**Step 1**\r\nPrep the veggies.\r\n\r\n**Step 2**\r\nRoast for 20 minutes.\r\n\r\n**Step 3**\r\nServe hot.".to_string(),
            combustion_csv: None,
            video_url: None,
            favorite: false,
            owner_id: admin_id,
            owner_email: Some("admin@example.com".to_string()),
            html: None,
            is_public: false,
            nutrition: None,
            desired_cook_temp_c: None,
            pull_temp_c: None,
        };
        save_recipe(&recipe).unwrap();
        let loaded = read_recipe(slug).expect("recipe should load");
        assert_eq!(loaded.steps.len(), 3);
        assert_eq!(loaded.steps[0].instruction, "Prep the veggies.");
        assert_eq!(loaded.steps[1].instruction, "Roast for 20 minutes.");
        assert_eq!(loaded.steps[2].instruction, "Serve hot.");
        let _ = delete_recipe(slug);
    }

    #[test]
    fn test_normalization_with_headers_and_steps() {
        let _ = std::fs::create_dir_all("data");
        db_init(
            "$2b$12$xeIhvWgV.yZ2FMHbwZL39.WZSDZWSKIokohV5S7aIwR.spHXuW72G",
            "admin@example.com",
        )
        .unwrap();

        let admin_id = find_user_by_email("admin@example.com").unwrap().id;
        let test_id = "test-normalized-headers";
        let recipe = Recipe {
            id: test_id.to_string(),
            title: "Header Recipe".to_string(),
            description: Some("Description".to_string()),
            image: None,
            source_url: None,
            tags: vec!["baking".to_string(), "bread".to_string()],
            servings: Some(2),
            prep_time: Some("15m".to_string()),
            cook_time: Some("30m".to_string()),
            ingredients: vec![
                "## Dough".to_string(),
                "500g bread flour".to_string(),
                "350g water".to_string(),
                "## Topping:".to_string(),
                "2 tbsp sesame seeds".to_string(),
            ],
            markdown: "1. Mix dough ingredients together.\n2. Bulk ferment for 4 hours.\n\n3. Shape and bake at 450°F.".to_string(),
            owner_id: admin_id,
            is_public: true,
            ..Default::default()
        };

        save_recipe(&recipe).unwrap();

        let read = read_recipe(test_id).unwrap();
        assert_eq!(read.structured_ingredients.len(), 5);
        assert!(read.structured_ingredients[0].is_header);
        assert_eq!(read.structured_ingredients[0].name, "Dough");
        assert!(!read.structured_ingredients[1].is_header);
        assert_eq!(read.structured_ingredients[1].amount, Some(500.0));
        assert_eq!(read.structured_ingredients[1].unit.as_deref(), Some("g"));
        assert_eq!(read.structured_ingredients[1].name, "bread flour");
        assert!(read.structured_ingredients[3].is_header);
        assert_eq!(read.structured_ingredients[3].name, "Topping");
        assert_eq!(read.structured_ingredients[4].amount, Some(2.0));
        assert_eq!(read.structured_ingredients[4].unit.as_deref(), Some("tbsp"));

        assert_eq!(read.steps.len(), 3);
        assert_eq!(read.steps[0].instruction, "Mix dough ingredients together.");
        assert_eq!(read.steps[1].instruction, "Bulk ferment for 4 hours.");
        assert_eq!(read.steps[2].instruction, "Shape and bake at 450°F.");

        assert_eq!(read.tags, vec!["baking".to_string(), "bread".to_string()]);

        delete_recipe(test_id).unwrap();
    }

    #[test]
    fn test_list_spices() {
        let _ = std::fs::create_dir_all("data");
        db_init(
            "$2b$12$xeIhvWgV.yZ2FMHbwZL39.WZSDZWSKIokohV5S7aIwR.spHXuW72G",
            "admin@example.com",
        )
        .unwrap();

        let spices = list_spices();
        assert!(!spices.is_empty());
        assert!(spices.contains(&"salt".to_string()));
        assert!(spices.contains(&"pepper".to_string()));
    }

    #[test]
    fn test_per_user_favorites() {
        let _ = std::fs::create_dir_all("data");
        db_init(
            "$2b$12$xeIhvWgV.yZ2FMHbwZL39.WZSDZWSKIokohV5S7aIwR.spHXuW72G",
            "admin@example.com",
        )
        .unwrap();

        let user1_id = "user1-id";
        let user2_id = "user2-id";
        let recipe_id = "fav-recipe-id";

        let conn = open_db().unwrap();
        let _ = conn.execute(
            "DELETE FROM user_favorites WHERE recipe_id = ?1",
            [recipe_id],
        );
        let _ = conn.execute("DELETE FROM recipes WHERE id = ?1", [recipe_id]);
        let _ = conn.execute(
            "DELETE FROM users WHERE id = ?1 OR id = ?2",
            [user1_id, user2_id],
        );

        // Insert mock users
        conn.execute(
            "INSERT INTO users (id, email, password_hash) VALUES (?1, 'u1@ex.com', 'hash')",
            [user1_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO users (id, email, password_hash) VALUES (?1, 'u2@ex.com', 'hash')",
            [user2_id],
        )
        .unwrap();
        // Insert mock recipe
        conn.execute(
            "INSERT INTO recipes (id, title, markdown, owner_id) VALUES (?1, 'Title', 'MD', ?2)",
            [recipe_id, user1_id],
        )
        .unwrap();

        assert_eq!(is_recipe_favorite(user1_id, recipe_id), false);
        assert_eq!(is_recipe_favorite(user2_id, recipe_id), false);

        let state = toggle_recipe_favorite(user1_id, recipe_id).unwrap();
        assert_eq!(state, true);
        assert_eq!(is_recipe_favorite(user1_id, recipe_id), true);
        assert_eq!(is_recipe_favorite(user2_id, recipe_id), false);

        let state = toggle_recipe_favorite(user1_id, recipe_id).unwrap();
        assert_eq!(state, false);
        assert_eq!(is_recipe_favorite(user1_id, recipe_id), false);

        // Cleanup
        let _ = conn.execute(
            "DELETE FROM user_favorites WHERE recipe_id = ?1",
            [recipe_id],
        );
        let _ = conn.execute("DELETE FROM recipes WHERE id = ?1", [recipe_id]);
        let _ = conn.execute(
            "DELETE FROM users WHERE id = ?1 OR id = ?2",
            [user1_id, user2_id],
        );
    }

    #[test]
    fn test_admin_user_management() {
        let _ = std::fs::create_dir_all("data");
        db_init(
            "$2b$12$xeIhvWgV.yZ2FMHbwZL39.WZSDZWSKIokohV5S7aIwR.spHXuW72G",
            "admin@example.com",
        )
        .unwrap();

        let test_user_id = "test-mgr-user";
        let test_recipe_id = "test-mgr-recipe";

        let conn = open_db().unwrap();
        let _ = conn.execute(
            "DELETE FROM user_favorites WHERE user_id = ?1",
            [test_user_id],
        );
        let _ = conn.execute("DELETE FROM meal_plans WHERE user_id = ?1", [test_user_id]);
        let _ = conn.execute("DELETE FROM recipes WHERE id = ?1", [test_recipe_id]);
        let _ = conn.execute("DELETE FROM users WHERE id = ?1", [test_user_id]);

        conn.execute(
            "INSERT INTO users (id, email, password_hash) VALUES (?1, 'mgr@test.com', 'hash')",
            [test_user_id],
        )
        .unwrap();
        conn.execute("INSERT INTO recipes (id, title, markdown, owner_id) VALUES (?1, 'Mgr Title', 'MD', ?2)", [test_recipe_id, test_user_id]).unwrap();
        conn.execute(
            "INSERT INTO meal_plans (user_id, recipe_id, checked) VALUES (?1, ?2, 0)",
            [test_user_id, test_recipe_id],
        )
        .unwrap();

        let users = list_users();
        assert!(users.iter().any(|u| u.id == test_user_id));

        // Verify password reset works
        update_user_password(test_user_id, "new-hash").unwrap();
        let updated_user = find_user_by_id(test_user_id).unwrap();
        assert_eq!(updated_user.password_hash, "new-hash");

        delete_user(test_user_id).unwrap();

        let users_after = list_users();
        assert!(!users_after.iter().any(|u| u.id == test_user_id));

        let recipe_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM recipes WHERE id = ?1",
                [test_recipe_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(recipe_count, 0);

        let meal_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM meal_plans WHERE user_id = ?1",
                [test_user_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(meal_count, 0);
    }

    #[test]
    fn test_settings_audit_log_backups_zip_and_thumb_validation() {
        db_init("", "admin@example.com").unwrap();

        // Settings CRUD
        set_setting("cov_test_key", "cov_value").unwrap();
        assert_eq!(get_setting("cov_test_key").as_deref(), Some("cov_value"));
        delete_setting("cov_test_key").unwrap();
        assert!(get_setting("cov_test_key").is_none());

        // Audit log append & list
        append_audit_log(
            Some("u1"),
            Some("admin@example.com"),
            "cov.action",
            Some("detail text"),
        )
        .unwrap();
        let logs = list_audit_logs(20);
        assert!(logs.iter().any(|l| l.action == "cov.action"));

        // System stats
        let stats = get_system_stats();
        assert!(!stats.sqlite_version.is_empty());

        // Backup path traversal rejections
        assert!(resolve_db_backup_path("../etc/passwd").is_err());
        assert!(resolve_db_backup_path("bad/name.db").is_err());
        assert!(delete_db_backup("../evil.db").is_err());
        assert!(delete_db_backup("not_a_db.txt").is_err());

        // Create, list, resolve, delete backup
        let info = create_db_backup().unwrap();
        assert!(info.filename.ends_with(".db"));
        assert!(resolve_db_backup_path(&info.filename).is_ok());
        assert!(
            list_db_backups()
                .iter()
                .any(|b| b.filename == info.filename)
        );
        assert!(delete_db_backup(&info.filename).unwrap());

        // Export & re-import recipes ZIP
        let zip_bytes = export_all_recipes_zip().unwrap();
        let admin_id = list_users().into_iter().next().unwrap().id;
        let summary = import_all_recipes_zip(&zip_bytes, &admin_id).unwrap();
        assert_eq!(summary.failed, 0);

        // Thumbnail path traversal & missing file
        assert!(generate_or_get_thumbnail("../secret.png").is_err());
        assert!(generate_or_get_thumbnail("").is_err());
        assert!(generate_or_get_thumbnail("does-not-exist-12345.webp").is_err());
    }

    #[test]
    fn test_nutrition_versions_collections_aisles_and_sessions() {
        db_init("", "admin@example.com").unwrap();
        let uid = list_users().into_iter().next().unwrap().id;

        // #4 Nutrition + #12 Versioning
        let mut r = Recipe {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Version Test v1".to_string(),
            ingredients: vec!["100g flour".to_string()],
            markdown: "Mix.".to_string(),
            owner_id: uid.clone(),
            is_public: true,
            nutrition: Some(crate::models::NutritionInfo {
                calories: Some(364.0),
                protein_g: Some(10.0),
                carbs_g: Some(76.0),
                fat_g: Some(1.0),
                fiber_g: Some(3.0),
                sugar_g: Some(0.5),
                sodium_mg: Some(2.0),
                ..Default::default()
            }),
            ..Default::default()
        };
        save_recipe(&r).unwrap();
        let loaded = read_recipe(&r.id).unwrap();
        assert_eq!(loaded.nutrition.as_ref().unwrap().calories, Some(364.0));

        r.title = "Version Test v2".to_string();
        save_recipe(&r).unwrap();
        let versions = list_recipe_versions(&r.id);
        assert!(!versions.is_empty());
        assert_eq!(versions[0].title, "Version Test v1");

        let restored = restore_recipe_version(&r.id, versions[0].id).unwrap();
        assert_eq!(restored.title, "Version Test v1");

        // #6 Collections
        let col = create_collection(&uid, "Weeknight Dinners", "Fast meals", false).unwrap();
        assert!(add_recipe_to_collection(&uid, &col.id, &r.id).unwrap());
        let cols = list_collections_for_user(&uid);
        assert!(
            cols.iter()
                .any(|c| c.id == col.id && c.recipe_ids.contains(&r.id))
        );
        assert!(remove_recipe_from_collection(&uid, &col.id, &r.id).unwrap());
        assert!(delete_collection(&uid, &col.id).unwrap());
        let _ = delete_recipe(&r.id);

        // #7 Aisle prefs
        let prefs = UserAislePrefs {
            aisle_order: vec!["Produce".to_string(), "Bakery".to_string()],
            ingredient_overrides: [("oat milk".to_string(), "Dairy & Eggs".to_string())]
                .into_iter()
                .collect(),
        };
        save_user_aisle_prefs(&uid, &prefs).unwrap();
        let loaded_prefs = get_user_aisle_prefs(&uid);
        assert_eq!(loaded_prefs.aisle_order, prefs.aisle_order);
        assert_eq!(
            loaded_prefs
                .ingredient_overrides
                .get("oat milk")
                .map(String::as_str),
            Some("Dairy & Eggs")
        );

        // #8 Sessions
        let t1 = format!("sess_{}", uuid::Uuid::new_v4());
        let t2 = format!("sess_{}", uuid::Uuid::new_v4());
        let sid1 = create_user_session(&t1, &uid, "local", "Browser A", "1.2.3.4");
        let _sid2 = create_user_session(&t2, &uid, "local", "Browser B", "5.6.7.8");
        assert_eq!(resolve_session_user_id(&t1).as_deref(), Some(uid.as_str()));
        let list = list_user_sessions(&uid, Some(&t1));
        assert!(list.iter().any(|s| s.session_id == sid1 && s.is_current));
        let removed = delete_other_user_sessions(&uid, Some(&t1)).unwrap();
        assert!(removed >= 1);
        assert!(delete_user_session_by_id(&uid, &sid1).unwrap());
        assert!(resolve_session_user_id(&t1).is_none());
    }

    #[test]
    fn test_aisle_classification_duration_and_auto_cook_log_preservation() {
        db_init("", "admin@example.com").unwrap();
        let admin = find_user_by_email("admin@example.com").unwrap();

        // Aisle local classifier
        assert!(is_categorized_locally_for_aisle("chicken breast"));
        assert!(is_categorized_locally_for_aisle("extra virgin olive oil"));
        assert!(is_categorized_locally_for_aisle("sourdough bread"));
        assert!(!is_categorized_locally_for_aisle("za'atar blend"));
        assert!(!is_categorized_locally_for_aisle("miso"));

        // Duration parser & objective tags
        assert_eq!(parse_simple_duration_mins("15 mins"), Some(15));
        assert_eq!(parse_simple_duration_mins("1 hr 20 min"), Some(80));
        assert_eq!(parse_simple_duration_mins("2h"), Some(120));
        assert_eq!(parse_simple_duration_mins(""), None);

        let r = crate::models::Recipe {
            id: "storage-cov-test".to_string(),
            title: "Quick Beef Stir Fry".to_string(),
            prep_time: Some("10m".to_string()),
            cook_time: Some("15m".to_string()),
            owner_id: admin.id.clone(),
            is_public: true,
            nutrition: Some(crate::models::NutritionInfo {
                calories: Some(450.0),
                protein_g: Some(32.0),
                carbs_g: Some(15.0),
                ..Default::default()
            }),
            ..Default::default()
        };
        save_recipe(&r).unwrap();
        let tags = compute_local_objective_tags(&r);
        assert!(tags.contains(&"quick".to_string()));
        assert!(tags.contains(&"high-protein".to_string()));
        assert!(tags.contains(&"low-carb".to_string()));

        // Auto cook log removal preserves rated or probe-attached logs
        let plain = add_cook_log(&r.id, &admin.id, None, "Marked as made from meal plan").unwrap();
        let removed = remove_recent_auto_cook_log(&r.id, &admin.id, 12 * 3600).unwrap();
        assert_eq!(removed, 1);
        assert!(
            !list_cook_logs(&r.id, &admin.id)
                .iter()
                .any(|l| l.id == plain.id)
        );

        let rated =
            add_cook_log(&r.id, &admin.id, Some(5), "Marked as made from meal plan").unwrap();
        let removed_rated = remove_recent_auto_cook_log(&r.id, &admin.id, 12 * 3600).unwrap();
        assert_eq!(removed_rated, 0);
        assert!(
            list_cook_logs(&r.id, &admin.id)
                .iter()
                .any(|l| l.id == rated.id)
        );
        let _ = delete_cook_log(&rated.id, &admin.id);
    }

    #[test]
    fn test_recalculate_all_nutrition_overwrites_existing_and_job_log_prune() {
        db_init("", "admin@example.com").unwrap();
        let admin = find_user_by_email("admin@example.com").unwrap();

        let r = crate::models::Recipe {
            id: "recalc-nut-cov".to_string(),
            title: "Simple Flour Dough".to_string(),
            servings: Some(4),
            ingredients: vec!["400 g/14oz plain flour".to_string()],
            owner_id: admin.id,
            is_public: true,
            nutrition: Some(crate::models::NutritionInfo {
                calories: Some(99999.0),
                source: Some("local".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        };
        save_recipe(&r).unwrap();

        let res = recalculate_all_recipe_nutrition().unwrap();
        assert!(res.estimated_local >= 1);
        let after = read_recipe(&r.id).unwrap();
        let cal = after.nutrition.and_then(|n| n.calories).unwrap();
        assert!(
            cal < 1000.0,
            "expected recalculated calories < 1000, got {cal}"
        );

        // Prune job logs trims rows beyond keep_per_job
        for i in 0..15 {
            append_job_log(&NewJobLog {
                job_id: "cov_prune_test",
                started_at: i,
                finished_at: i + 1,
                duration_ms: 10,
                status: "ok",
                trigger: "test",
                summary: "ok",
                details: None,
            })
            .unwrap();
        }
        let pruned = prune_all_job_logs(10).unwrap();
        assert_eq!(pruned, 5);
        assert_eq!(list_job_logs("cov_prune_test", 50).len(), 10);
        let _ = clear_job_logs("cov_prune_test");
    }

    #[test]
    fn test_deleted_private_recipe_is_not_resurrected_from_md_bak() {
        let _ = db_init("", "admin@example.com");
        let admin = find_user_by_email("admin@example.com").unwrap();
        let id = format!("test-private-del-{}", uuid::Uuid::new_v4());
        let dir = get_recipes_dir();
        let _ = std::fs::create_dir_all(&dir);
        let md_path = dir.join(format!("{id}.md"));
        let bak_path = dir.join(format!("{id}.md.bak"));
        let md_body = "# Secret Recipe\n\n## Ingredients\n- 1 tsp salt\n\n## Method\n1. Mix.\n";

        // 1. Even if a `.md.bak` exists on disk after deletion, `db_init()` must NOT resurrect it as public.
        std::fs::write(&bak_path, md_body).unwrap();
        let _ = db_init("", "admin@example.com");
        assert!(
            read_recipe(&id).is_none(),
            "db_init must not resurrect a deleted recipe from .md.bak"
        );

        // 2. Saving a private recipe with leftover `.md`/`.md.bak` files and deleting it removes all of them.
        std::fs::write(&md_path, md_body).unwrap();
        let recipe = Recipe {
            id: id.clone(),
            title: "Secret Recipe".to_string(),
            owner_id: admin.id.clone(),
            is_public: false,
            ..Default::default()
        };
        save_recipe(&recipe).unwrap();
        assert!(!read_recipe(&id).unwrap().is_public);

        delete_recipe(&id).unwrap();
        assert!(read_recipe(&id).is_none());
        assert!(!md_path.exists());
        assert!(!bak_path.exists());

        let _ = db_init("", "admin@example.com");
        assert!(
            read_recipe(&id).is_none(),
            "deleted private recipe must remain deleted after db_init"
        );
    }

    #[test]
    fn test_preferences_linked_accounts_and_export_user_data() {
        let _ = db_init("", "admin@example.com");
        let uid = format!("cov-user-{}", uuid::Uuid::new_v4().as_simple());
        let email = format!("{uid}@example.com");
        save_user(&crate::models::User {
            id: uid.clone(),
            email: email.clone(),
            password_hash: "hash".to_string(),
            created_at: "".to_string(),
            is_admin: false,
        })
        .unwrap();

        let prefs = UserPreferences {
            default_unit: "METRIC".to_string(),
            default_temp: "F".to_string(),
            default_recipe_public: false,
            auto_wakelock_cook: true,
            auto_bakers_mode: true,
            timer_sound: false,
            shopping_group_by_aisle: false,
            excluded_pantry: "  salt, pepper  ".to_string(),
            allergens: "  dairy ".to_string(),
            week_starts_on: "Sunday".to_string(),
            default_sort: "least-recent".to_string(),
            default_filter_tab: "favorites".to_string(),
            show_featured_hero: false,
            email_notifications: true,
            hidden_sections: " nutrition ".to_string(),
            section_order: " notes,ingredients ".to_string(),
            mobile_nav_items: " home,plan ".to_string(),
        };
        let saved = save_user_preferences(&uid, &prefs).unwrap();
        assert_eq!(saved.default_unit, "metric");
        assert_eq!(saved.default_temp, "f");
        assert_eq!(saved.week_starts_on, "sunday");
        assert_eq!(saved.default_sort, "least-recent");
        assert_eq!(saved.default_filter_tab, "favorites");
        assert_eq!(saved.excluded_pantry, "salt, pepper");
        assert_eq!(saved.allergens, "dairy");
        assert!(!saved.default_recipe_public);
        assert!(saved.auto_bakers_mode);

        let loaded = get_user_preferences(&uid);
        assert_eq!(loaded.default_unit, "metric");
        assert_eq!(loaded.allergens, "dairy");

        // Linked accounts
        let prov_id = format!("oidc-{}", uuid::Uuid::new_v4().as_simple());
        link_account(&uid, "oidc", &prov_id, &email).unwrap();
        let linked = list_linked_accounts(&uid);
        assert_eq!(linked.len(), 1);
        assert_eq!(linked[0].provider, "oidc");
        assert_eq!(
            find_user_by_linked_account("oidc", &prov_id).unwrap().id,
            uid
        );

        // Cook log made_at update & export user data
        let rid = format!("cov-exp-{}", uuid::Uuid::new_v4().as_simple());
        save_recipe(&Recipe {
            id: rid.clone(),
            title: "Exported Soup".to_string(),
            owner_id: uid.clone(),
            is_public: false,
            ..Default::default()
        })
        .unwrap();
        let log = add_cook_log(&rid, &uid, Some(4), "Initial note").unwrap();
        let orig_ts = log.made_at;
        let backdated = orig_ts - 3 * 86_400;
        assert_eq!(
            update_cook_log(
                &log.id,
                &uid,
                &CookLogUpdate {
                    rating: Some(5),
                    note: "Backdated".to_string(),
                    made_at: Some(backdated),
                    ..Default::default()
                },
            )
            .unwrap(),
            1
        );
        let logs = list_cook_logs(&rid, &uid);
        assert_eq!(logs[0].made_at, backdated);
        assert_eq!(logs[0].rating, Some(5));
        assert_eq!(logs[0].note, "Backdated");

        // Updating without made_at preserves existing made_at
        assert_eq!(
            update_cook_log(
                &log.id,
                &uid,
                &CookLogUpdate {
                    rating: Some(4),
                    note: "Keep date".to_string(),
                    ..Default::default()
                },
            )
            .unwrap(),
            1
        );
        assert_eq!(list_cook_logs(&rid, &uid)[0].made_at, backdated);

        // Updating and clearing pull_temp_c, cook_source, and cook_temp_c
        let probe_log = add_cook_log_with_meta(
            &rid,
            &uid,
            Some(5),
            "Probe cook",
            &CookLogMeta {
                combustion_csv: None,
                cook_duration_sec: Some(3600),
                rest_duration_sec: Some(480),
                pull_temp_c: Some(59.9),
                peak_temp_c: Some(65.4),
                carryover_c: Some(5.5),
                cook_source: Some("Air Fryer".to_string()),
                cook_temp_c: Some(190.0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(probe_log.cook_source.as_deref(), Some("Air Fryer"));
        assert_eq!(probe_log.cook_temp_c, Some(190.0));

        assert_eq!(
            update_cook_log(
                &probe_log.id,
                &uid,
                &CookLogUpdate {
                    rating: Some(5),
                    note: "Probe cook".to_string(),
                    pull_temp_c: Some(Some(51.0)),
                    cook_source: Some(Some("Convection Oven".to_string())),
                    cook_temp_c: Some(Some(200.0)),
                    ..Default::default()
                },
            )
            .unwrap(),
            1
        );
        let updated_probe = list_cook_logs(&rid, &uid)
            .into_iter()
            .find(|e| e.id == probe_log.id)
            .unwrap();
        assert_eq!(updated_probe.pull_temp_c, Some(51.0));
        assert_eq!(updated_probe.carryover_c, Some(14.4));
        assert_eq!(
            updated_probe.cook_source.as_deref(),
            Some("Convection Oven")
        );
        assert_eq!(updated_probe.cook_temp_c, Some(200.0));

        assert_eq!(
            update_cook_log(
                &probe_log.id,
                &uid,
                &CookLogUpdate {
                    rating: Some(5),
                    note: "Probe cook".to_string(),
                    pull_temp_c: Some(None),
                    cook_source: Some(None),
                    cook_temp_c: Some(None),
                    ..Default::default()
                },
            )
            .unwrap(),
            1
        );
        let cleared_probe = list_cook_logs(&rid, &uid)
            .into_iter()
            .find(|e| e.id == probe_log.id)
            .unwrap();
        assert_eq!(cleared_probe.pull_temp_c, None);
        assert_eq!(cleared_probe.carryover_c, None);
        assert_eq!(cleared_probe.cook_source, None);
        assert_eq!(cleared_probe.cook_temp_c, None);

        let exported = export_user_data(&uid).unwrap();
        assert_eq!(exported.user_id, uid);
        assert_eq!(exported.email.as_deref(), Some(email.as_str()));
        assert!(exported.recipes.iter().any(|r| r.id == rid));
        assert!(exported.cook_logs.iter().any(|c| c.id == log.id));
        assert_eq!(exported.preferences.default_unit, "metric");

        // API tokens, OAuth grants, recipe shares, and OIDC session revocation
        let (tok, _raw) = create_user_api_token(&uid, "cov-token").unwrap();
        assert!(list_user_api_tokens(&uid).iter().any(|t| t.id == tok.id));
        let _ = list_oauth_grants_for_user(&uid);
        assert!(list_recipe_shares(&rid).is_empty());

        let _oidc_sess = create_oidc_session(&uid, Some(&prov_id), Some("sid-123"));
        assert!(revoke_oidc_sessions(Some(&prov_id), Some("sid-123")) >= 1);

        let _ = delete_recipe(&rid);
        let _ = delete_user(&uid);
    }

    #[test]
    fn test_household_lifecycle_and_invites() {
        let _ = db_init("", "admin@example.com");
        let owner_id = format!("hh-owner-{}", uuid::Uuid::new_v4().as_simple());
        let member_id = format!("hh-mem-{}", uuid::Uuid::new_v4().as_simple());
        let owner_email = format!("{owner_id}@example.com");
        let member_email = format!("{member_id}@example.com");
        for (id, email) in [(&owner_id, &owner_email), (&member_id, &member_email)] {
            save_user(&crate::models::User {
                id: id.clone(),
                email: email.clone(),
                password_hash: "hash".to_string(),
                created_at: "".to_string(),
                is_admin: false,
            })
            .unwrap();
        }

        let hh = create_household(&owner_id, "Test Home").unwrap();
        assert_eq!(hh.name, "Test Home");
        assert!(join_household_by_code(&member_id, "INVALID-CODE-999").is_err());

        // Email invite -> list pending -> decline -> re-invite -> accept
        assert!(create_household_invite_by_email(&owner_id, "").is_err());
        assert!(create_household_invite_by_email(&owner_id, "nobody@example.com").is_err());
        let (_hh2, inv1) = create_household_invite_by_email(&owner_id, &member_email).unwrap();
        let pending = list_pending_household_invites(&member_id);
        assert!(pending.iter().any(|i| i.id == inv1));
        decline_household_invite(&member_id, &inv1).unwrap();
        assert!(decline_household_invite(&member_id, &inv1).is_err());

        let (_hh3, inv2) = create_household_invite_by_email(&owner_id, &member_email).unwrap();
        let joined = accept_household_invite(&member_id, &inv2).unwrap();
        assert_eq!(joined.id, hh.id);

        // Non-owner cannot invite or remove other members
        assert!(create_household_invite_by_email(&member_id, &owner_email).is_err());
        assert!(remove_household_member(&member_id, &owner_id).is_err());

        // Owner removes member, member re-joins by code, then leaves
        let after_rm = remove_household_member(&owner_id, &member_id).unwrap();
        assert!(after_rm.is_some());
        assert!(remove_household_member(&owner_id, &member_id).is_err());

        let rejoined = join_household_by_code(&member_id, &hh.invite_code).unwrap();
        assert_eq!(rejoined.id, hh.id);
        leave_household(&member_id).unwrap();
        leave_household(&owner_id).unwrap();

        let _ = delete_user(&member_id);
        let _ = delete_user(&owner_id);
    }

    #[test]
    fn test_restore_db_backup_validation_errors() {
        let _ = db_init("", "admin@example.com");
        assert!(restore_db_backup("not-a-db.txt").is_err());
        assert!(restore_db_backup("../evil.db").is_err());
        assert!(restore_db_backup("definitely-missing-backup-99999.db").is_err());

        // Create a corrupt .db file in backups dir and verify validation rejects it
        let bad_name = format!("corrupt-test-{}.db", uuid::Uuid::new_v4().as_simple());
        let bad_path = backups_dir().join(&bad_name);
        let _ = std::fs::create_dir_all(backups_dir());
        std::fs::write(&bad_path, b"not a valid sqlite file").unwrap();
        let res = restore_db_backup(&bad_name);
        let _ = std::fs::remove_file(&bad_path);
        assert!(res.is_err());
    }

    #[test]
    fn test_cleanup_orphaned_uploads_preserves_cook_log_csv() {
        let _ = db_init("", "admin@example.com");
        let admin = find_user_by_email("admin@example.com").unwrap();
        let recipe_id = format!("cook-csv-test-{}", uuid::Uuid::new_v4().as_simple());
        let recipe = crate::models::Recipe {
            id: recipe_id.clone(),
            title: "Cook CSV Preservation Test".to_string(),
            owner_id: admin.id.clone(),
            combustion_csv: None,
            ..Default::default()
        };
        save_recipe(&recipe).unwrap();

        let cook_csv = format!("cook-{}.csv", uuid::Uuid::new_v4().as_simple());
        let orphan_csv = format!("orphan-{}.csv", uuid::Uuid::new_v4().as_simple());
        let cook_photo = format!("cook-photo-{}.png", uuid::Uuid::new_v4().as_simple());
        let uploads_dir = std::path::Path::new("data/uploads");
        let _ = std::fs::create_dir_all(uploads_dir);
        let cook_path = uploads_dir.join(&cook_csv);
        let orphan_path = uploads_dir.join(&orphan_csv);
        let photo_path = uploads_dir.join(&cook_photo);
        std::fs::write(&cook_path, "Timestamp,VirtualCoreTemperature\n0,20\n").unwrap();
        std::fs::write(&orphan_path, "Timestamp,VirtualCoreTemperature\n0,20\n").unwrap();
        std::fs::write(&photo_path, [0x89, b'P', b'N', b'G']).unwrap();

        let entry = add_cook_log_with_meta(
            &recipe_id,
            &admin.id,
            Some(5),
            "test cook log",
            &CookLogMeta {
                combustion_csv: Some(format!("uploads/{cook_csv}")),
                cook_photo: Some(format!("uploads/{cook_photo}")),
                outcome: Some("Best Yet".to_string()),
                cut_weight: Some("1.8 kg".to_string()),
                fuel_setup: Some("Oak + Hickory".to_string()),
                cook_duration_sec: Some(5400),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(entry.outcome.as_deref(), Some("Best Yet"));
        assert_eq!(entry.cut_weight.as_deref(), Some("1.8 kg"));
        assert_eq!(entry.fuel_setup.as_deref(), Some("Oak + Hickory"));
        assert_eq!(entry.cook_duration_sec, Some(5400));

        let res = cleanup_orphaned_uploads().unwrap();
        assert!(res.removed_uploads >= 1);
        assert!(cook_path.exists(), "cook-log CSV must be preserved");
        assert!(photo_path.exists(), "cook-log photo must be preserved");
        assert!(!orphan_path.exists(), "unreferenced CSV must be removed");

        let _ = std::fs::remove_file(&cook_path);
        let _ = std::fs::remove_file(&photo_path);
        let _ = delete_cook_log(&entry.id, &admin.id);
        let _ = delete_recipe(&recipe_id);
    }

    #[test]
    fn test_recipe_cook_and_pull_temps_persistence_and_version_restore() {
        let _ = db_init("", "admin@example.com");
        let admin = find_user_by_email("admin@example.com").unwrap();
        let recipe_id = format!("temp-test-{}", uuid::Uuid::new_v4().as_simple());
        let recipe = crate::models::Recipe {
            id: recipe_id.clone(),
            title: "Lamb Roast Temps".to_string(),
            owner_id: admin.id.clone(),
            is_public: true,
            desired_cook_temp_c: Some(60.0),
            pull_temp_c: Some(51.0),
            ..Default::default()
        };
        save_recipe(&recipe).unwrap();

        let loaded = read_recipe(&recipe_id).unwrap();
        assert_eq!(loaded.desired_cook_temp_c, Some(60.0));
        assert_eq!(loaded.pull_temp_c, Some(51.0));

        let listed = list_recipes_for_user(Some(&admin.id));
        let found = listed.iter().find(|r| r.id == recipe_id).unwrap();
        assert_eq!(found.desired_cook_temp_c, Some(60.0));
        assert_eq!(found.pull_temp_c, Some(51.0));

        // Overwrite with cleared temps (creates a version snapshot of the 60/51 version)
        let mut updated = loaded.clone();
        updated.desired_cook_temp_c = None;
        updated.pull_temp_c = None;
        save_recipe(&updated).unwrap();

        let cleared = read_recipe(&recipe_id).unwrap();
        assert_eq!(cleared.desired_cook_temp_c, None);
        assert_eq!(cleared.pull_temp_c, None);

        // Restore the previous version and confirm temps come back
        let versions = list_recipe_versions(&recipe_id);
        assert!(!versions.is_empty());
        let restored = restore_recipe_version(&recipe_id, versions[0].id).unwrap();
        assert_eq!(restored.desired_cook_temp_c, Some(60.0));
        assert_eq!(restored.pull_temp_c, Some(51.0));

        let reloaded = read_recipe(&recipe_id).unwrap();
        assert_eq!(reloaded.desired_cook_temp_c, Some(60.0));
        assert_eq!(reloaded.pull_temp_c, Some(51.0));

        let _ = delete_recipe(&recipe_id);
    }
}
