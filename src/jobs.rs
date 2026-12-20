use crate::storage;
use serde::{Deserialize, Serialize};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tracing::{error, info};

pub const JOB_SQLITE_BACKUP: &str = "sqlite_backup";
const DEFAULT_BACKUP_INTERVAL_HOURS: u64 = 24;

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

fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn get_job_view(id: &str) -> Option<ScheduledJobView> {
    if id != JOB_SQLITE_BACKUP {
        return None;
    }

    let enabled = !matches!(
        storage::get_setting("job_sqlite_backup_enabled").as_deref(),
        Some("false") | Some("0")
    );

    let interval_hours = storage::get_setting("job_sqlite_backup_interval_hours")
        .and_then(|v| v.parse::<u64>().ok())
        .map(|h| h.clamp(1, 720))
        .unwrap_or(DEFAULT_BACKUP_INTERVAL_HOURS);

    let last_run_epoch =
        storage::get_setting("job_sqlite_backup_last_run").and_then(|v| v.parse::<u64>().ok());

    let next_run_epoch = if enabled {
        let base = last_run_epoch.unwrap_or_else(now_epoch);
        Some(base + interval_hours * 3600)
    } else {
        None
    };

    let last_status = storage::get_setting("job_sqlite_backup_last_status");
    let last_error = storage::get_setting("job_sqlite_backup_last_error").filter(|s| !s.is_empty());

    Some(ScheduledJobView {
        id: JOB_SQLITE_BACKUP.to_string(),
        name: "SQLite Database Backup".to_string(),
        description: "Creates a consistent SQLite snapshot in data/backups using VACUUM INTO."
            .to_string(),
        enabled,
        interval_hours,
        last_run_epoch,
        next_run_epoch,
        last_status,
        last_error,
    })
}

pub fn list_jobs() -> Vec<ScheduledJobView> {
    get_job_view(JOB_SQLITE_BACKUP).into_iter().collect()
}

pub fn update_job(
    id: &str,
    enabled: Option<bool>,
    interval_hours: Option<u64>,
) -> Result<ScheduledJobView, String> {
    if id != JOB_SQLITE_BACKUP {
        return Err(format!("Unknown job: {id}"));
    }

    if let Some(en) = enabled {
        storage::set_setting(
            "job_sqlite_backup_enabled",
            if en { "true" } else { "false" },
        )
        .map_err(|e| format!("Failed to save enabled state: {e}"))?;
    }

    if let Some(hrs) = interval_hours {
        let clamped = hrs.clamp(1, 720);
        storage::set_setting("job_sqlite_backup_interval_hours", &clamped.to_string())
            .map_err(|e| format!("Failed to save interval: {e}"))?;
    }

    get_job_view(id).ok_or_else(|| "Job not found".to_string())
}

pub fn run_job_now(id: &str, actor: &str) -> Result<ScheduledJobView, String> {
    if id != JOB_SQLITE_BACKUP {
        return Err(format!("Unknown job: {id}"));
    }

    let ts = now_epoch();
    let _ = storage::set_setting("job_sqlite_backup_last_run", &ts.to_string());

    match storage::create_db_backup() {
        Ok(info) => {
            let status_msg = format!("ok ({}, {} bytes)", info.filename, info.size_bytes);
            let _ = storage::set_setting("job_sqlite_backup_last_status", "ok");
            let _ = storage::delete_setting("job_sqlite_backup_last_error");
            let _ = storage::append_audit_log(
                Some(actor),
                None,
                "job.backup.run",
                Some(&format!("Created backup {}", info.filename)),
            );
            info!("Scheduled job {} succeeded: {}", id, status_msg);
            get_job_view(id).ok_or_else(|| "Job not found".to_string())
        }
        Err(e) => {
            let msg = format!("{e}");
            let _ = storage::set_setting("job_sqlite_backup_last_status", "error");
            let _ = storage::set_setting("job_sqlite_backup_last_error", &msg);
            let _ = storage::append_audit_log(Some(actor), None, "job.backup.error", Some(&msg));
            error!("Scheduled job {} failed: {}", id, msg);
            Err(format!("Backup job failed: {msg}"))
        }
    }
}

/// Spawns a lightweight Tokio background loop that runs enabled scheduled jobs when due.
pub fn spawn_scheduler() {
    tokio::spawn(async move {
        // Seed initial last_run to now on very first boot so we don't duplicate immediately at startup
        if storage::get_setting("job_sqlite_backup_last_run").is_none() {
            let _ = storage::set_setting("job_sqlite_backup_last_run", &now_epoch().to_string());
        }

        let mut ticker = tokio::time::interval(Duration::from_secs(60));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            ticker.tick().await;
            if let Some(job) = get_job_view(JOB_SQLITE_BACKUP) {
                if job.enabled {
                    let due = match job.last_run_epoch {
                        Some(last) => now_epoch().saturating_sub(last) >= job.interval_hours * 3600,
                        None => true,
                    };
                    if due {
                        let _ = run_job_now(JOB_SQLITE_BACKUP, "scheduler");
                    }
                }
            }
        }
    });
    info!("Background job scheduler started (SQLite backup every 24h by default)");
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
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].id, JOB_SQLITE_BACKUP);

        // Disable and clamp interval high/low
        let updated = update_job(JOB_SQLITE_BACKUP, Some(false), Some(9999)).unwrap();
        assert!(!updated.enabled);
        assert_eq!(updated.interval_hours, 720);
        assert!(updated.next_run_epoch.is_none());

        let clamped_low = update_job(JOB_SQLITE_BACKUP, Some(true), Some(0)).unwrap();
        assert!(clamped_low.enabled);
        assert_eq!(clamped_low.interval_hours, 1);
        assert!(clamped_low.next_run_epoch.is_some());

        // Run now creates backup and records status ok
        let ran = run_job_now(JOB_SQLITE_BACKUP, "tester").unwrap();
        assert_eq!(ran.last_status.as_deref(), Some("ok"));
        assert!(ran.last_run_epoch.is_some());

        // Restore defaults
        let _ = update_job(JOB_SQLITE_BACKUP, Some(true), Some(24));
    }
}
