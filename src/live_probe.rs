use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

const MAX_READINGS_PER_PROBE: usize = 3600;
const JOURNAL_FLUSH_INTERVAL_SECS: u64 = 2;
pub const MAX_PROBES_PER_SCOPE: usize = 10;
pub const MAX_PROBES_GLOBAL: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveProbeReading {
    pub probe_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipe_id: Option<String>,
    pub core_c: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ambient_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery_ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prediction_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prediction_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prediction_setpoint_c: Option<f64>,
    #[serde(default)]
    pub timestamp_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveProbeSnapshot {
    #[serde(default)]
    pub owner_scope: String,
    pub probe_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipe_id: Option<String>,
    pub latest: LiveProbeReading,
    pub readings: Vec<LiveProbeReading>,
    #[serde(default)]
    pub started_at_sec: u64,
    pub updated_at_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_updated_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LiveProbeIngestRequest {
    pub probe_id: Option<String>,
    pub recipe_id: Option<String>,
    pub core_c: Option<f64>,
    pub surface_c: Option<f64>,
    pub ambient_c: Option<f64>,
    pub target_c: Option<f64>,
    pub battery_ok: Option<bool>,
    pub prediction_seconds: Option<u32>,
    pub prediction_state: Option<String>,
    pub prediction_setpoint_c: Option<f64>,
    pub timestamp_sec: Option<f64>,
    /// Optional control action: "clear" or "archive".
    pub action: Option<String>,
    /// Optional batch of historic/catch-up readings to merge idempotently by timestamp.
    pub readings: Option<Vec<LiveProbeReading>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveProbeStateResponse {
    pub seq: u64,
    pub probes: Vec<LiveProbeSnapshot>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum JournalEntry {
    Meta {
        #[serde(default)]
        owner_scope: String,
        probe_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recipe_id: Option<String>,
        started_at_sec: u64,
        updated_at_sec: u64,
    },
    Reading {
        reading: LiveProbeReading,
        updated_at_sec: u64,
    },
}

struct PersistCursor {
    last_flushed_sec: u64,
    pending_readings: Vec<LiveProbeReading>,
    meta_dirty: bool,
    header_written: bool,
}

impl PersistCursor {
    fn new() -> Self {
        Self {
            last_flushed_sec: 0,
            pending_readings: Vec::new(),
            meta_dirty: true,
            header_written: false,
        }
    }
}

type ProbeKey = (String, String);

struct InnerState {
    seq: u64,
    probes: HashMap<ProbeKey, LiveProbeSnapshot>,
    cursors: HashMap<ProbeKey, PersistCursor>,
}

pub struct LiveProbeHub {
    inner: RwLock<InnerState>,
    notify: Arc<Notify>,
    persist_dir: Option<PathBuf>,
}

fn fnv1a_hash(input: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn sanitize_part(raw: &str) -> String {
    let mut safe = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            safe.push(ch);
        } else {
            safe.push('_');
        }
    }
    if safe.is_empty() {
        safe.push_str("default");
    }
    safe
}

fn journal_filename(owner_scope: &str, probe_id: &str) -> String {
    let safe_scope = sanitize_part(owner_scope);
    let safe_probe = sanitize_part(probe_id);
    let h = fnv1a_hash(&format!("{owner_scope}\0{probe_id}"));
    format!("{safe_scope}__{safe_probe}-{h:016x}.ndjson")
}

fn journal_path(dir: &Path, owner_scope: &str, probe_id: &str) -> PathBuf {
    dir.join(journal_filename(owner_scope, probe_id))
}

fn append_journal_entries(path: &Path, entries: &[JournalEntry]) {
    if entries.is_empty() {
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) else {
        return;
    };
    let mut buf = String::new();
    for entry in entries {
        if let Ok(line) = serde_json::to_string(entry) {
            buf.push_str(&line);
            buf.push('\n');
        }
    }
    if !buf.is_empty() {
        let _ = file.write_all(buf.as_bytes());
    }
}

fn rewrite_journal_file(path: &Path, snap: &LiveProbeSnapshot) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp_path = path.with_extension("ndjson.tmp");
    let mut buf = String::new();
    let meta = JournalEntry::Meta {
        owner_scope: snap.owner_scope.clone(),
        probe_id: snap.probe_id.clone(),
        recipe_id: snap.recipe_id.clone(),
        started_at_sec: snap.started_at_sec,
        updated_at_sec: snap.updated_at_sec,
    };
    if let Ok(line) = serde_json::to_string(&meta) {
        buf.push_str(&line);
        buf.push('\n');
    }
    for r in &snap.readings {
        let entry = JournalEntry::Reading {
            reading: r.clone(),
            updated_at_sec: snap.updated_at_sec,
        };
        if let Ok(line) = serde_json::to_string(&entry) {
            buf.push_str(&line);
            buf.push('\n');
        }
    }
    if fs::write(&tmp_path, buf.as_bytes()).is_ok() {
        let _ = fs::rename(&tmp_path, path);
    } else {
        let _ = fs::remove_file(&tmp_path);
    }
}

fn remove_journal_file(dir: &Path, owner_scope: &str, probe_id: &str) {
    let _ = fs::remove_file(journal_path(dir, owner_scope, probe_id));
}

fn normalize_probe_id(probe_id: &str) -> String {
    let trimmed = probe_id.trim();
    if trimmed.is_empty() {
        "default".to_string()
    } else {
        trimmed.to_string()
    }
}

impl LiveProbeHub {
    fn new_in_memory() -> Self {
        Self {
            inner: RwLock::new(InnerState {
                seq: 0,
                probes: HashMap::new(),
                cursors: HashMap::new(),
            }),
            notify: Arc::new(Notify::new()),
            persist_dir: None,
        }
    }

    fn with_persist_dir(dir: PathBuf) -> Self {
        Self {
            inner: RwLock::new(InnerState {
                seq: 0,
                probes: HashMap::new(),
                cursors: HashMap::new(),
            }),
            notify: Arc::new(Notify::new()),
            persist_dir: Some(dir),
        }
    }

    /// Restores any ongoing live cooks persisted in the append-only NDJSON journal
    /// directory alongside the database (called at startup after `db_init`).
    pub fn hydrate_from_disk(&self) {
        let Some(dir) = self.persist_dir.as_deref() else {
            return;
        };
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        let mut restored = Vec::new();
        for entry in rd.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("ndjson") {
                continue;
            }
            let Ok(file) = fs::File::open(&path) else {
                continue;
            };
            let mut owner_scope = String::new();
            let mut probe_id: Option<String> = None;
            let mut recipe_id: Option<String> = None;
            let mut started_at_sec: u64 = 0;
            let mut updated_at_sec: u64 = 0;
            let mut readings: Vec<LiveProbeReading> = Vec::new();

            for line in BufReader::new(file).lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<JournalEntry>(&line) {
                    Ok(JournalEntry::Meta {
                        owner_scope: os,
                        probe_id: pid,
                        recipe_id: rid,
                        started_at_sec: s,
                        updated_at_sec: u,
                    }) => {
                        if !os.is_empty() {
                            owner_scope = os;
                        }
                        probe_id = Some(pid);
                        if rid.is_some() {
                            recipe_id = rid;
                        }
                        if started_at_sec == 0 && s > 0 {
                            started_at_sec = s;
                        }
                        updated_at_sec = updated_at_sec.max(u);
                    }
                    Ok(JournalEntry::Reading {
                        reading,
                        updated_at_sec: u,
                    }) => {
                        if probe_id.is_none() {
                            probe_id = Some(reading.probe_id.clone());
                        }
                        if reading.recipe_id.is_some() {
                            recipe_id = reading.recipe_id.clone();
                        }
                        if started_at_sec == 0 && reading.timestamp_sec > 1e9 {
                            started_at_sec = reading.timestamp_sec as u64;
                        }
                        updated_at_sec = updated_at_sec.max(u);
                        readings.push(reading);
                    }
                    Err(_) => continue,
                }
            }

            // Skip legacy unscoped journal files to avoid cross-tenant leaks
            if owner_scope.trim().is_empty() {
                continue;
            }
            if readings.len() > MAX_READINGS_PER_PROBE {
                let overflow = readings.len() - MAX_READINGS_PER_PROBE;
                readings.drain(0..overflow);
            }
            let Some(latest) = readings.last().cloned() else {
                continue;
            };
            let pid = probe_id.unwrap_or_else(|| latest.probe_id.clone());
            if updated_at_sec == 0 {
                updated_at_sec = Self::now_secs();
            }
            restored.push(LiveProbeSnapshot {
                owner_scope,
                probe_id: pid,
                recipe_id,
                latest,
                readings,
                started_at_sec,
                updated_at_sec,
                last_updated_at: None,
            });
        }

        if restored.is_empty() {
            return;
        }
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        for snap in restored {
            if guard.probes.len() >= MAX_PROBES_GLOBAL {
                break;
            }
            guard.seq += 1;
            let key = (snap.owner_scope.clone(), snap.probe_id.clone());
            let updated = snap.updated_at_sec;
            guard.probes.insert(key.clone(), snap);
            guard.cursors.insert(
                key,
                PersistCursor {
                    last_flushed_sec: updated,
                    pending_readings: Vec::new(),
                    meta_dirty: false,
                    header_written: true,
                },
            );
        }
        drop(guard);
        self.notify.notify_waiters();
    }

    pub fn global() -> &'static Self {
        static HUB: OnceLock<LiveProbeHub> = OnceLock::new();
        HUB.get_or_init(|| {
            if cfg!(test) {
                Self::new_in_memory()
            } else {
                Self::with_persist_dir(crate::storage::get_data_dir().join("active_cooks"))
            }
        })
    }

    fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    fn check_insert_capacity(
        guard: &InnerState,
        owner_scope: &str,
        key: &ProbeKey,
    ) -> Result<(), String> {
        if guard.probes.contains_key(key) {
            return Ok(());
        }
        if guard.probes.len() >= MAX_PROBES_GLOBAL {
            return Err("Global live probe session limit reached".to_string());
        }
        let scope_count = guard
            .probes
            .keys()
            .filter(|(s, _)| s == owner_scope)
            .count();
        if scope_count >= MAX_PROBES_PER_SCOPE {
            return Err(format!(
                "Maximum of {MAX_PROBES_PER_SCOPE} active live probes per household reached"
            ));
        }
        Ok(())
    }

    pub fn push(&self, owner_scope: &str, mut reading: LiveProbeReading) -> Result<u64, String> {
        let now = Self::now_secs();
        reading.probe_id = normalize_probe_id(&reading.probe_id);
        let pid = reading.probe_id.clone();
        let scope = owner_scope.to_string();
        let key = (scope.clone(), pid.clone());

        let mut guard = self.inner.write().expect("live probe lock poisoned");
        Self::check_insert_capacity(&guard, &scope, &key)?;

        let seq = guard.seq + 1;
        guard.seq = seq;

        let mut drained = false;
        let mut recipe_changed = false;
        let (started_at_sec, recipe_id_snap, readings_count) = {
            if reading.timestamp_sec <= 0.0 {
                reading.timestamp_sec = now as f64;
            }
            let initial_started = if reading.timestamp_sec > 1e9 {
                reading.timestamp_sec as u64
            } else {
                now
            };
            let entry = guard
                .probes
                .entry(key.clone())
                .or_insert_with(|| LiveProbeSnapshot {
                    owner_scope: scope.clone(),
                    probe_id: pid.clone(),
                    recipe_id: reading.recipe_id.clone(),
                    latest: reading.clone(),
                    readings: Vec::new(),
                    started_at_sec: initial_started,
                    updated_at_sec: now,
                    last_updated_at: None,
                });

            if entry.started_at_sec == 0 {
                entry.started_at_sec = initial_started;
            }
            if reading.recipe_id.is_some() && reading.recipe_id != entry.recipe_id {
                entry.recipe_id = reading.recipe_id.clone();
                recipe_changed = true;
            }
            entry.latest = reading.clone();
            entry.updated_at_sec = now;
            entry.readings.push(reading.clone());
            if entry.readings.len() > MAX_READINGS_PER_PROBE {
                let overflow = entry.readings.len() - MAX_READINGS_PER_PROBE;
                entry.readings.drain(0..overflow);
                drained = true;
            }
            (
                entry.started_at_sec,
                entry.recipe_id.clone(),
                entry.readings.len(),
            )
        };

        let mut append_batch: Option<(PathBuf, Vec<JournalEntry>)> = None;
        let mut compact_snap: Option<(PathBuf, LiveProbeSnapshot)> = None;

        if let Some(dir) = self.persist_dir.as_ref() {
            let path = journal_path(dir, &scope, &pid);
            let cursor = guard
                .cursors
                .entry(key.clone())
                .or_insert_with(PersistCursor::new);
            if recipe_changed {
                cursor.meta_dirty = true;
            }
            if drained {
                cursor.pending_readings.clear();
                cursor.meta_dirty = false;
                cursor.header_written = true;
                cursor.last_flushed_sec = now;
                if let Some(snap) = guard.probes.get(&key).cloned() {
                    compact_snap = Some((path, snap));
                }
            } else {
                cursor.pending_readings.push(reading);
                let should_flush = readings_count == 1
                    || !cursor.header_written
                    || cursor.meta_dirty
                    || now.saturating_sub(cursor.last_flushed_sec) >= JOURNAL_FLUSH_INTERVAL_SECS;
                if should_flush {
                    let mut entries = Vec::with_capacity(cursor.pending_readings.len() + 1);
                    if !cursor.header_written || cursor.meta_dirty {
                        entries.push(JournalEntry::Meta {
                            owner_scope: scope.clone(),
                            probe_id: pid.clone(),
                            recipe_id: recipe_id_snap,
                            started_at_sec,
                            updated_at_sec: now,
                        });
                        cursor.header_written = true;
                        cursor.meta_dirty = false;
                    }
                    for r in cursor.pending_readings.drain(..) {
                        entries.push(JournalEntry::Reading {
                            reading: r,
                            updated_at_sec: now,
                        });
                    }
                    cursor.last_flushed_sec = now;
                    append_batch = Some((path, entries));
                }
            }
        }
        drop(guard);

        if let Some((path, snap)) = compact_snap {
            rewrite_journal_file(&path, &snap);
        } else if let Some((path, entries)) = append_batch {
            append_journal_entries(&path, &entries);
        }
        self.notify.notify_waiters();
        Ok(seq)
    }

    /// Merges a batch of readings (e.g. from Catch Up / Sync Logs) idempotently,
    /// preserving the earliest cook `started_at_sec` and compacting the NDJSON journal once.
    pub fn push_batch(
        &self,
        owner_scope: &str,
        probe_id: &str,
        mut batch: Vec<LiveProbeReading>,
    ) -> Result<u64, String> {
        if batch.is_empty() {
            return Ok(self.inner.read().expect("live probe lock poisoned").seq);
        }
        let now = Self::now_secs();
        let pid = normalize_probe_id(probe_id);
        let scope = owner_scope.to_string();
        let key = (scope.clone(), pid.clone());

        for r in &mut batch {
            if r.probe_id.trim().is_empty() {
                r.probe_id = pid.clone();
            }
            if r.timestamp_sec <= 0.0 {
                r.timestamp_sec = now as f64;
            }
        }
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        Self::check_insert_capacity(&guard, &scope, &key)?;

        guard.seq += 1;
        let seq = guard.seq;

        let earliest_batch = batch
            .iter()
            .map(|r| r.timestamp_sec)
            .filter(|t| *t > 1e9)
            .fold(f64::INFINITY, f64::min);
        let initial_started = if earliest_batch.is_finite() {
            earliest_batch as u64
        } else {
            now
        };

        let entry = guard
            .probes
            .entry(key.clone())
            .or_insert_with(|| LiveProbeSnapshot {
                owner_scope: scope.clone(),
                probe_id: pid.clone(),
                recipe_id: batch.iter().find_map(|r| r.recipe_id.clone()),
                latest: batch[0].clone(),
                readings: Vec::new(),
                started_at_sec: initial_started,
                updated_at_sec: now,
                last_updated_at: None,
            });

        if earliest_batch.is_finite()
            && (entry.started_at_sec == 0 || (earliest_batch as u64) < entry.started_at_sec)
        {
            entry.started_at_sec = earliest_batch as u64;
        }
        if let Some(rid) = batch.iter().rev().find_map(|r| r.recipe_id.clone()) {
            entry.recipe_id = Some(rid);
        }

        // Deduplicate by timestamp bucket (0.2s) so repeated Catch Up syncs are idempotent.
        for r in batch {
            let bucket = (r.timestamp_sec * 5.0).round() as i64;
            if let Some(pos) = entry
                .readings
                .iter()
                .position(|existing| (existing.timestamp_sec * 5.0).round() as i64 == bucket)
            {
                entry.readings[pos] = r;
            } else {
                entry.readings.push(r);
            }
        }
        entry
            .readings
            .sort_by(|a, b| a.timestamp_sec.total_cmp(&b.timestamp_sec));
        if entry.readings.len() > MAX_READINGS_PER_PROBE {
            let overflow = entry.readings.len() - MAX_READINGS_PER_PROBE;
            entry.readings.drain(0..overflow);
        }
        if let Some(last) = entry.readings.last().cloned() {
            entry.latest = last;
        }
        entry.updated_at_sec = now;

        let compact_snap = self
            .persist_dir
            .as_ref()
            .map(|dir| (journal_path(dir, &scope, &pid), entry.clone()));
        if compact_snap.is_some() {
            guard.cursors.insert(
                key,
                PersistCursor {
                    last_flushed_sec: now,
                    pending_readings: Vec::new(),
                    meta_dirty: false,
                    header_written: true,
                },
            );
        }
        drop(guard);

        if let Some((path, snap)) = compact_snap {
            rewrite_journal_file(&path, &snap);
        }
        self.notify.notify_waiters();
        Ok(seq)
    }

    pub fn clear(&self, owner_scope: &str, probe_id: &str) -> u64 {
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        guard.seq += 1;
        let seq = guard.seq;
        let removed_ids: Vec<String>;
        if probe_id == "*" || probe_id.trim().is_empty() {
            removed_ids = guard
                .probes
                .keys()
                .filter(|(s, _)| s == owner_scope)
                .map(|(_, id)| id.clone())
                .collect();
            guard.probes.retain(|(s, _), _| s != owner_scope);
            guard.cursors.retain(|(s, _), _| s != owner_scope);
        } else {
            let key = (owner_scope.to_string(), probe_id.to_string());
            if guard.probes.remove(&key).is_some() {
                removed_ids = vec![probe_id.to_string()];
            } else {
                removed_ids = Vec::new();
            }
            guard.cursors.remove(&key);
        }
        drop(guard);
        if let Some(dir) = self.persist_dir.as_deref() {
            for pid in removed_ids {
                remove_journal_file(dir, owner_scope, &pid);
            }
        }
        self.notify.notify_waiters();
        seq
    }

    /// Removes any active live Combustion session whose `updated_at_sec` is older
    /// than `max_age_secs`, deleting both its in-memory state and NDJSON journal file.
    pub fn prune_stale(&self, max_age_secs: u64) -> (usize, Vec<String>) {
        let now = Self::now_secs();
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        let stale_keys: Vec<ProbeKey> = guard
            .probes
            .iter()
            .filter(|(_, p)| now.saturating_sub(p.updated_at_sec) >= max_age_secs)
            .map(|(k, _)| k.clone())
            .collect();
        if stale_keys.is_empty() {
            return (0, Vec::new());
        }
        let mut details = Vec::with_capacity(stale_keys.len());
        for key in &stale_keys {
            if let Some(p) = guard.probes.remove(key) {
                let age_hrs = now.saturating_sub(p.updated_at_sec) / 3600;
                details.push(format!(
                    "Pruned stale live session '{}' ({} reading(s), idle ~{age_hrs}h)",
                    p.probe_id,
                    p.readings.len()
                ));
            }
            guard.cursors.remove(key);
        }
        guard.seq += 1;
        drop(guard);
        if let Some(dir) = self.persist_dir.as_deref() {
            for (scope, id) in &stale_keys {
                remove_journal_file(dir, scope, id);
            }
        }
        self.notify.notify_waiters();
        (stale_keys.len(), details)
    }

    pub fn snapshot(&self, owner_scope: &str, probe_id: Option<&str>) -> LiveProbeStateResponse {
        self.snapshot_since(owner_scope, probe_id, None)
    }

    pub fn snapshot_since(
        &self,
        owner_scope: &str,
        probe_id: Option<&str>,
        after_ts: Option<f64>,
    ) -> LiveProbeStateResponse {
        let guard = self.inner.read().expect("live probe lock poisoned");
        let mut probes: Vec<LiveProbeSnapshot> = match probe_id {
            Some(id) if !id.trim().is_empty() => guard
                .probes
                .get(&(owner_scope.to_string(), id.trim().to_string()))
                .cloned()
                .into_iter()
                .collect(),
            _ => guard
                .probes
                .iter()
                .filter(|((s, _), _)| s == owner_scope)
                .map(|(_, v)| v.clone())
                .collect(),
        };
        for p in &mut probes {
            p.last_updated_at = Some(crate::logs::format_unix_secs_rfc3339(p.updated_at_sec, 0));
            if let Some(ts) = after_ts.filter(|v| v.is_finite() && *v > 0.0) {
                p.readings.retain(|r| r.timestamp_sec > ts);
            }
        }
        probes.sort_by_key(|a| std::cmp::Reverse(a.updated_at_sec));
        LiveProbeStateResponse {
            seq: guard.seq,
            probes,
        }
    }

    pub fn take_for_archive(&self, owner_scope: &str, probe_id: &str) -> Option<LiveProbeSnapshot> {
        let key = (owner_scope.to_string(), probe_id.to_string());
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        let snap = guard.probes.remove(&key)?;
        guard.cursors.remove(&key);
        guard.seq += 1;
        drop(guard);
        if let Some(dir) = self.persist_dir.as_deref() {
            remove_journal_file(dir, owner_scope, probe_id);
        }
        self.notify.notify_waiters();
        Some(snap)
    }

    pub async fn wait_for_update(
        &self,
        owner_scope: &str,
        since: u64,
        wait_secs: u64,
        probe_id: Option<&str>,
        after_ts: Option<f64>,
    ) -> LiveProbeStateResponse {
        let clamped = wait_secs.min(15);
        if clamped > 0 {
            let current_seq = { self.inner.read().expect("live probe lock poisoned").seq };
            if current_seq <= since {
                let notified = self.notify.notified();
                let _ = tokio::time::timeout(Duration::from_secs(clamped), notified).await;
            }
        }
        self.snapshot_since(owner_scope, probe_id, after_ts)
    }
}

