use crate::storage;
use serde::{Deserialize, Serialize};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tracing::{error, info};

pub const JOB_SQLITE_BACKUP: &str = "sqlite_backup";
pub const JOB_THUMBNAIL_BACKFILL: &str = "thumbnail_backfill";
pub const JOB_RECIPE_ENTITY_CLEANUP: &str = "recipe_entity_cleanup";
pub const JOB_EXPIRED_TOKEN_CLEANUP: &str = "expired_token_cleanup";
pub const JOB_ORPHANED_UPLOAD_CLEANUP: &str = "orphaned_upload_cleanup";
pub const JOB_SQLITE_OPTIMIZE: &str = "sqlite_optimize";
pub const JOB_EXTERNAL_IMAGE_CACHE: &str = "external_image_cache";
pub const JOB_AUDIT_LOG_PRUNE: &str = "audit_log_prune";

const DEFAULT_BACKUP_INTERVAL_HOURS: u64 = 24;
const DEFAULT_THUMBNAIL_INTERVAL_HOURS: u64 = 3;
const DEFAULT_ENTITY_CLEANUP_INTERVAL_HOURS: u64 = 6;
const DEFAULT_EXPIRED_CLEANUP_INTERVAL_HOURS: u64 = 24;
const DEFAULT_ORPHAN_CLEANUP_INTERVAL_HOURS: u64 = 168;
const DEFAULT_SQLITE_OPTIMIZE_INTERVAL_HOURS: u64 = 24;
const DEFAULT_EXTERNAL_IMAGE_INTERVAL_HOURS: u64 = 12;
const DEFAULT_AUDIT_PRUNE_INTERVAL_HOURS: u64 = 24;
const DEFAULT_AUDIT_LOG_KEEP_MAX: usize = 5000;

const ALL_JOBS: [&str; 8] = [
    JOB_SQLITE_BACKUP,
    JOB_THUMBNAIL_BACKFILL,
    JOB_RECIPE_ENTITY_CLEANUP,
    JOB_EXPIRED_TOKEN_CLEANUP,
    JOB_ORPHANED_UPLOAD_CLEANUP,
    JOB_SQLITE_OPTIMIZE,
    JOB_EXTERNAL_IMAGE_CACHE,
    JOB_AUDIT_LOG_PRUNE,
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
            description: "Creates a consistent SQLite snapshot in data/backups using VACUUM INTO.",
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

pub fn run_job_now(id: &str, actor: &str) -> Result<ScheduledJobView, String> {
    if job_meta(id).is_none() {
        return Err(format!("Unknown job: {id}"));
    }

    let ts = now_epoch();
    let _ = storage::set_setting(&format!("job_{id}_last_run"), &ts.to_string());

    let outcome: Result<String, String> = match id {
        JOB_SQLITE_BACKUP => storage::create_db_backup()
            .map(|info| {
                let keep = storage::get_setting("job_sqlite_backup_retention")
                    .and_then(|v| v.parse::<usize>().ok())
                    .map(|k| k.clamp(1, 365))
                    .unwrap_or(14);
                let pruned = storage::prune_old_backups(keep);
                if pruned > 0 {
                    format!(
                        "Created backup {} ({} bytes), pruned {} old backup(s) (retention={})",
                        info.filename, info.size_bytes, pruned, keep
                    )
                } else {
                    format!(
                        "Created backup {} ({} bytes, retention={})",
                        info.filename, info.size_bytes, keep
                    )
                }
            })
            .map_err(|e| format!("Backup job failed: {e}")),
        JOB_THUMBNAIL_BACKFILL => storage::backfill_thumbnails()
            .map(|s| {
                format!(
                    "Scanned {} images: created {}, skipped {}, failed {}",
                    s.scanned, s.created, s.skipped, s.failed
                )
            })
            .map_err(|e| format!("Thumbnail backfill failed: {e}")),
        JOB_RECIPE_ENTITY_CLEANUP => storage::cleanup_unprocessed_recipe_entities()
            .map(|s| {
                format!(
                    "Scanned {} unprocessed recipe(s): updated {}, unchanged {}, failed {}",
                    s.scanned, s.updated, s.unchanged, s.failed
                )
            })
            .map_err(|e| format!("Recipe entity cleanup failed: {e}")),
        JOB_EXPIRED_TOKEN_CLEANUP => storage::cleanup_expired_tokens_and_shares()
            .map(|s| {
                format!(
                    "Removed {} expired oauth token(s), {} auth code(s), {} share link(s)",
                    s.oauth_tokens, s.oauth_codes, s.recipe_shares
                )
            })
            .map_err(|e| format!("Expired token cleanup failed: {e}")),
        JOB_ORPHANED_UPLOAD_CLEANUP => storage::cleanup_orphaned_uploads()
            .map(|s| {
                format!(
                    "Scanned {} file(s): removed {} orphaned upload(s) and {} thumbnail(s)",
                    s.scanned, s.removed_uploads, s.removed_thumbs
                )
            })
            .map_err(|e| format!("Orphaned upload cleanup failed: {e}")),
        JOB_SQLITE_OPTIMIZE => {
            storage::optimize_sqlite_db().map_err(|e| format!("SQLite optimize failed: {e}"))
        }
        JOB_EXTERNAL_IMAGE_CACHE => storage::backfill_external_recipe_images()
            .map(|s| {
                format!(
                    "Scanned {} external image(s): cached {}, failed {}",
                    s.scanned, s.cached, s.failed
                )
            })
            .map_err(|e| format!("External image cache backfill failed: {e}")),
        JOB_AUDIT_LOG_PRUNE => storage::prune_audit_logs(DEFAULT_AUDIT_LOG_KEEP_MAX)
            .map(|removed| {
                format!(
                    "Pruned {removed} old audit log row(s) (keep max={DEFAULT_AUDIT_LOG_KEEP_MAX})"
                )
            })
            .map_err(|e| format!("Audit log prune failed: {e}")),
        _ => Err(format!("Unknown job: {id}")),
    };

    match outcome {
        Ok(detail) => {
            let _ = storage::set_setting(&format!("job_{id}_last_status"), "ok");
            let _ = storage::delete_setting(&format!("job_{id}_last_error"));
            let _ = storage::append_audit_log(
                Some(actor),
                None,
                &format!("job.{id}.run"),
                Some(&detail),
            );
            info!("Scheduled job {} succeeded: {}", id, detail);
            get_job_view(id).ok_or_else(|| "Job not found".to_string())
        }
        Err(msg) => {
            let _ = storage::set_setting(&format!("job_{id}_last_status"), "error");
            let _ = storage::set_setting(&format!("job_{id}_last_error"), &msg);
            let _ = storage::append_audit_log(
                Some(actor),
                None,
                &format!("job.{id}.error"),
                Some(&msg),
            );
            error!("Scheduled job {} failed: {}", id, msg);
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
            JOB_EXPIRED_TOKEN_CLEANUP,
            JOB_ORPHANED_UPLOAD_CLEANUP,
            JOB_SQLITE_OPTIMIZE,
            JOB_EXTERNAL_IMAGE_CACHE,
            JOB_AUDIT_LOG_PRUNE,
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
}
