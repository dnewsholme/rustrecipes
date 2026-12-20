use crate::storage;
use serde::{Deserialize, Serialize};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tracing::{error, info};

pub const JOB_SQLITE_BACKUP: &str = "sqlite_backup";
pub const JOB_THUMBNAIL_BACKFILL: &str = "thumbnail_backfill";

const DEFAULT_BACKUP_INTERVAL_HOURS: u64 = 24;
const DEFAULT_THUMBNAIL_INTERVAL_HOURS: u64 = 3;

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
    [JOB_SQLITE_BACKUP, JOB_THUMBNAIL_BACKFILL]
        .into_iter()
        .filter_map(get_job_view)
        .collect()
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
        if storage::get_setting("job_sqlite_backup_last_run").is_none() {
            let _ = storage::set_setting("job_sqlite_backup_last_run", &now_epoch().to_string());
        }

        // Run thumbnail backfill once on first startup so existing images get resized right away
        if storage::get_setting("job_thumbnail_backfill_last_run").is_none()
            && let Some(job) = get_job_view(JOB_THUMBNAIL_BACKFILL)
            && job.enabled
        {
            let _ = run_job_now(JOB_THUMBNAIL_BACKFILL, "scheduler");
        }

        let mut ticker = tokio::time::interval(Duration::from_secs(60));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            ticker.tick().await;
            for job_id in [JOB_SQLITE_BACKUP, JOB_THUMBNAIL_BACKFILL] {
                if let Some(job) = get_job_view(job_id)
                    && job.enabled
                {
                    let due = match job.last_run_epoch {
                        Some(last) => now_epoch().saturating_sub(last) >= job.interval_hours * 3600,
                        None => true,
                    };
                    if due {
                        let _ = run_job_now(job_id, "scheduler");
                    }
                }
            }
        }
    });
    info!(
        "Background job scheduler started (SQLite backup every 24h, thumbnail backfill every 3h)"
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
        assert_eq!(jobs.len(), 2);
        assert!(
            jobs.iter()
                .any(|j| j.id == JOB_SQLITE_BACKUP && j.interval_hours == 24)
        );
        assert!(
            jobs.iter()
                .any(|j| j.id == JOB_THUMBNAIL_BACKFILL && j.interval_hours == 3)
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

        // Run both jobs now and verify status ok
        let ran = run_job_now(JOB_SQLITE_BACKUP, "tester").unwrap();
        assert_eq!(ran.last_status.as_deref(), Some("ok"));
        assert!(ran.last_run_epoch.is_some());

        let thumb_ran = run_job_now(JOB_THUMBNAIL_BACKFILL, "tester").unwrap();
        assert_eq!(thumb_ran.last_status.as_deref(), Some("ok"));
        assert!(thumb_ran.last_run_epoch.is_some());

        // Restore defaults
        let _ = update_job(JOB_SQLITE_BACKUP, Some(true), Some(24));
        let _ = update_job(JOB_THUMBNAIL_BACKFILL, Some(true), Some(3));
    }
}
