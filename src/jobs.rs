use crate::storage;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tracing::{error, info, warn};

pub const JOB_SQLITE_BACKUP: &str = "sqlite_backup";
pub const JOB_THUMBNAIL_BACKFILL: &str = "thumbnail_backfill";
pub const JOB_RECIPE_ENTITY_CLEANUP: &str = "recipe_entity_cleanup";
pub const JOB_RECIPE_INTRO_CLEANUP: &str = "recipe_intro_cleanup";
pub const JOB_RECIPE_NUTRITION_BACKFILL: &str = "recipe_nutrition_backfill";
pub const JOB_EXPIRED_TOKEN_CLEANUP: &str = "expired_token_cleanup";
pub const JOB_ORPHANED_UPLOAD_CLEANUP: &str = "orphaned_upload_cleanup";
pub const JOB_SQLITE_OPTIMIZE: &str = "sqlite_optimize";
pub const JOB_EXTERNAL_IMAGE_CACHE: &str = "external_image_cache";
pub const JOB_AUDIT_LOG_PRUNE: &str = "audit_log_prune";
pub const JOB_COOK_LOG_MERGE: &str = "cook_log_merge";
pub const JOB_LOG_PRUNE: &str = "job_log_prune";
pub const JOB_RECIPE_TAG_BACKFILL: &str = "recipe_tag_backfill";
pub const JOB_AISLE_BACKFILL: &str = "aisle_backfill";
pub const JOB_COMBUSTION_STALE_PRUNE: &str = "combustion_stale_prune";

const DEFAULT_BACKUP_INTERVAL_HOURS: u64 = 24;
const DEFAULT_THUMBNAIL_INTERVAL_HOURS: u64 = 3;
const DEFAULT_ENTITY_CLEANUP_INTERVAL_HOURS: u64 = 6;
const DEFAULT_INTRO_CLEANUP_INTERVAL_HOURS: u64 = 6;
const DEFAULT_NUTRITION_BACKFILL_INTERVAL_HOURS: u64 = 12;
const DEFAULT_EXPIRED_CLEANUP_INTERVAL_HOURS: u64 = 24;
const DEFAULT_ORPHAN_CLEANUP_INTERVAL_HOURS: u64 = 168;
const DEFAULT_SQLITE_OPTIMIZE_INTERVAL_HOURS: u64 = 24;
const DEFAULT_EXTERNAL_IMAGE_INTERVAL_HOURS: u64 = 12;
const DEFAULT_AUDIT_PRUNE_INTERVAL_HOURS: u64 = 24;
const DEFAULT_COOK_LOG_MERGE_INTERVAL_HOURS: u64 = 1;
const DEFAULT_COOK_LOG_MERGE_WINDOW_SECS: i64 = 12 * 3600;
const DEFAULT_AUDIT_LOG_KEEP_MAX: usize = 5000;
const DEFAULT_JOB_LOG_PRUNE_INTERVAL_HOURS: u64 = 24;
const DEFAULT_JOB_LOG_KEEP_PER_JOB: usize = 100;
const DEFAULT_TAG_BACKFILL_INTERVAL_HOURS: u64 = 24;
const DEFAULT_AISLE_BACKFILL_INTERVAL_HOURS: u64 = 24;
const DEFAULT_COMBUSTION_STALE_PRUNE_INTERVAL_HOURS: u64 = 6;
const DEFAULT_COMBUSTION_STALE_MAX_AGE_SECS: u64 = 24 * 3600;