/// Formats a live session snapshot as a Combustion-compatible CSV string.
pub fn readings_to_csv(readings: &[LiveProbeReading]) -> String {
    let mut out = String::from(
        "Timestamp,SessionID,SequenceNumber,VirtualCoreTemperature,VirtualSurfaceTemperature,VirtualAmbientTemperature\n",
    );
    for (idx, r) in readings.iter().enumerate() {
        let core = format!("{:.2}", r.core_c);
        let surface = r.surface_c.map(|v| format!("{:.2}", v)).unwrap_or_default();
        let ambient = r.ambient_c.map(|v| format!("{:.2}", v)).unwrap_or_default();
        out.push_str(&format!(
            "{:.1},live,{},{},{},{}\n",
            r.timestamp_sec, idx, core, surface, ambient
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_reading(probe_id: &str, core_c: f64, ts: f64) -> LiveProbeReading {
        LiveProbeReading {
            probe_id: probe_id.to_string(),
            recipe_id: Some("r1".to_string()),
            core_c,
            surface_c: Some(45.0),
            ambient_c: Some(120.0),
            target_c: Some(54.0),
            battery_ok: Some(true),
            prediction_seconds: Some(900),
            prediction_state: Some("Predicting".to_string()),
            prediction_setpoint_c: Some(54.0),
            timestamp_sec: ts,
        }
    }

    #[test]
    fn test_hub_push_snapshot_archive_clear_and_isolation() {
        let hub = LiveProbeHub::new_in_memory();
        let seq1 = hub
            .push("hh_a", sample_reading("probe-1", 22.5, 0.0))
            .unwrap();
        assert_eq!(seq1, 1);
        hub.push("hh_b", sample_reading("probe-1", 99.0, 0.0))
            .unwrap();

        let snap_a = hub.snapshot("hh_a", Some("probe-1"));
        assert_eq!(snap_a.probes.len(), 1);
        assert_eq!(snap_a.probes[0].latest.core_c, 22.5);

        // Clearing "*" in hh_a must NOT clear hh_b
        hub.clear("hh_a", "*");
        assert!(hub.snapshot("hh_a", Some("probe-1")).probes.is_empty());
        assert_eq!(hub.snapshot("hh_b", Some("probe-1")).probes.len(), 1);

        let csv = readings_to_csv(&hub.snapshot("hh_b", Some("probe-1")).probes[0].readings);
        assert!(csv.contains("VirtualCoreTemperature"));
        assert!(csv.contains("99.00"));

        assert!(hub.take_for_archive("hh_a", "probe-1").is_none());
        let archived = hub.take_for_archive("hh_b", "probe-1");
        assert!(archived.is_some());
        assert!(hub.snapshot("hh_b", Some("probe-1")).probes.is_empty());
    }

    #[test]
    fn test_hub_enforces_per_scope_probe_cap() {
        let hub = LiveProbeHub::new_in_memory();
        for i in 0..MAX_PROBES_PER_SCOPE {
            assert!(
                hub.push("hh_cap", sample_reading(&format!("p-{i}"), 50.0, 0.0))
                    .is_ok()
            );
        }
        assert!(
            hub.push("hh_cap", sample_reading("p-overflow", 50.0, 0.0))
                .is_err()
        );
        // Different scope still has capacity
        assert!(
            hub.push("hh_other", sample_reading("p-0", 50.0, 0.0))
                .is_ok()
        );
    }

    #[test]
    fn test_journal_persists_hydrates_and_cleans_up_on_archive() {
        let dir = std::env::temp_dir().join(format!("rr-live-journal-{}", uuid::Uuid::new_v4()));
        let hub1 = LiveProbeHub::with_persist_dir(dir.clone());
        hub1.push("hh_1", sample_reading("probe/weird", 22.5, 1_700_000_000.0))
            .unwrap();
        let mut second = sample_reading("probe/weird", 24.0, 1_700_000_005.0);
        second.recipe_id = Some("r2".to_string());
        hub1.push("hh_1", second).unwrap();

        let hub2 = LiveProbeHub::with_persist_dir(dir.clone());
        hub2.hydrate_from_disk();
        let snap = hub2.snapshot("hh_1", Some("probe/weird"));
        assert_eq!(snap.probes.len(), 1);
        assert_eq!(snap.probes[0].readings.len(), 2);
        assert_eq!(snap.probes[0].recipe_id.as_deref(), Some("r2"));
        assert_eq!(snap.probes[0].latest.core_c, 24.0);
        assert!(snap.probes[0].started_at_sec > 0);
        assert!(hub2.snapshot("hh_2", Some("probe/weird")).probes.is_empty());

        let archived = hub2.take_for_archive("hh_1", "probe/weird");
        assert!(archived.is_some());
        assert!(!journal_path(&dir, "hh_1", "probe/weird").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_push_batch_dedup_earliest_start_and_snapshot_since() {
        let hub = LiveProbeHub::new_in_memory();
        hub.push("hh_1", sample_reading("p1", 30.0, 1_700_000_100.0))
            .unwrap();
        hub.push_batch(
            "hh_1",
            "p1",
            vec![
                sample_reading("p1", 20.0, 1_700_000_010.0),
                sample_reading("p1", 25.0, 1_700_000_050.0),
                sample_reading("p1", 30.5, 1_700_000_100.0),
            ],
        )
        .unwrap();
        let full = hub.snapshot("hh_1", Some("p1"));
        assert_eq!(full.probes.len(), 1);
        assert_eq!(full.probes[0].readings.len(), 3);
        assert_eq!(full.probes[0].started_at_sec, 1_700_000_010);
        assert_eq!(full.probes[0].latest.core_c, 30.5);

        let delta = hub.snapshot_since("hh_1", Some("p1"), Some(1_700_000_050.0));
        assert_eq!(delta.probes[0].readings.len(), 1);
        assert_eq!(delta.probes[0].readings[0].core_c, 30.5);
        assert!(delta.probes[0].last_updated_at.is_some());
    }

    #[test]
    fn test_prune_stale_removes_old_sessions_and_journals() {
        let dir = std::env::temp_dir().join(format!("rr-live-prune-{}", uuid::Uuid::new_v4()));
        let hub = LiveProbeHub::with_persist_dir(dir.clone());
        hub.push("hh_1", sample_reading("old-probe", 22.0, 1_700_000_000.0))
            .unwrap();
        hub.push("hh_1", sample_reading("fresh-probe", 25.0, 1_700_000_100.0))
            .unwrap();
        {
            let mut guard = hub.inner.write().unwrap();
            if let Some(p) = guard
                .probes
                .get_mut(&("hh_1".to_string(), "old-probe".to_string()))
            {
                p.updated_at_sec = LiveProbeHub::now_secs().saturating_sub(25 * 3600);
            }
        }
        let (removed, details) = hub.prune_stale(24 * 3600);
        assert_eq!(removed, 1);
        assert_eq!(details.len(), 1);
        assert!(hub.snapshot("hh_1", Some("old-probe")).probes.is_empty());
        assert!(!journal_path(&dir, "hh_1", "old-probe").exists());
        assert_eq!(hub.snapshot("hh_1", Some("fresh-probe")).probes.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rewrite_journal_file_compacts_and_hydrates() {
        let dir = std::env::temp_dir().join(format!("rr-live-rewrite-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = journal_path(&dir, "hh_rw", "p_rw");
        let readings = vec![
            sample_reading("p_rw", 20.0, 1_700_000_001.0),
            sample_reading("p_rw", 35.5, 1_700_000_010.0),
            sample_reading("p_rw", 52.0, 1_700_000_020.0),
        ];
        let snap_in = LiveProbeSnapshot {
            owner_scope: "hh_rw".to_string(),
            probe_id: "p_rw".to_string(),
            recipe_id: None,
            started_at_sec: 1_700_000_001,
            updated_at_sec: 1_700_000_020,
            last_updated_at: None,
            latest: readings.last().cloned().unwrap(),
            readings,
        };
        rewrite_journal_file(&path, &snap_in);
        assert!(path.exists());

        let hub = LiveProbeHub::with_persist_dir(dir.clone());
        hub.hydrate_from_disk();
        let snap = hub.snapshot("hh_rw", Some("p_rw"));
        assert_eq!(snap.probes.len(), 1);
        assert_eq!(snap.probes[0].readings.len(), 3);
        assert_eq!(snap.probes[0].latest.core_c, 52.0);
        let _ = fs::remove_dir_all(&dir);
    }
}
