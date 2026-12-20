use std::collections::HashMap;
use std::fs;
use std::path::Path;

fn parse_cargo_lock(path: &Path) -> HashMap<String, String> {
    let mut versions = HashMap::new();
    let Ok(content) = fs::read_to_string(path) else {
        return versions;
    };

    let mut in_package = false;
    let mut current_name: Option<String> = None;

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed == "[[package]]" {
            in_package = true;
            current_name = None;
            continue;
        }
        if trimmed.starts_with('[') {
            in_package = false;
            current_name = None;
            continue;
        }
        if !in_package {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("name = \"")
            && let Some(name) = rest.strip_suffix('"')
        {
            current_name = Some(name.to_string());
        } else if let Some(rest) = trimmed.strip_prefix("version = \"")
            && let (Some(version), Some(name)) = (rest.strip_suffix('"'), current_name.take())
        {
            versions.entry(name).or_insert_with(|| version.to_string());
        }
    }

    versions
}

fn parse_package_json_version(content: &str, pkg: &str) -> Option<String> {
    let needle = format!("\"{pkg}\"");
    for line in content.lines() {
        let trimmed = line.trim();
        let Some(after_key) = trimmed.strip_prefix(&needle) else {
            continue;
        };
        let after_colon = after_key.trim_start().strip_prefix(':')?.trim_start();
        let rest = after_colon.strip_prefix('"')?;
        let end = rest.find('"')?;
        let raw = &rest[..end];
        let cleaned = raw.trim_start_matches(['^', '~', '=', '>', '<', ' ']);
        if !cleaned.is_empty() {
            return Some(cleaned.to_string());
        }
    }
    None
}

fn emit_env(key: &str, value: Option<&str>) {
    if let Some(v) = value
        && !v.is_empty()
    {
        println!("cargo:rustc-env={key}={v}");
    }
}

fn main() {
    println!("cargo:rerun-if-changed=Cargo.lock");
    println!("cargo:rerun-if-changed=frontend/package.json");

    let cargo_versions = parse_cargo_lock(Path::new("Cargo.lock"));
    let rust_crates = [
        ("COMP_AXUM", "axum"),
        ("COMP_TOKIO", "tokio"),
        ("COMP_RUSQLITE", "rusqlite"),
        ("COMP_ASKAMA", "askama"),
        ("COMP_REQWEST", "reqwest"),
        ("COMP_WEBAUTHN", "webauthn-rs"),
        ("COMP_AMMONIA", "ammonia"),
        ("COMP_ZIP", "zip"),
    ];
    for (env_key, crate_name) in rust_crates {
        emit_env(env_key, cargo_versions.get(crate_name).map(String::as_str));
    }

    if let Ok(pkg_json) = fs::read_to_string(Path::new("frontend/package.json")) {
        let js_pkgs = [
            ("COMP_REACT", "react"),
            ("COMP_VITE", "vite"),
            ("COMP_TYPESCRIPT", "typescript"),
            ("COMP_CHARTJS", "chart.js"),
            ("COMP_LUCIDE", "lucide-react"),
        ];
        for (env_key, pkg_name) in js_pkgs {
            let ver = parse_package_json_version(&pkg_json, pkg_name);
            emit_env(env_key, ver.as_deref());
        }
    }
}
