use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

const MAX_READINGS_PER_PROBE: usize = 3600;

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
    pub probe_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipe_id: Option<String>,
    pub latest: LiveProbeReading,
    pub readings: Vec<LiveProbeReading>,
    pub updated_at_sec: u64,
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
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveProbeStateResponse {
    pub seq: u64,
    pub probes: Vec<LiveProbeSnapshot>,
}

struct InnerState {
    seq: u64,
    probes: HashMap<String, LiveProbeSnapshot>,
}

pub struct LiveProbeHub {
    inner: RwLock<InnerState>,
    notify: Arc<Notify>,
}

impl LiveProbeHub {
    fn new() -> Self {
        Self {
            inner: RwLock::new(InnerState {
                seq: 0,
                probes: HashMap::new(),
            }),
            notify: Arc::new(Notify::new()),
        }
    }

    pub fn global() -> &'static Self {
        static HUB: OnceLock<LiveProbeHub> = OnceLock::new();
        HUB.get_or_init(Self::new)
    }

    fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    pub fn push(&self, mut reading: LiveProbeReading) -> u64 {
        let now = Self::now_secs();
        if reading.probe_id.trim().is_empty() {
            reading.probe_id = "default".to_string();
        }
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        let seq = guard.seq + 1;
        guard.seq = seq;

        let entry = guard
            .probes
            .entry(reading.probe_id.clone())
            .or_insert_with(|| LiveProbeSnapshot {
                probe_id: reading.probe_id.clone(),
                recipe_id: reading.recipe_id.clone(),
                latest: reading.clone(),
                readings: Vec::new(),
                updated_at_sec: now,
            });

        if reading.timestamp_sec <= 0.0 {
            reading.timestamp_sec = if let Some(last) = entry.readings.last() {
                (now.saturating_sub(entry.updated_at_sec) as f64) + last.timestamp_sec
            } else {
                0.0
            };
        }
        if reading.recipe_id.is_some() {
            entry.recipe_id = reading.recipe_id.clone();
        }
        entry.latest = reading.clone();
        entry.updated_at_sec = now;
        entry.readings.push(reading);
        if entry.readings.len() > MAX_READINGS_PER_PROBE {
            let overflow = entry.readings.len() - MAX_READINGS_PER_PROBE;
            entry.readings.drain(0..overflow);
        }
        drop(guard);
        self.notify.notify_waiters();
        seq
    }

    pub fn clear(&self, probe_id: &str) -> u64 {
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        guard.seq += 1;
        let seq = guard.seq;
        if probe_id == "*" || probe_id.trim().is_empty() {
            guard.probes.clear();
        } else {
            guard.probes.remove(probe_id);
        }
        drop(guard);
        self.notify.notify_waiters();
        seq
    }

    pub fn snapshot(&self, probe_id: Option<&str>) -> LiveProbeStateResponse {
        let guard = self.inner.read().expect("live probe lock poisoned");
        let mut probes: Vec<LiveProbeSnapshot> = match probe_id {
            Some(id) if !id.trim().is_empty() => {
                guard.probes.get(id).cloned().into_iter().collect()
            }
            _ => guard.probes.values().cloned().collect(),
        };
        probes.sort_by_key(|a| std::cmp::Reverse(a.updated_at_sec));
        LiveProbeStateResponse {
            seq: guard.seq,
            probes,
        }
    }

    pub fn take_for_archive(&self, probe_id: &str) -> Option<LiveProbeSnapshot> {
        let mut guard = self.inner.write().expect("live probe lock poisoned");
        let snap = guard.probes.remove(probe_id)?;
        guard.seq += 1;
        drop(guard);
        self.notify.notify_waiters();
        Some(snap)
    }

    pub async fn wait_for_update(&self, since: u64, wait_secs: u64) -> LiveProbeStateResponse {
        let clamped = wait_secs.min(15);
        if clamped > 0 {
            let current_seq = { self.inner.read().expect("live probe lock poisoned").seq };
            if current_seq <= since {
                let notified = self.notify.notified();
                let _ = tokio::time::timeout(Duration::from_secs(clamped), notified).await;
            }
        }
        self.snapshot(None)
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

    #[test]
    fn test_hub_push_snapshot_archive_clear() {
        let hub = LiveProbeHub::new();
        let seq1 = hub.push(LiveProbeReading {
            probe_id: "probe-1".to_string(),
            recipe_id: Some("r1".to_string()),
            core_c: 22.5,
            surface_c: Some(45.0),
            ambient_c: Some(120.0),
            target_c: Some(54.0),
            battery_ok: Some(true),
            prediction_seconds: Some(900),
            prediction_state: Some("Predicting".to_string()),
            prediction_setpoint_c: Some(54.0),
            timestamp_sec: 0.0,
        });
        assert_eq!(seq1, 1);
        let snap = hub.snapshot(Some("probe-1"));
        assert_eq!(snap.probes.len(), 1);
        assert_eq!(snap.probes[0].readings.len(), 1);

        let csv = readings_to_csv(&snap.probes[0].readings);
        assert!(csv.contains("VirtualCoreTemperature"));
        assert!(csv.contains("22.50"));

        let archived = hub.take_for_archive("probe-1");
        assert!(archived.is_some());
        assert!(hub.snapshot(Some("probe-1")).probes.is_empty());

        hub.clear("*");
    }
}