const ALL_JOBS: [&str; 15] = [
    JOB_SQLITE_BACKUP,
    JOB_THUMBNAIL_BACKFILL,
    JOB_RECIPE_ENTITY_CLEANUP,
    JOB_RECIPE_INTRO_CLEANUP,
    JOB_RECIPE_NUTRITION_BACKFILL,
    JOB_RECIPE_TAG_BACKFILL,
    JOB_AISLE_BACKFILL,
    JOB_EXPIRED_TOKEN_CLEANUP,
    JOB_ORPHANED_UPLOAD_CLEANUP,
    JOB_SQLITE_OPTIMIZE,
    JOB_EXTERNAL_IMAGE_CACHE,
    JOB_AUDIT_LOG_PRUNE,
    JOB_LOG_PRUNE,
    JOB_COOK_LOG_MERGE,
    JOB_COMBUSTION_STALE_PRUNE,
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduledJobView {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub interval_hours: u64,
    pub last_run_epoch: Option<u64>,
    pub next_run_epoch: Option<u64>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub last_duration_ms: Option<i64>,
}

struct JobMeta {
    id: &'static str,
    name: &'static str,
    description: &'static str,
    default_interval_hours: u64,
}

fn job_meta(id: &str) -> Option<JobMeta> {
    match id {
        JOB_SQLITE_BACKUP => Some(JobMeta {
            id: JOB_SQLITE_BACKUP,
            name: "SQLite Database Backup",
            description: "Creates a consistent SQLite snapshot in data/backups using VACUUM INTO, verifies it with PRAGMA integrity_check, and prunes backups beyond the retention limit.",
            default_interval_hours: DEFAULT_BACKUP_INTERVAL_HOURS,
        }),
        JOB_THUMBNAIL_BACKFILL => Some(JobMeta {
            id: JOB_THUMBNAIL_BACKFILL,
            name: "Card Thumbnail Generation",
            description: "Creates 480px WebP thumbnails in data/uploads/thumbs for existing images (skips already-resized files and keeps originals full-res for detail & featured hero views).",
            default_interval_hours: DEFAULT_THUMBNAIL_INTERVAL_HOURS,
        }),
        JOB_RECIPE_ENTITY_CLEANUP => Some(JobMeta {
            id: JOB_RECIPE_ENTITY_CLEANUP,
            name: "Recipe Encoding Cleanup",
            description: "Decodes stray HTML entities (e.g. &nbsp;, &nsbp, &#39;) in recipe titles, descriptions, ingredients, and instructions. Marks each processed recipe so it is not re-scanned.",
            default_interval_hours: DEFAULT_ENTITY_CLEANUP_INTERVAL_HOURS,
        }),
        JOB_RECIPE_INTRO_CLEANUP => Some(JobMeta {
            id: JOB_RECIPE_INTRO_CLEANUP,
            name: "Recipe Intro Cleanup",
            description: "Strips introductory prose before the Instructions/Directions heading from recipe directions (moving it to description if empty). Marks each processed recipe so it is not re-scanned.",
            default_interval_hours: DEFAULT_INTRO_CLEANUP_INTERVAL_HOURS,
        }),
        JOB_RECIPE_NUTRITION_BACKFILL => Some(JobMeta {
            id: JOB_RECIPE_NUTRITION_BACKFILL,
            name: "Recipe Nutrition Backfill",
            description: "Estimates per-serving nutritional info via Gemini for recipes missing nutrition data. Marks processed recipes and skips any that already have nutrition info.",
            default_interval_hours: DEFAULT_NUTRITION_BACKFILL_INTERVAL_HOURS,
        }),
        JOB_EXPIRED_TOKEN_CLEANUP => Some(JobMeta {
            id: JOB_EXPIRED_TOKEN_CLEANUP,
            name: "Expired Token & Share Cleanup",
            description: "Purges expired OAuth tokens, authorization codes, and private recipe share links from SQLite.",
            default_interval_hours: DEFAULT_EXPIRED_CLEANUP_INTERVAL_HOURS,
        }),
        JOB_ORPHANED_UPLOAD_CLEANUP => Some(JobMeta {
            id: JOB_ORPHANED_UPLOAD_CLEANUP,
            name: "Orphaned Upload Cleanup",
            description: "Removes unreferenced files in data/uploads and data/uploads/thumbs that are no longer linked to any recipe.",
            default_interval_hours: DEFAULT_ORPHAN_CLEANUP_INTERVAL_HOURS,
        }),
        JOB_SQLITE_OPTIMIZE => Some(JobMeta {
            id: JOB_SQLITE_OPTIMIZE,
            name: "SQLite WAL Checkpoint & Optimize",
            description: "Runs PRAGMA wal_checkpoint(TRUNCATE) and PRAGMA optimize to keep query planner stats fresh and limit WAL growth.",
            default_interval_hours: DEFAULT_SQLITE_OPTIMIZE_INTERVAL_HOURS,
        }),
        JOB_EXTERNAL_IMAGE_CACHE => Some(JobMeta {
            id: JOB_EXTERNAL_IMAGE_CACHE,
            name: "External Image Cache Backfill",
            description: "Downloads external http/https recipe cover images into local data/uploads storage so cards can serve fast cached WebP thumbnails.",
            default_interval_hours: DEFAULT_EXTERNAL_IMAGE_INTERVAL_HOURS,
        }),
        JOB_AUDIT_LOG_PRUNE => Some(JobMeta {
            id: JOB_AUDIT_LOG_PRUNE,
            name: "Audit Log Retention Prune",
            description: "Prunes old rows from audit_log, keeping the most recent 5,000 entries.",
            default_interval_hours: DEFAULT_AUDIT_PRUNE_INTERVAL_HOURS,
        }),
        JOB_COOK_LOG_MERGE => Some(JobMeta {
            id: JOB_COOK_LOG_MERGE,
            name: "Auto-Link Probe Cooks",
            description: "Matches Combustion probe cooks (unassigned or already assigned to the same recipe) with nearby non-probe cook logs (e.g. from Meal Plan) within 12 hours by timestamp and merges their telemetry without creating duplicates.",
            default_interval_hours: DEFAULT_COOK_LOG_MERGE_INTERVAL_HOURS,
        }),
        JOB_COMBUSTION_STALE_PRUNE => Some(JobMeta {
            id: JOB_COMBUSTION_STALE_PRUNE,
            name: "Prune Stale Live Probe Sessions",
            description: "Clears abandoned in-memory and journaled live Combustion probe sessions that have not received a reading in over 24 hours.",
            default_interval_hours: DEFAULT_COMBUSTION_STALE_PRUNE_INTERVAL_HOURS,
        }),
        JOB_LOG_PRUNE => Some(JobMeta {
            id: JOB_LOG_PRUNE,
            name: "Scheduled Job Log Prune",
            description: "Trims scheduled_job_logs across every job ID (including removed/legacy jobs), keeping the most recent 100 entries per job.",
            default_interval_hours: DEFAULT_JOB_LOG_PRUNE_INTERVAL_HOURS,
        }),
        JOB_RECIPE_TAG_BACKFILL => Some(JobMeta {
            id: JOB_RECIPE_TAG_BACKFILL,
            name: "Recipe Auto-Tagging Backfill",
            description: "Adds objective local tags (quick, high-protein, low-carb) and uses Gemini (when configured) to suggest cuisine, course, and dietary tags for recipes missing tags. Marks processed recipes so they are not re-scanned.",
            default_interval_hours: DEFAULT_TAG_BACKFILL_INTERVAL_HOURS,
        }),
        JOB_AISLE_BACKFILL => Some(JobMeta {
            id: JOB_AISLE_BACKFILL,
            name: "Shopping Aisle Auto-Classification",
            description: "Classifies uncategorized ('Other') shopping list ingredients into supermarket aisles via Gemini and saves them to user aisle preferences without overwriting manual overrides.",
            default_interval_hours: DEFAULT_AISLE_BACKFILL_INTERVAL_HOURS,
        }),
        _ => None,
    }
}

fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn get_job_view(id: &str) -> Option<ScheduledJobView> {
    let meta = job_meta(id)?;

    let enabled = !matches!(
        storage::get_setting(&format!("job_{id}_enabled")).as_deref(),
        Some("false") | Some("0")
    );

    let interval_hours = storage::get_setting(&format!("job_{id}_interval_hours"))
        .and_then(|v| v.parse::<u64>().ok())
        .map(|h| h.clamp(1, 720))
        .unwrap_or(meta.default_interval_hours);

    let last_run_epoch =
        storage::get_setting(&format!("job_{id}_last_run")).and_then(|v| v.parse::<u64>().ok());

    let next_run_epoch = if enabled {
        let base = last_run_epoch.unwrap_or_else(now_epoch);
        Some(base + interval_hours * 3600)
    } else {
        None
    };

    let last_status = storage::get_setting(&format!("job_{id}_last_status"));
    let last_error =
        storage::get_setting(&format!("job_{id}_last_error")).filter(|s| !s.is_empty());
    let last_duration_ms = storage::get_latest_job_log(id).map(|l| l.duration_ms);

    Some(ScheduledJobView {
        id: meta.id.to_string(),
        name: meta.name.to_string(),
        description: meta.description.to_string(),
        enabled,
        interval_hours,
        last_run_epoch,
        next_run_epoch,
        last_status,
        last_error,
        last_duration_ms,
    })
}

pub fn list_jobs() -> Vec<ScheduledJobView> {
    ALL_JOBS.into_iter().filter_map(get_job_view).collect()
}

pub fn update_job(
    id: &str,
    enabled: Option<bool>,
    interval_hours: Option<u64>,
) -> Result<ScheduledJobView, String> {
    if job_meta(id).is_none() {
        return Err(format!("Unknown job: {id}"));
    }

    if let Some(en) = enabled {
        storage::set_setting(
            &format!("job_{id}_enabled"),
            if en { "true" } else { "false" },
        )
        .map_err(|e| format!("Failed to save enabled state: {e}"))?;
    }

    if let Some(hrs) = interval_hours {
        let clamped = hrs.clamp(1, 720);
        storage::set_setting(&format!("job_{id}_interval_hours"), &clamped.to_string())
            .map_err(|e| format!("Failed to save interval: {e}"))?;
    }

    get_job_view(id).ok_or_else(|| "Job not found".to_string())
}

fn format_details(lines: Vec<String>) -> Option<String> {
    if lines.is_empty() {
        None
    } else {
        Some(lines.join("\n"))
    }
}

pub fn list_job_logs(id: &str, limit: usize) -> Result<Vec<storage::ScheduledJobLogEntry>, String> {
    if job_meta(id).is_none() {
        return Err(format!("Unknown job: {id}"));
    }
    Ok(storage::list_job_logs(id, limit))
}

pub fn clear_job_logs(id: &str) -> Result<usize, String> {
    if job_meta(id).is_none() {
        return Err(format!("Unknown job: {id}"));
    }
    storage::clear_job_logs(id).map_err(|e| format!("Failed to clear logs: {e}"))
}

pub fn reset_job_processed(id: &str) -> Result<usize, String> {
    if id == JOB_THUMBNAIL_BACKFILL {
        return storage::clear_all_thumbnails()
            .map_err(|e| format!("Failed to clear thumbnails: {e}"));
    }
    let table = match id {
        JOB_RECIPE_ENTITY_CLEANUP => "recipe_cleanup_processed",
        JOB_RECIPE_INTRO_CLEANUP => "recipe_intro_cleanup_processed",
        JOB_RECIPE_NUTRITION_BACKFILL => "recipe_nutrition_processed",
        JOB_RECIPE_TAG_BACKFILL => "recipe_tag_processed",
        _ => {
            return Err(format!(
                "Job '{id}' does not maintain a processed-recipes queue"
            ));
        }
    };
    storage::reset_processed_table(table).map_err(|e| format!("Failed to reset job queue: {e}"))
}

pub fn run_job_now(id: &str, actor: &str) -> Result<ScheduledJobView, String> {
    run_job_now_with_options(id, actor, false)
}

pub fn run_job_now_with_options(
    id: &str,
    actor: &str,
    force: bool,
) -> Result<ScheduledJobView, String> {
    if job_meta(id).is_none() {
        return Err(format!("Unknown job: {id}"));
    }

    let started_at = now_epoch();
    let timer = Instant::now();
    let _ = storage::set_setting(&format!("job_{id}_last_run"), &started_at.to_string());
    info!(
        job_id = id,
        trigger = actor,
        "Starting scheduled job '{id}'"
    );

    let outcome: Result<(String, Option<String>, usize), String> = match id {
        JOB_SQLITE_BACKUP => storage::create_db_backup()
            .map_err(|e| format!("Backup job failed: {e}"))
            .and_then(|info| {
                let integrity = storage::verify_backup_integrity(&info.filename)?;
                let keep = storage::get_setting("job_sqlite_backup_retention")
                    .and_then(|v| v.parse::<usize>().ok())
                    .map(|k| k.clamp(1, 365))
                    .unwrap_or(14);
                let pruned = storage::prune_old_backups(keep);
                let summary = if pruned > 0 {
                    format!(
                        "Created backup {} ({} bytes, integrity={integrity}), pruned {} old backup(s) (retention={})",
                        info.filename, info.size_bytes, pruned, keep
                    )
                } else {
                    format!(
                        "Created backup {} ({} bytes, integrity={integrity}, retention={})",
                        info.filename, info.size_bytes, keep
                    )
                };
                let details = format!(
                    "Backup file: {}\nSize: {} bytes\nIntegrity check: {integrity}\nRetention: keep latest {}\nPruned: {} old backup(s)",
                    info.filename, info.size_bytes, keep, pruned
                );
                Ok((summary, Some(details), 0))
            }),
        JOB_THUMBNAIL_BACKFILL => storage::backfill_thumbnails()
            .map(|s| {
                let summary = format!(
                    "Scanned {} images: created {}, skipped {}, failed {}",
                    s.scanned, s.created, s.skipped, s.failed
                );
                (summary, format_details(s.details), s.failed)
            })
            .map_err(|e| format!("Thumbnail backfill failed: {e}")),
        JOB_RECIPE_ENTITY_CLEANUP => storage::cleanup_unprocessed_recipe_entities()
            .map(|s| {
                let summary = format!(
                    "Scanned {} unprocessed recipe(s): updated {}, unchanged {}, failed {}",
                    s.scanned, s.updated, s.unchanged, s.failed
                );
                (summary, format_details(s.details), s.failed)
            })
            .map_err(|e| format!("Recipe entity cleanup failed: {e}")),
        JOB_RECIPE_INTRO_CLEANUP => storage::cleanup_unprocessed_recipe_intros()
            .map(|s| {
                let summary = format!(
                    "Scanned {} unprocessed recipe(s): updated {}, unchanged {}, failed {}",
                    s.scanned, s.updated, s.unchanged, s.failed
                );
                (summary, format_details(s.details), s.failed)
            })
            .map_err(|e| format!("Recipe intro cleanup failed: {e}")),
        JOB_RECIPE_NUTRITION_BACKFILL => if force {
            storage::recalculate_all_recipe_nutrition()
        } else {
            storage::backfill_unprocessed_recipe_nutrition()
        }
            .map(|s| {
                let summary = if s.skipped_no_api_key {
                    format!(
                        "Scanned {} unprocessed recipe(s): estimated {} locally (0 credits), marked {} existing (Gemini API key not configured)",
                        s.scanned, s.estimated_local, s.already_present
                    )
                } else {
                    let rem = if s.remaining > 0 {
                        format!(", {} queued for next run", s.remaining)
                    } else {
                        String::new()
                    };
                    format!(
                        "Scanned {} unprocessed recipe(s): estimated {} ({} local, {} via {} Gemini call(s)), already present {}, no ingredients {}, failed {}{rem}",
                        s.scanned,
                        s.estimated,
                        s.estimated_local,
                        s.estimated_gemini,
                        s.gemini_calls,
                        s.already_present,
                        s.skipped_no_ingredients,
                        s.failed
                    )
                };
                (summary, format_details(s.details), s.failed)
            })
            .map_err(|e| format!("Recipe nutrition backfill failed: {e}")),
        JOB_EXPIRED_TOKEN_CLEANUP => storage::cleanup_expired_tokens_and_shares()
            .map(|s| {
                let summary = format!(
                    "Removed {} expired oauth token(s), {} auth code(s), {} share link(s)",
                    s.oauth_tokens, s.oauth_codes, s.recipe_shares
                );
                (summary, None, 0)
            })
            .map_err(|e| format!("Expired token cleanup failed: {e}")),
        JOB_ORPHANED_UPLOAD_CLEANUP => storage::cleanup_orphaned_uploads()
            .map(|s| {
                let summary = format!(
                    "Scanned {} file(s): removed {} orphaned upload(s) and {} thumbnail(s)",
                    s.scanned, s.removed_uploads, s.removed_thumbs
                );
                (summary, format_details(s.details), 0)
            })
            .map_err(|e| format!("Orphaned upload cleanup failed: {e}")),
        JOB_SQLITE_OPTIMIZE => storage::optimize_sqlite_db()
            .map(|msg| (msg, None, 0))
            .map_err(|e| format!("SQLite optimize failed: {e}")),
        JOB_EXTERNAL_IMAGE_CACHE => storage::backfill_external_recipe_images()
            .map(|s| {
                let summary = format!(
                    "Scanned {} external image(s): cached {}, failed {}",
                    s.scanned, s.cached, s.failed
                );
                (summary, format_details(s.details), s.failed)
            })
            .map_err(|e| format!("External image cache backfill failed: {e}")),
        JOB_AUDIT_LOG_PRUNE => storage::prune_audit_logs(DEFAULT_AUDIT_LOG_KEEP_MAX)
            .map(|removed| {
                let summary = format!(
                    "Pruned {removed} old audit log row(s) (keep max={DEFAULT_AUDIT_LOG_KEEP_MAX})"
                );
                (summary, None, 0)
            })
            .map_err(|e| format!("Audit log prune failed: {e}")),
        JOB_COOK_LOG_MERGE => storage::link_unassigned_probe_cooks(DEFAULT_COOK_LOG_MERGE_WINDOW_SECS)
            .map(|s| {
                let summary = format!(
                    "Scanned {} probe cook(s): merged {} with nearby cook log(s)",
                    s.scanned, s.merged
                );
                (summary, format_details(s.details), 0)
            })
            .map_err(|e| format!("Auto-link probe cooks failed: {e}")),
        JOB_COMBUSTION_STALE_PRUNE => {
            let (removed, details) =
                crate::live_probe::LiveProbeHub::global().prune_stale(DEFAULT_COMBUSTION_STALE_MAX_AGE_SECS);
            let summary = format!("Pruned {removed} stale live Combustion session(s) (idle > 24h)");
            Ok((summary, format_details(details), 0))
        }
        JOB_LOG_PRUNE => storage::prune_all_job_logs(DEFAULT_JOB_LOG_KEEP_PER_JOB)
            .map(|removed| {
                let summary = format!(
                    "Pruned {removed} old scheduled job log row(s) (keep max={DEFAULT_JOB_LOG_KEEP_PER_JOB} per job)"
                );
                (summary, None, 0)
            })
            .map_err(|e| format!("Scheduled job log prune failed: {e}")),
        JOB_RECIPE_TAG_BACKFILL => storage::backfill_unprocessed_recipe_tags()
            .map(|s| {
                let summary = if s.skipped_no_api_key {
                    format!(
                        "Scanned {} recipe(s): added local tags to {}, already tagged {} (Gemini API key not configured)",
                        s.scanned, s.tagged_local, s.already_tagged
                    )
                } else {
                    let rem = if s.remaining > 0 {
                        format!(", {} queued for next run", s.remaining)
                    } else {
                        String::new()
                    };
                    format!(
                        "Scanned {} recipe(s): tagged {} ({} local, {} via {} Gemini call(s)), already tagged {}, failed {}{rem}",
                        s.scanned,
                        s.tagged,
                        s.tagged_local,
                        s.tagged_gemini,
                        s.gemini_calls,
                        s.already_tagged,
                        s.failed
                    )
                };
                (summary, format_details(s.details), s.failed)
            })
            .map_err(|e| format!("Recipe auto-tagging backfill failed: {e}")),
        JOB_AISLE_BACKFILL => storage::backfill_shopping_aisle_overrides()
            .map(|s| {
                let summary = if s.skipped_no_api_key {
                    "Skipped aisle auto-classification (Gemini API key not configured)".to_string()
                } else {
                    format!(
                        "Scanned {} user shopping list(s): classified {}/{} uncategorized ingredient(s), failed {}",
                        s.users_scanned, s.classified, s.unclassified_found, s.failed
                    )
                };
                (summary, format_details(s.details), s.failed)
            })
            .map_err(|e| format!("Aisle auto-classification failed: {e}")),
        _ => Err(format!("Unknown job: {id}")),
    };

    let finished_at = now_epoch();
    let duration_ms = timer.elapsed().as_millis() as u64;

    match outcome {
        Ok((detail, extra_details, failed_count)) => {
            let _ = storage::set_setting(&format!("job_{id}_last_status"), "ok");
            let _ = storage::delete_setting(&format!("job_{id}_last_error"));
            let _ = storage::append_job_log(&storage::NewJobLog {
                job_id: id,
                started_at,
                finished_at,
                duration_ms,
                status: "ok",
                trigger: actor,
                summary: &detail,
                details: extra_details.as_deref(),
            });
            let _ = storage::append_audit_log(
                Some(actor),
                None,
                &format!("job.{id}.run"),
                Some(&detail),
            );
            if failed_count > 0 {
                warn!(
                    job_id = id,
                    trigger = actor,
                    duration_ms = duration_ms,
                    failed = failed_count,
                    "Scheduled job '{id}' finished with {failed_count} item failure(s): {detail}"
                );
            } else {
                info!(
                    job_id = id,
                    trigger = actor,
                    duration_ms = duration_ms,
                    "Scheduled job '{id}' succeeded in {duration_ms}ms: {detail}"
                );
            }
            get_job_view(id).ok_or_else(|| "Job not found".to_string())
        }
        Err(msg) => {
            let _ = storage::set_setting(&format!("job_{id}_last_status"), "error");
            let _ = storage::set_setting(&format!("job_{id}_last_error"), &msg);
            let _ = storage::append_job_log(&storage::NewJobLog {
                job_id: id,
                started_at,
                finished_at,
                duration_ms,
                status: "error",
                trigger: actor,
                summary: &msg,
                details: None,
            });
            let _ = storage::append_audit_log(
                Some(actor),
                None,
                &format!("job.{id}.error"),
                Some(&msg),
            );
            error!(
                job_id = id,
                trigger = actor,
                duration_ms = duration_ms,
                "Scheduled job '{id}' failed after {duration_ms}ms: {msg}"
            );
            Err(msg)
        }
    }
}

/// Spawns a lightweight Tokio background loop that runs enabled scheduled jobs when due.
pub fn spawn_scheduler() {
    tokio::spawn(async move {
        // Seed initial last_run for sqlite_backup so we don't duplicate immediately at startup
        let _ = tokio::task::spawn_blocking(|| {
            if storage::get_setting("job_sqlite_backup_last_run").is_none() {
                let _ =
                    storage::set_setting("job_sqlite_backup_last_run", &now_epoch().to_string());
            }
        })
        .await;

        // Defer initial maintenance checks so HTTP startup & k8s readiness probes stay instant.
        tokio::time::sleep(Duration::from_secs(30)).await;

        // Run thumbnail backfill once on first startup so existing images get resized right away
        let _ = tokio::task::spawn_blocking(|| {
            if storage::get_setting("job_thumbnail_backfill_last_run").is_none()
                && let Some(job) = get_job_view(JOB_THUMBNAIL_BACKFILL)
                && job.enabled
            {
                let _ = run_job_now(JOB_THUMBNAIL_BACKFILL, "scheduler");
            }
        })
        .await;

        // Run recipe entity cleanup once on first startup for existing unprocessed recipes
        let _ = tokio::task::spawn_blocking(|| {
            if storage::get_setting("job_recipe_entity_cleanup_last_run").is_none()
                && let Some(job) = get_job_view(JOB_RECIPE_ENTITY_CLEANUP)
                && job.enabled
            {
                let _ = run_job_now(JOB_RECIPE_ENTITY_CLEANUP, "scheduler");
            }
        })
        .await;

        // Run recipe intro cleanup once on first startup for existing unprocessed recipes
        let _ = tokio::task::spawn_blocking(|| {
            if storage::get_setting("job_recipe_intro_cleanup_last_run").is_none()
                && let Some(job) = get_job_view(JOB_RECIPE_INTRO_CLEANUP)
                && job.enabled
            {
                let _ = run_job_now(JOB_RECIPE_INTRO_CLEANUP, "scheduler");
            }
        })
        .await;

        let mut ticker = tokio::time::interval(Duration::from_secs(60));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Consume the immediate first tick so jobs only run on the 60s cadence after startup.
        ticker.tick().await;

        loop {
            ticker.tick().await;
            for job_id in ALL_JOBS {
                let id = job_id;
                let _ = tokio::task::spawn_blocking(move || {
                    if let Some(job) = get_job_view(id)
                        && job.enabled
                    {
                        let due = match job.last_run_epoch {
                            Some(last) => {
                                now_epoch().saturating_sub(last) >= job.interval_hours * 3600
                            }
                            None => true,
                        };
                        if due {
                            let _ = run_job_now(id, "scheduler");
                        }
                    }
                })
                .await;
            }
        }
    });
    info!(
        "Background job scheduler started ({} jobs registered)",
        ALL_JOBS.len()
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_jobs_list_update_clamping_and_run() {
        storage::db_init("", "admin@example.com").unwrap();

        assert!(get_job_view("nonexistent").is_none());
        assert!(update_job("nonexistent", Some(true), None).is_err());
        assert!(run_job_now("nonexistent", "tester").is_err());

        let jobs = list_jobs();
        assert_eq!(jobs.len(), ALL_JOBS.len());
        assert!(
            jobs.iter()
                .any(|j| j.id == JOB_SQLITE_BACKUP && j.interval_hours == 24)
        );
        assert!(
            jobs.iter()
                .any(|j| j.id == JOB_THUMBNAIL_BACKFILL && j.interval_hours == 3)
        );
        assert!(
            jobs.iter()
                .any(|j| j.id == JOB_RECIPE_ENTITY_CLEANUP && j.interval_hours == 6)
        );
        assert!(
            jobs.iter()
                .any(|j| j.id == JOB_RECIPE_INTRO_CLEANUP && j.interval_hours == 6)
        );
        assert!(
            jobs.iter()
                .any(|j| j.id == JOB_RECIPE_NUTRITION_BACKFILL && j.interval_hours == 12)
        );

        // Disable and clamp interval high/low
        let updated = update_job(JOB_SQLITE_BACKUP, Some(false), Some(9999)).unwrap();
        assert!(!updated.enabled);
        assert_eq!(updated.interval_hours, 720);
        assert!(updated.next_run_epoch.is_none());

        let clamped_low = update_job(JOB_SQLITE_BACKUP, Some(true), Some(0)).unwrap();
        assert!(clamped_low.enabled);
        assert_eq!(clamped_low.interval_hours, 1);
        assert!(clamped_low.next_run_epoch.is_some());

        // Run all jobs now and verify status ok
        let ran = run_job_now(JOB_SQLITE_BACKUP, "tester").unwrap();
        assert_eq!(ran.last_status.as_deref(), Some("ok"));
        assert!(ran.last_run_epoch.is_some());

        let thumb_ran = run_job_now(JOB_THUMBNAIL_BACKFILL, "tester").unwrap();
        assert_eq!(thumb_ran.last_status.as_deref(), Some("ok"));
        assert!(thumb_ran.last_run_epoch.is_some());

        let cleanup_ran = run_job_now(JOB_RECIPE_ENTITY_CLEANUP, "tester").unwrap();
        assert_eq!(cleanup_ran.last_status.as_deref(), Some("ok"));
        assert!(cleanup_ran.last_run_epoch.is_some());

        for job_id in [
            JOB_RECIPE_INTRO_CLEANUP,
            JOB_RECIPE_NUTRITION_BACKFILL,
            JOB_EXPIRED_TOKEN_CLEANUP,
            JOB_ORPHANED_UPLOAD_CLEANUP,
            JOB_SQLITE_OPTIMIZE,
            JOB_EXTERNAL_IMAGE_CACHE,
            JOB_AUDIT_LOG_PRUNE,
            JOB_LOG_PRUNE,
            JOB_RECIPE_TAG_BACKFILL,
            JOB_AISLE_BACKFILL,
        ] {
            let res = run_job_now(job_id, "tester").unwrap();
            assert_eq!(res.last_status.as_deref(), Some("ok"));
            assert!(res.last_run_epoch.is_some());
        }

        // Restore defaults
        let _ = update_job(JOB_SQLITE_BACKUP, Some(true), Some(24));
        let _ = update_job(JOB_THUMBNAIL_BACKFILL, Some(true), Some(3));
        let _ = update_job(JOB_RECIPE_ENTITY_CLEANUP, Some(true), Some(6));
    }

    #[test]
    fn test_recipe_entity_cleanup_marks_processed_and_skips_repeat_runs() {
        storage::db_init("", "admin@example.com").unwrap();
        let admin = storage::find_user_by_email("admin@example.com").unwrap();

        let dirty = crate::models::Recipe {
            id: "dirty-entity-recipe".to_string(),
            title: "Mom&#39;s &amp; Dad&rsquo;s Chili".to_string(),
            description: Some("Rich&nbsp;and&nsbphearty\u{00a0}chili".to_string()),
            ingredients: vec!["2&nbsp;tbsp olive oil".to_string()],
            markdown: "Simmer&nbsp;with&amp;#39;s care&nsbp;and serve &quot;hot&quot;.".to_string(),
            owner_id: admin.id,
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&dirty).unwrap();

        // First run cleans and updates the recipe (plus any seeded sample recipes)
        let s1 = storage::cleanup_unprocessed_recipe_entities().unwrap();
        assert!(s1.scanned >= 1);
        assert!(s1.updated >= 1);
        assert_eq!(s1.failed, 0);

        let cleaned = storage::read_recipe("dirty-entity-recipe").unwrap();
        assert_eq!(cleaned.title, "Mom's & Dad’s Chili");
        assert_eq!(
            cleaned.description.as_deref(),
            Some("Rich and hearty chili")
        );
        assert_eq!(cleaned.ingredients, vec!["2 tbsp olive oil"]);
        assert_eq!(cleaned.markdown, "Simmer with's care and serve \"hot\".");

        // Second run skips the already-processed recipe
        let s2 = storage::cleanup_unprocessed_recipe_entities().unwrap();
        assert_eq!(s2.scanned, 0);
        assert_eq!(s2.updated, 0);
    }

    #[test]
    fn test_recipe_intro_cleanup_strips_intro_and_skips_repeat_runs() {
        storage::db_init("", "admin@example.com").unwrap();
        let admin = storage::find_user_by_email("admin@example.com").unwrap();

        let intro = "With its bubbly, bronzed top, crisp edges, and tender, airy interior, our 2025 Recipe of the Year is the focaccia of the moment: It’s lofty but light, strikingly tall, and the perfect size for the dinner table. Inspired by Martin Philip's focaccia in our Big Book of Bread, this recipe relies on a largely hands-off folding method and all-purpose flour to provide the dough with the strength it needs to rise high while maintaining a tender interior. Removing the finished bread from the pan and briefly returning it to the oven after the bake ensures that every side is golden brown and perfectly crisp.Once you've made this classic version, try the sourdough edition, our stuffing-inspired herb focaccia, or our cinnamon roll focaccia. You'll return to these recipes again and again!";

        let focaccia = crate::models::Recipe {
            id: "focaccia-intro-recipe".to_string(),
            title: "2025 Recipe of the Year Focaccia".to_string(),
            description: None,
            ingredients: vec!["500g bread flour".to_string()],
            markdown: format!("{intro}\n\n## Instructions\n\n1. Mix dough.\n2. Bake until golden."),
            owner_id: admin.id.clone(),
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&focaccia).unwrap();

        // Recipe with existing description should keep its description when intro is stripped
        let with_desc = crate::models::Recipe {
            id: "with-desc-intro-recipe".to_string(),
            title: "Toast".to_string(),
            description: Some("Existing description".to_string()),
            ingredients: vec!["2 slices bread".to_string()],
            markdown:
                "This is the best toast you will ever eat.\n\n## Directions:\n1. Toast bread."
                    .to_string(),
            owner_id: admin.id.clone(),
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&with_desc).unwrap();

        // Recipe with an earlier Ingredients heading should not be stripped
        let with_ingredients_heading = crate::models::Recipe {
            id: "with-ing-heading-recipe".to_string(),
            title: "Salad".to_string(),
            description: None,
            ingredients: vec!["Lettuce".to_string()],
            markdown: "## Ingredients\n- Lettuce\n\n## Instructions\n1. Toss.".to_string(),
            owner_id: admin.id,
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&with_ingredients_heading).unwrap();

        let job = run_job_now(JOB_RECIPE_INTRO_CLEANUP, "test").unwrap();
        assert_eq!(job.last_status.as_deref(), Some("ok"));

        let cleaned_focaccia = storage::read_recipe("focaccia-intro-recipe").unwrap();
        assert!(
            cleaned_focaccia.markdown.starts_with("## Instructions"),
            "expected markdown to start with ## Instructions, got: {}",
            cleaned_focaccia.markdown
        );
        assert_eq!(cleaned_focaccia.description.as_deref(), Some(intro));

        let logs = list_job_logs(JOB_RECIPE_INTRO_CLEANUP, 10).unwrap();
        assert!(!logs.is_empty());
        assert_eq!(logs[0].status, "ok");
        assert_eq!(logs[0].trigger, "test");
        assert!(
            logs[0]
                .details
                .as_deref()
                .unwrap_or("")
                .contains("focaccia-intro-recipe")
        );

        let cleaned_with_desc = storage::read_recipe("with-desc-intro-recipe").unwrap();
        assert!(cleaned_with_desc.markdown.starts_with("## Directions:"));
        assert_eq!(
            cleaned_with_desc.description.as_deref(),
            Some("Existing description")
        );

        let untouched = storage::read_recipe("with-ing-heading-recipe").unwrap();
        assert!(untouched.markdown.starts_with("## Ingredients"));

        // Second run skips already-processed recipes
        let s2 = storage::cleanup_unprocessed_recipe_intros().unwrap();
        assert_eq!(s2.scanned, 0);
        assert_eq!(s2.updated, 0);
    }

    #[test]
    fn test_recipe_nutrition_backfill_skips_existing_and_marks_processed() {
        storage::db_init("", "admin@example.com").unwrap();
        let admin = storage::find_user_by_email("admin@example.com").unwrap();

        let with_nut = crate::models::Recipe {
            id: "nutrition-already-set".to_string(),
            title: "Oatmeal".to_string(),
            ingredients: vec!["1 cup oats".to_string()],
            markdown: "1. Cook oats.".to_string(),
            owner_id: admin.id,
            is_public: true,
            nutrition: Some(crate::models::NutritionInfo {
                calories: Some(300.0),
                protein_g: Some(10.0),
                ..Default::default()
            }),
            ..Default::default()
        };
        storage::save_recipe(&with_nut).unwrap();

        let res1 = storage::backfill_unprocessed_recipe_nutrition().unwrap();
        assert!(res1.already_present >= 1);

        // Verify recipe with existing nutrition was marked processed and skipped on repeat run
        let res2 = storage::backfill_unprocessed_recipe_nutrition().unwrap();
        assert_eq!(res2.already_present, 0);
        assert!(res2.scanned < res1.scanned);
    }

    #[test]
    fn test_auto_link_unassigned_probe_cook_to_meal_plan_log() {
        let _ = storage::db_init("", "admin@example.com");
        let admin = storage::find_user_by_email("admin@example.com").unwrap();

        let recipe = crate::models::Recipe {
            id: "auto-link-steak".to_string(),
            title: "Auto Link Steak".to_string(),
            owner_id: admin.id.clone(),
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&recipe).unwrap();

        let mp_entry =
            storage::add_cook_log(&recipe.id, &admin.id, None, "Marked as made from meal plan")
                .unwrap();
        let probe_entry = storage::add_cook_log_with_meta(
            "unassigned",
            &admin.id,
            Some(5),
            "Great crust",
            &storage::CookLogMeta {
                combustion_csv: Some("/uploads/test-autolink.csv".to_string()),
                cook_duration_sec: Some(1200),
                peak_temp_c: Some(56.5),
                ..Default::default()
            },
        )
        .unwrap();

        let summary = storage::link_unassigned_probe_cooks(12 * 3600).unwrap();
        assert!(summary.merged >= 1);

        let logs = storage::list_cook_logs(&recipe.id, &admin.id);
        let merged = logs.iter().find(|l| l.id == mp_entry.id).unwrap();
        assert_eq!(
            merged.combustion_csv.as_deref(),
            Some("/uploads/test-autolink.csv")
        );
        assert_eq!(merged.rating, Some(5));
        assert_eq!(merged.note, "Great crust");
        assert_eq!(merged.peak_temp_c, Some(56.5));

        let unassigned_left = storage::list_cook_logs("unassigned", &admin.id);
        assert!(!unassigned_left.iter().any(|l| l.id == probe_entry.id));

        // Cleanup
        let _ = storage::delete_cook_log(&mp_entry.id, &admin.id);
    }

    #[test]
    fn test_auto_link_same_recipe_probe_cook_to_meal_plan_log() {
        let _ = storage::db_init("", "admin@example.com");
        let admin = storage::find_user_by_email("admin@example.com").unwrap();

        let recipe = crate::models::Recipe {
            id: "auto-link-roast".to_string(),
            title: "Auto Link Roast".to_string(),
            owner_id: admin.id.clone(),
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&recipe).unwrap();

        let mp_entry =
            storage::add_cook_log(&recipe.id, &admin.id, None, "Marked as made from meal plan")
                .unwrap();
        let probe_entry = storage::add_cook_log_with_meta(
            &recipe.id,
            &admin.id,
            None,
            "Live probe session",
            &storage::CookLogMeta {
                combustion_csv: Some("/uploads/test-same-recipe.csv".to_string()),
                cook_duration_sec: Some(3600),
                peak_temp_c: Some(58.0),
                ..Default::default()
            },
        )
        .unwrap();

        let summary = storage::link_unassigned_probe_cooks(12 * 3600).unwrap();
        assert!(summary.merged >= 1);

        let logs = storage::list_cook_logs(&recipe.id, &admin.id);
        assert_eq!(logs.len(), 1);
        let merged = &logs[0];
        assert_eq!(merged.id, mp_entry.id);
        assert_eq!(
            merged.combustion_csv.as_deref(),
            Some("/uploads/test-same-recipe.csv")
        );
        assert_eq!(merged.note, "Marked as made from meal plan");
        assert_eq!(merged.peak_temp_c, Some(58.0));
        assert!(!logs.iter().any(|l| l.id == probe_entry.id));

        let _ = storage::delete_cook_log(&mp_entry.id, &admin.id);
    }

    #[test]
    fn test_recipe_tag_backfill_local_and_skip_existing() {
        let _ = storage::db_init("", "admin@example.com");
        let admin = storage::find_user_by_email("admin@example.com").unwrap();

        let quick_high_protein = crate::models::Recipe {
            id: "tag-backfill-quick-hp".to_string(),
            title: "Quick Chicken Bowl".to_string(),
            prep_time: Some("10 mins".to_string()),
            cook_time: Some("15 mins".to_string()),
            ingredients: vec!["2 chicken breasts".to_string()],
            nutrition: Some(crate::models::NutritionInfo {
                calories: Some(420.0),
                protein_g: Some(38.0),
                carbs_g: Some(12.0),
                ..Default::default()
            }),
            tags: vec![],
            owner_id: admin.id.clone(),
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&quick_high_protein).unwrap();

        let already_tagged = crate::models::Recipe {
            id: "tag-backfill-existing".to_string(),
            title: "Already Tagged Pasta".to_string(),
            tags: vec!["italian".to_string(), "dinner".to_string()],
            owner_id: admin.id,
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&already_tagged).unwrap();

        let s1 = storage::backfill_unprocessed_recipe_tags().unwrap();
        assert!(s1.already_tagged >= 1);
        assert!(s1.tagged_local >= 1);

        let updated = storage::read_recipe("tag-backfill-quick-hp").unwrap();
        assert!(updated.tags.contains(&"quick".to_string()));
        assert!(updated.tags.contains(&"high-protein".to_string()));
        assert!(updated.tags.contains(&"low-carb".to_string()));

        let s2 = storage::backfill_unprocessed_recipe_tags().unwrap();
        assert_eq!(s2.already_tagged, 0);
        assert_eq!(s2.tagged_local, 0);
    }

    #[test]
    fn test_backup_integrity_check_and_job_log_prune() {
        let _ = storage::db_init("", "admin@example.com");
        let backup = storage::create_db_backup().unwrap();
        let status = storage::verify_backup_integrity(&backup.filename).unwrap();
        assert_eq!(status.to_lowercase(), "ok");
        assert!(storage::verify_backup_integrity("../escape.db").is_err());
        let _ = storage::delete_db_backup(&backup.filename);

        let pruned = storage::prune_all_job_logs(100).unwrap();
        assert_eq!(pruned, 0);
    }
}
