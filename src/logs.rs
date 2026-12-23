use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::{
        Arc, RwLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tracing_subscriber::Layer;
use tracing_subscriber::layer::Context;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub id: u64,
    pub timestamp: String,
    pub level: String,
    pub target: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct LogBuffer {
    max_entries: usize,
    counter: Arc<AtomicU64>,
    entries: Arc<RwLock<VecDeque<LogEntry>>>,
}

impl Default for LogBuffer {
    fn default() -> Self {
        Self::new(2000)
    }
}

pub fn format_unix_secs_rfc3339(secs: u64, millis: u32) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;

    // Howard Hinnant's civil_from_days
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };

    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z")
}

fn now_rfc3339() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_unix_secs_rfc3339(dur.as_secs(), dur.subsec_millis())
}

impl LogBuffer {
    pub fn new(max_entries: usize) -> Self {
        Self {
            max_entries,
            counter: Arc::new(AtomicU64::new(1)),
            entries: Arc::new(RwLock::new(VecDeque::with_capacity(max_entries))),
        }
    }

    pub fn push(&self, level: &str, target: &str, message: &str) {
        let id = self.counter.fetch_add(1, Ordering::Relaxed);
        let entry = LogEntry {
            id,
            timestamp: now_rfc3339(),
            level: level.to_uppercase(),
            target: target.to_string(),
            message: message.to_string(),
        };

        if let Ok(mut lock) = self.entries.write() {
            if lock.len() >= self.max_entries {
                lock.pop_front();
            }
            lock.push_back(entry);
        }
    }

    pub fn get_entries(
        &self,
        limit: usize,
        min_level: Option<&str>,
        target_filter: Option<&str>,
        search: Option<&str>,
    ) -> Vec<LogEntry> {
        let Ok(lock) = self.entries.read() else {
            return Vec::new();
        };

        let search_term = search
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());

        let target_term = target_filter
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty() && s != "all");

        let min_rank = match min_level.map(|s| s.trim().to_uppercase()).as_deref() {
            Some("ERROR") => 4,
            Some("WARN") => 3,
            Some("INFO") => 2,
            Some("DEBUG") => 1,
            Some("TRACE") => 0,
            _ => 0,
        };

        let level_rank = |lvl: &str| match lvl {
            "ERROR" => 4,
            "WARN" => 3,
            "INFO" => 2,
            "DEBUG" => 1,
            _ => 0,
        };

        let mut entries: Vec<LogEntry> = lock
            .iter()
            .rev()
            .filter(|e| level_rank(&e.level) >= min_rank)
            .filter(|e| {
                if let Some(ref tf) = target_term {
                    e.target.to_lowercase().contains(tf)
                } else {
                    true
                }
            })
            .filter(|e| {
                if let Some(ref st) = search_term {
                    e.message.to_lowercase().contains(st)
                        || e.target.to_lowercase().contains(st)
                        || e.level.to_lowercase().contains(st)
                } else {
                    true
                }
            })
            .take(limit)
            .cloned()
            .collect();
        entries.reverse();
        entries
    }

    pub fn clear(&self) {
        if let Ok(mut lock) = self.entries.write() {
            lock.clear();
        }
    }

    pub fn count(&self) -> usize {
        self.entries.read().map(|l| l.len()).unwrap_or(0)
    }

    pub fn targets(&self) -> Vec<String> {
        let Ok(lock) = self.entries.read() else {
            return Vec::new();
        };
        let mut set = std::collections::BTreeSet::new();
        for e in lock.iter() {
            set.insert(e.target.clone());
        }
        set.into_iter().collect()
    }
}

struct MessageVisitor {
    message: String,
    fields: Vec<String>,
}

impl tracing::field::Visit for MessageVisitor {
    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            self.message = format!("{value:?}");
        } else {
            self.fields.push(format!("{}={value:?}", field.name()));
        }
    }

    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        if field.name() == "message" {
            self.message = value.to_string();
        } else {
            self.fields.push(format!("{}={value}", field.name()));
        }
    }
}

pub struct LogBufferLayer {
    buffer: LogBuffer,
}

impl LogBufferLayer {
    pub fn new(buffer: LogBuffer) -> Self {
        Self { buffer }
    }
}

impl<S: tracing::Subscriber> Layer<S> for LogBufferLayer {
    fn on_event(&self, event: &tracing::Event<'_>, _ctx: Context<'_, S>) {
        let meta = event.metadata();
        let mut visitor = MessageVisitor {
            message: String::new(),
            fields: Vec::new(),
        };
        event.record(&mut visitor);

        let full_message = if visitor.fields.is_empty() {
            visitor.message
        } else if visitor.message.is_empty() {
            visitor.fields.join(" ")
        } else {
            format!("{} ({})", visitor.message, visitor.fields.join(", "))
        };

        self.buffer
            .push(meta.level().as_str(), meta.target(), &full_message);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_log_buffer_push_filter_evict_and_clear() {
        let buf = LogBuffer::new(3);
        assert_eq!(buf.count(), 0);
        assert!(buf.targets().is_empty());

        buf.push("debug", "mod_a", "debug msg");
        buf.push("info", "mod_a", "hello world");
        buf.push("warn", "mod_b", "disk almost full");
        assert_eq!(buf.count(), 3);

        // Evicts oldest ("debug msg") when max_entries (3) is reached
        buf.push("error", "mod_c", "boom happened");
        assert_eq!(buf.count(), 3);

        let all = buf.get_entries(10, None, None, None);
        assert_eq!(all.len(), 3);
        // Chronological order (oldest at top, newest at bottom)
        assert_eq!(all[0].level, "INFO");
        assert_eq!(all[2].level, "ERROR");
        assert_eq!(all[2].message, "boom happened");

        // Level filter
        let warns = buf.get_entries(10, Some("WARN"), None, None);
        assert_eq!(warns.len(), 2);
        let errs = buf.get_entries(10, Some("ERROR"), None, None);
        assert_eq!(errs.len(), 1);

        // Target filter
        let mod_b = buf.get_entries(10, None, Some("mod_b"), None);
        assert_eq!(mod_b.len(), 1);
        assert_eq!(mod_b[0].target, "mod_b");

        // Search filter
        let found = buf.get_entries(10, None, None, Some("BOOM"));
        assert_eq!(found.len(), 1);

        // Targets list is sorted & deduplicated
        assert_eq!(buf.targets(), vec!["mod_a", "mod_b", "mod_c"]);

        buf.clear();
        assert_eq!(buf.count(), 0);
    }

    #[test]
    fn test_format_unix_secs_rfc3339() {
        assert_eq!(format_unix_secs_rfc3339(0, 0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_unix_secs_rfc3339(1_700_000_000, 123),
            "2023-11-14T22:13:20.123Z"
        );
    }
}
