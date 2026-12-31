#![recursion_limit = "256"]
#![allow(clippy::collapsible_if)]
mod api;
mod conversions;
mod email;
mod importer;
mod jobs;
mod live_probe;
mod logs;
mod mcp;
mod mcp_oauth;
mod mfa;
mod models;
mod nutrition;
pub mod openapi;
mod passkeys;
mod rate_limit;
mod storage;

static LOG_FILTER_HANDLE: std::sync::OnceLock<
    tracing_subscriber::reload::Handle<tracing_subscriber::EnvFilter, tracing_subscriber::Registry>,
> = std::sync::OnceLock::new();

pub(crate) fn set_runtime_log_level(level: &str) {
    if let Some(handle) = LOG_FILTER_HANDLE.get() {
        let l = level.trim().to_lowercase();
        let filter =
            tracing_subscriber::EnvFilter::new(format!("recipemanager={l},tower_http={l}"));
        let _ = handle.reload(filter);
    }
}

/// Serves `/manifest.json` dynamically with site branding, explicit base-relative URLs,
/// and Android compatibility (omitting desktop-only `file_handlers` on Android).
async fn dynamic_manifest_json(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    let base_raw = std::fs::read_to_string("frontend/dist/manifest.json")
        .or_else(|_| std::fs::read_to_string("frontend/public/manifest.json"))
        .unwrap_or_else(|_| include_str!("../frontend/public/manifest.json").to_string());
    let mut json: serde_json::Value =
        serde_json::from_str(&base_raw).unwrap_or_else(|_| serde_json::json!({}));

    let base_href = if state.app_base.is_empty() {
        "/".to_string()
    } else {
        format!("{}/", state.app_base.trim_end_matches('/'))
    };
    let resolve_rel = |p: &str| -> String {
        if p.starts_with("http://") || p.starts_with("https://") || p.starts_with('/') {
            p.to_string()
        } else {
            let trimmed = p.strip_prefix("./").unwrap_or(p);
            format!("{}{}", base_href, trimmed)
        }
    };

    json["id"] = serde_json::Value::String(base_href.clone());
    json["start_url"] = serde_json::Value::String(base_href.clone());
    json["scope"] = serde_json::Value::String(base_href.clone());

    if let Some(icons) = json.get_mut("icons").and_then(|v| v.as_array_mut()) {
        for icon in icons.iter_mut() {
            if let Some(src) = icon.get("src").and_then(|v| v.as_str()) {
                icon["src"] = serde_json::Value::String(resolve_rel(src));
            }
        }
    }
    if let Some(shortcuts) = json.get_mut("shortcuts").and_then(|v| v.as_array_mut()) {
        for sc in shortcuts.iter_mut() {
            if let Some(url) = sc.get("url").and_then(|v| v.as_str()) {
                sc["url"] = serde_json::Value::String(resolve_rel(url));
            }
            if let Some(icons) = sc.get_mut("icons").and_then(|v| v.as_array_mut()) {
                for icon in icons.iter_mut() {
                    if let Some(src) = icon.get("src").and_then(|v| v.as_str()) {
                        icon["src"] = serde_json::Value::String(resolve_rel(src));
                    }
                }
            }
        }
    }
    if let Some(action) = json
        .get("share_target")
        .and_then(|st| st.get("action"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
    {
        let rel = resolve_rel(&action);
        let resolved = if let Some(origin) = std::env::var("PUBLIC_ORIGIN")
            .ok()
            .or_else(|| std::env::var("WEBAUTHN_RP_ORIGIN").ok())
            .and_then(|v| {
                let p = url::Url::parse(v.trim()).ok()?;
                if !matches!(p.scheme(), "http" | "https") {
                    return None;
                }
                let h = p.host_str()?;
                let port = p.port().map(|n| format!(":{n}")).unwrap_or_default();
                Some(format!("{}://{}{}", p.scheme(), h, port))
            })
            .filter(|_| !cfg!(test))
        {
            format!("{origin}{rel}")
        } else {
            let host = headers
                .get("x-forwarded-host")
                .or_else(|| headers.get(axum::http::header::HOST))
                .and_then(|v| v.to_str().ok())
                .map(|s| s.split(',').next().unwrap_or(s).trim())
                .filter(|s| mcp_oauth::is_safe_host_header(s));
            let proto = headers
                .get("x-forwarded-proto")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.split(',').next().unwrap_or(s).trim())
                .filter(|s| *s == "http" || *s == "https")
                .unwrap_or("https");
            if let Some(h) = host {
                format!("{proto}://{h}{rel}")
            } else {
                rel
            }
        };
        json["share_target"]["action"] = serde_json::Value::String(resolved);
    }

    let user_agent = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if user_agent.contains("android") {
        // Android Chrome does not support desktop-only `file_handlers`; keep `share_target`.
        if let Some(obj) = json.as_object_mut() {
            obj.remove("file_handlers");
        }
    } else if let Some(handlers) = json.get_mut("file_handlers").and_then(|v| v.as_array_mut()) {
        for handler in handlers.iter_mut() {
            if let Some(action) = handler.get("action").and_then(|v| v.as_str()) {
                handler["action"] = serde_json::Value::String(resolve_rel(action));
            }
        }
    }

    if let Some(title) = storage::get_setting("site_title").filter(|s| !s.trim().is_empty()) {
        json["name"] = serde_json::Value::String(title.clone());
        json["short_name"] = serde_json::Value::String(title);
    }
    if let Some(accent) = storage::get_setting("site_accent_color").filter(|s| !s.trim().is_empty())
    {
        let hex = match accent.trim().to_ascii_lowercase().as_str() {
            "emerald" => Some("#10b981"),
            "teal" => Some("#14b8a6"),
            "blue" => Some("#3b82f6"),
            "violet" => Some("#8b5cf6"),
            "rose" => Some("#f43f5e"),
            "orange" => Some("#f97316"),
            "amber" => Some("#f59e0b"),
            other if other.starts_with('#') && (other.len() == 4 || other.len() == 7) => {
                Some(accent.trim())
            }
            _ => None,
        };
        if let Some(c) = hex {
            json["theme_color"] = serde_json::Value::String(c.to_string());
        }
    }
    if let Some(logo) = storage::get_setting("site_logo_url").filter(|s| !s.trim().is_empty()) {
        let logo_lower = logo.to_ascii_lowercase();
        let icon_type = if logo_lower.ends_with(".svg") {
            "image/svg+xml"
        } else if logo_lower.ends_with(".webp") {
            "image/webp"
        } else if logo_lower.ends_with(".jpg") || logo_lower.ends_with(".jpeg") {
            "image/jpeg"
        } else {
            "image/png"
        };
        if let Some(icons) = json.get_mut("icons").and_then(|v| v.as_array_mut()) {
            icons.insert(
                0,
                serde_json::json!({
                    "src": resolve_rel(&logo),
                    "sizes": "any",
                    "type": icon_type,
                    "purpose": "any"
                }),
            );
        }
    }

    (
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/manifest+json; charset=utf-8",
            ),
            (
                axum::http::header::CACHE_CONTROL,
                "no-store, no-cache, must-revalidate",
            ),
        ],
        json.to_string(),
    )
}

use askama::Template;
use axum::{
    Form, Router,
    extract::Request,
    extract::{DefaultBodyLimit, FromRef, Multipart, Path, Query, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{Html, IntoResponse, Json, Redirect, Response},
    routing::{delete, get, post},
};
use axum_extra::extract::cookie::{Cookie, Key, PrivateCookieJar, SameSite};
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::net::SocketAddr;
use tower_http::{
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};
use tracing::{error, info, warn};

#[derive(Clone)]
struct GoogleOauthConfig {
    client_id: String,
    client_secret: String,
    redirect_uri: String,
    #[allow(dead_code)]
    admin_email: String,
}

#[derive(Clone, Debug)]
struct OidcConfig {
    provider_name: String,
    client_id: String,
    client_secret: String,
    redirect_uri: String,
    scopes: String,
    admin_group: String,
    issuer_url: Option<String>,
    auth_url: Option<String>,
    token_url: Option<String>,
    userinfo_url: Option<String>,
}

fn resolve_oidc_admin_group() -> String {
    std::env::var("OIDC_ADMIN_GROUP")
        .or_else(|_| std::env::var("OIDC_ADMINS_GROUP"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "admins".to_string())
}

#[derive(Deserialize, Debug, Clone)]
struct OidcDiscoveryDocument {
    #[allow(dead_code)]
    issuer: Option<String>,
    authorization_endpoint: String,
    token_endpoint: String,
    userinfo_endpoint: Option<String>,
    jwks_uri: Option<String>,
}

async fn fetch_oidc_discovery(issuer_url: &str) -> Result<OidcDiscoveryDocument, String> {
    let discovery_url = if issuer_url.ends_with("/.well-known/openid-configuration") {
        issuer_url.to_string()
    } else {
        format!(
            "{}/.well-known/openid-configuration",
            issuer_url.trim_end_matches('/')
        )
    };

    let (_, bytes) = importer::ssrf_safe_get_bytes(
        &discovery_url,
        None,
        Some("RecipeManager/1.0"),
        10,
        1024 * 1024,
        false,
    )
    .await
    .map_err(|e| format!("Failed to contact OIDC discovery endpoint: {e}"))?;

    serde_json::from_slice::<OidcDiscoveryDocument>(&bytes)
        .map_err(|_| "Failed to parse OIDC discovery document".to_string())
}

fn jwks_cache() -> &'static std::sync::Mutex<
    std::collections::HashMap<String, (jsonwebtoken::jwk::JwkSet, std::time::Instant)>,
> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<
            std::collections::HashMap<String, (jsonwebtoken::jwk::JwkSet, std::time::Instant)>,
        >,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

async fn fetch_oidc_jwks(jwks_uri: &str) -> Result<jsonwebtoken::jwk::JwkSet, String> {
    const JWKS_TTL: std::time::Duration = std::time::Duration::from_secs(3600);
    if let Ok(cache) = jwks_cache().lock()
        && let Some((set, fetched_at)) = cache.get(jwks_uri)
        && fetched_at.elapsed() < JWKS_TTL
    {
        return Ok(set.clone());
    }
    let (_, bytes) = importer::ssrf_safe_get_bytes(
        jwks_uri,
        None,
        Some("RecipeManager/1.0"),
        10,
        2 * 1024 * 1024,
        false,
    )
    .await
    .map_err(|e| format!("Failed to fetch JWKS: {e}"))?;
    let jwks: jsonwebtoken::jwk::JwkSet =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid JWKS JSON".to_string())?;
    if let Ok(mut cache) = jwks_cache().lock() {
        cache.insert(
            jwks_uri.to_string(),
            (jwks.clone(), std::time::Instant::now()),
        );
    }
    Ok(jwks)
}

fn verify_jwt_with_jwks<T: serde::de::DeserializeOwned>(
    token: &str,
    jwks: &jsonwebtoken::jwk::JwkSet,
    expected_issuer: Option<&str>,
    expected_aud: &str,
) -> Result<T, String> {
    let header =
        jsonwebtoken::decode_header(token).map_err(|_| "Malformed JWT header".to_string())?;
    // Reject alg: "none" and unsupported HMAC algorithms with JWKS
    if matches!(
        header.alg,
        jsonwebtoken::Algorithm::HS256
            | jsonwebtoken::Algorithm::HS384
            | jsonwebtoken::Algorithm::HS512
    ) {
        return Err("Symmetric JWT algorithm not permitted with JWKS".to_string());
    }
    let jwk = if let Some(ref kid) = header.kid {
        jwks.find(kid)
            .ok_or_else(|| "No matching JWK found for token kid".to_string())?
    } else if jwks.keys.len() == 1 {
        &jwks.keys[0]
    } else {
        return Err("JWT missing kid and multiple JWKs present".to_string());
    };
    let decoding_key = jsonwebtoken::DecodingKey::from_jwk(jwk)
        .map_err(|_| "Invalid JWK for token verification".to_string())?;
    let mut validation = jsonwebtoken::Validation::new(header.alg);
    validation.set_audience(&[expected_aud]);
    if let Some(iss) = expected_issuer.filter(|s| !s.trim().is_empty()) {
        validation.set_issuer(&[iss.trim_end_matches('/'), iss]);
    }
    validation.validate_exp = true;
    validation.set_required_spec_claims(&["exp", "iss", "aud", "iat"]);
    jsonwebtoken::decode::<T>(token, &decoding_key, &validation)
        .map(|data| data.claims)
        .map_err(|e| format!("JWT verification failed: {e}"))
}

fn seen_logout_jtis()
-> &'static std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>> {
    static JTIS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    > = std::sync::OnceLock::new();
    JTIS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn record_logout_jti(jti: &str) -> bool {
    const JTI_TTL: std::time::Duration = std::time::Duration::from_secs(3600);
    const MAX_JTIS: usize = 5000;
    let Ok(mut map) = seen_logout_jtis().lock() else {
        return true;
    };
    let now = std::time::Instant::now();
    map.retain(|_, seen| now.duration_since(*seen) < JTI_TTL);
    if map.contains_key(jti) {
        return false;
    }
    if map.len() >= MAX_JTIS
        && let Some(oldest) = map.iter().min_by_key(|(_, t)| **t).map(|(k, _)| k.clone())
    {
        map.remove(&oldest);
    }
    map.insert(jti.to_string(), now);
    true
}

impl OidcConfig {
    async fn resolve_endpoints(&self) -> Result<(String, String, Option<String>), String> {
        let auth = self.auth_url.clone();
        let token = self.token_url.clone();
        let userinfo = self.userinfo_url.clone();

        if let (Some(a), Some(t)) = (&auth, &token) {
            return Ok((a.clone(), t.clone(), userinfo));
        }

        if let Some(ref issuer) = self.issuer_url {
            let doc = fetch_oidc_discovery(issuer).await?;
            let a = auth.unwrap_or(doc.authorization_endpoint);
            let t = token.unwrap_or(doc.token_endpoint);
            let u = userinfo.or(doc.userinfo_endpoint);
            return Ok((a, t, u));
        }

        Err("Neither complete OIDC endpoints nor issuer URL was provided".to_string())
    }
}

type PasskeyStateMap<T> = std::sync::Arc<
    std::sync::Mutex<std::collections::HashMap<String, (String, T, std::time::Instant)>>,
>;

#[derive(Clone)]
struct AppState {
    key: Key,
    password_hash: String,
    app_base: &'static str,
    google_oauth: Option<GoogleOauthConfig>,
    oidc: Option<OidcConfig>,
    webauthn: std::sync::Arc<webauthn_rs::Webauthn>,
    reg_states: PasskeyStateMap<webauthn_rs::prelude::PasskeyRegistration>,
    auth_states: PasskeyStateMap<webauthn_rs::prelude::PasskeyAuthentication>,
    /// Bearer token granting admin API access. `None` disables token auth.
    api_token: Option<String>,
    /// In-memory ring buffer capturing tracing events for the Admin Logs UI.
    log_buffer: logs::LogBuffer,
}

impl AppState {
    /// Returns the effective Google OAuth config, preferring DB-stored admin settings over env-var defaults.
    pub(crate) fn effective_google_oauth(&self) -> Option<GoogleOauthConfig> {
        let base = self.google_oauth.clone();
        let db_client_id =
            storage::get_setting("google_client_id").filter(|s| !s.trim().is_empty());
        let db_secret =
            storage::get_setting("google_client_secret").filter(|s| !s.trim().is_empty());
        let db_redirect =
            storage::get_setting("google_redirect_uri").filter(|s| !s.trim().is_empty());
        if db_client_id.is_none() && db_secret.is_none() && db_redirect.is_none() {
            return base;
        }
        let client_id = db_client_id.or_else(|| base.as_ref().map(|b| b.client_id.clone()))?;
        let client_secret = db_secret
            .or_else(|| base.as_ref().map(|b| b.client_secret.clone()))
            .filter(|s| !s.trim().is_empty())?;
        let redirect_uri = db_redirect
            .or_else(|| base.as_ref().map(|b| b.redirect_uri.clone()))
            .unwrap_or_default();
        let admin_email = base
            .map(|b| b.admin_email)
            .unwrap_or_else(|| std::env::var("ADMIN_EMAIL").unwrap_or_default());
        Some(GoogleOauthConfig {
            client_id,
            client_secret,
            redirect_uri,
            admin_email,
        })
    }

    /// Returns the effective OIDC config, preferring DB-stored admin settings over env-var defaults.
    pub(crate) fn effective_oidc(&self) -> Option<OidcConfig> {
        let db_enabled = storage::get_setting("oidc_enabled");
        if db_enabled.as_deref() == Some("false") || db_enabled.as_deref() == Some("0") {
            return None;
        }
        let base = self.oidc.clone();
        let db_client_id = storage::get_setting("oidc_client_id").filter(|s| !s.trim().is_empty());
        let db_issuer = storage::get_setting("oidc_issuer_url").filter(|s| !s.trim().is_empty());
        let db_auth = storage::get_setting("oidc_auth_url").filter(|s| !s.trim().is_empty());
        let db_token = storage::get_setting("oidc_token_url").filter(|s| !s.trim().is_empty());
        let db_userinfo =
            storage::get_setting("oidc_userinfo_url").filter(|s| !s.trim().is_empty());
        let db_secret = storage::get_setting("oidc_client_secret").filter(|s| !s.trim().is_empty());
        let db_redirect =
            storage::get_setting("oidc_redirect_uri").filter(|s| !s.trim().is_empty());
        let db_provider =
            storage::get_setting("oidc_provider_name").filter(|s| !s.trim().is_empty());
        let db_scopes = storage::get_setting("oidc_scopes").filter(|s| !s.trim().is_empty());
        let db_admin_group =
            storage::get_setting("oidc_admin_group").filter(|s| !s.trim().is_empty());

        let has_db_override = db_enabled.is_some()
            || db_client_id.is_some()
            || db_issuer.is_some()
            || db_auth.is_some()
            || db_token.is_some()
            || db_secret.is_some()
            || db_redirect.is_some()
            || db_provider.is_some()
            || db_scopes.is_some()
            || db_admin_group.is_some();

        if !has_db_override {
            return base;
        }

        let client_id = db_client_id.or_else(|| base.as_ref().map(|b| b.client_id.clone()))?;
        let client_secret = db_secret
            .or_else(|| base.as_ref().map(|b| b.client_secret.clone()))
            .unwrap_or_default();
        let redirect_uri = db_redirect
            .or_else(|| base.as_ref().map(|b| b.redirect_uri.clone()))
            .unwrap_or_default();
        let provider_name = db_provider
            .or_else(|| base.as_ref().map(|b| b.provider_name.clone()))
            .unwrap_or_else(|| "SSO".to_string());
        let scopes = db_scopes
            .or_else(|| base.as_ref().map(|b| b.scopes.clone()))
            .unwrap_or_else(|| "openid email profile".to_string());
        let admin_group = db_admin_group
            .or_else(|| base.as_ref().map(|b| b.admin_group.clone()))
            .unwrap_or_else(resolve_oidc_admin_group);
        let issuer_url = db_issuer.or_else(|| base.as_ref().and_then(|b| b.issuer_url.clone()));
        let auth_url = db_auth.or_else(|| base.as_ref().and_then(|b| b.auth_url.clone()));
        let token_url = db_token.or_else(|| base.as_ref().and_then(|b| b.token_url.clone()));
        let userinfo_url =
            db_userinfo.or_else(|| base.as_ref().and_then(|b| b.userinfo_url.clone()));

        if issuer_url.is_none() && (auth_url.is_none() || token_url.is_none()) {
            return None;
        }

        Some(OidcConfig {
            provider_name,
            client_id,
            client_secret,
            redirect_uri,
            scopes,
            admin_group,
            issuer_url,
            auth_url,
            token_url,
            userinfo_url,
        })
    }
}

impl FromRef<AppState> for Key {
    fn from_ref(state: &AppState) -> Self {
        state.key.clone()
    }
}

#[derive(Template)]
#[template(path = "api_guide.html")]
struct ApiGuideTemplate {
    app_base: &'static str,
    app_version: String,
    current_user_id: Option<String>,
    current_user_email: Option<String>,
    is_admin: bool,
}

const APP_VERSION: &str = match option_env!("APP_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Serialize)]
struct UploadResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<UploadData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
struct UploadData {
    #[serde(rename = "filePath")]
    file_path: String,
}

fn is_admin_session(jar: &PrivateCookieJar) -> bool {
    if let Some(c) = jar.get("admin_session") {
        let val = c.value();
        if let Some(uid) = storage::resolve_session_user_id(val) {
            return storage::is_user_admin(&uid);
        }
        false
    } else {
        if jar.iter().any(|c| c.name() == "admin_session") {
            warn!("Admin session cookie present but failed to verify signature (invalid key?)");
        }
        false
    }
}

async fn get_session_user_id(jar: &PrivateCookieJar) -> Option<String> {
    if let Some(c) = jar.get("admin_session") {
        let val = c.value();
        if !val.is_empty() {
            return storage::resolve_session_user_id(val);
        }
    }
    None
}

async fn spa_fallback(
    State(state): State<AppState>,
    _jar: PrivateCookieJar,
    _headers: axum::http::HeaderMap,
    Query(_params): Query<std::collections::HashMap<String, String>>,
    uri: axum::http::Uri,
) -> Response {
    let mut path = uri.path();
    if !state.app_base.is_empty() && path.starts_with(state.app_base) {
        path = &path[state.app_base.len()..];
    }
    if path.starts_with("/api/")
        || path.starts_with("/static/")
        || path.starts_with("/assets/")
        || path.starts_with("/uploads/")
        || path.starts_with("/data/uploads/")
    {
        return (StatusCode::NOT_FOUND, "Not Found").into_response();
    }

    let relative_path = path.trim_start_matches('/');
    if !relative_path.is_empty() {
        if relative_path.contains('\\') || relative_path.contains('\0') {
            return (StatusCode::BAD_REQUEST, "Invalid path").into_response();
        }
        let rel = std::path::Path::new(relative_path);
        for comp in rel.components() {
            match comp {
                std::path::Component::ParentDir
                | std::path::Component::RootDir
                | std::path::Component::Prefix(_) => {
                    return (StatusCode::BAD_REQUEST, "Invalid path").into_response();
                }
                _ => {}
            }
        }
        if let Ok(canonical_dist) = std::fs::canonicalize("frontend/dist") {
            let candidate = canonical_dist.join(rel);
            if let Ok(canonical_candidate) = std::fs::canonicalize(&candidate)
                && canonical_candidate.starts_with(&canonical_dist)
                && canonical_candidate.is_file()
            {
                let req = axum::http::Request::builder()
                    .uri(uri.clone())
                    .body(axum::body::Body::empty())
                    .unwrap();
                let res = tower::ServiceExt::oneshot(
                    tower_http::services::ServeFile::new(&canonical_candidate),
                    req,
                )
                .await;
                return res.unwrap().into_response();
            }
        }
    }

    default_index(State(state)).await
}

async fn default_index(State(state): State<AppState>) -> Response {
    match tokio::fs::read_to_string("frontend/dist/index.html").await {
        Ok(content) => {
            let base_href = if state.app_base.is_empty() {
                "/".to_string()
            } else {
                format!("{}/", state.app_base.trim_end_matches('/'))
            };
            let injected = format!(
                "<base href=\"{}\" />\n    <meta name=\"app-base\" content=\"{}\" />",
                base_href,
                html_escape::encode_double_quoted_attribute(state.app_base)
            );
            let html = if content.contains("<head>") {
                content.replacen("<head>", &format!("<head>\n    {}", injected), 1)
            } else {
                content
            };
            // Rewrite relative PWA head URLs to explicit base-prefixed paths so Android Chrome
            // never resolves `manifest.json` against `/recipes` (no trailing slash) -> `/manifest.json` 404.
            let html = html
                .replace(
                    r#"href="manifest.json""#,
                    &format!(r#"href="{}manifest.json?v=2""#, base_href),
                )
                .replace(
                    r#"href="favicon.svg""#,
                    &format!(r#"href="{}favicon.svg""#, base_href),
                )
                .replace(
                    r#"href="icon-192.png""#,
                    &format!(r#"href="{}icon-192.png""#, base_href),
                );
            Html(html).into_response()
        }
        Err(_) => (
            StatusCode::NOT_FOUND,
            "Modern UI bundle not found. Please build frontend.",
        )
            .into_response(),
    }
}

async fn admin_users_page(State(state): State<AppState>, jar: PrivateCookieJar) -> Response {
    if !is_admin_session(&jar) {
        return Redirect::to("/login").into_response();
    }
    default_index(State(state)).await
}

async fn api_guide(State(state): State<AppState>, jar: PrivateCookieJar) -> impl IntoResponse {
    let user_id = get_session_user_id(&jar).await;
    let user_email = if let Some(uid) = &user_id {
        storage::find_user_by_id(uid).map(|u| u.email)
    } else {
        None
    };
    let template = ApiGuideTemplate {
        app_base: state.app_base,
        app_version: APP_VERSION.to_string(),
        current_user_id: user_id,
        current_user_email: user_email,
        is_admin: is_admin_session(&jar),
    };
    Html(template.render().unwrap())
}

async fn toggle_favorite(jar: PrivateCookieJar, Path(id): Path<String>) -> impl IntoResponse {
    let user_id = match get_session_user_id(&jar).await {
        Some(id) => id,
        None => return Err((StatusCode::UNAUTHORIZED, "Unauthorized")),
    };

    if let Some(recipe) = storage::read_recipe_for_user(&id, Some(&user_id)) {
        let is_owner = recipe.owner_id == user_id;
        if !recipe.is_public && !is_owner && !is_admin_session(&jar) {
            return Err((StatusCode::FORBIDDEN, "Forbidden"));
        }
        match storage::toggle_recipe_favorite(&user_id, &id) {
            Ok(new_state) => Ok(Json(serde_json::json!({ "favorite": new_state }))),
            Err(_) => Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to toggle favorite",
            )),
        }
    } else {
        Err((StatusCode::NOT_FOUND, "Recipe not found"))
    }
}

async fn import_photo(jar: PrivateCookieJar, mut multipart: Multipart) -> impl IntoResponse {
    let user_id = match get_session_user_id(&jar).await {
        Some(id) => id,
        None => return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response(),
    };
    while let Some(field) = multipart.next_field().await.unwrap_or(None) {
        let name = field.name().unwrap_or("").to_string();
        if (name == "photo" || name == "file")
            && let Ok(data) = field.bytes().await
        {
            let processed_data = match storage::process_image(&data) {
                Ok(d) => d,
                Err(e) => {
                    warn!("Failed to process photo: {:?}", e);
                    return (
                        StatusCode::BAD_REQUEST,
                        "Uploaded file is not a valid image format",
                    )
                        .into_response();
                }
            };

            let new_filename = format!("{}.webp", uuid::Uuid::new_v4());
            let filepath = format!("data/uploads/{}", new_filename);
            let _ = std::fs::write(&filepath, &processed_data);
            let _ = storage::generate_or_get_thumbnail(&new_filename);

            match importer::import_recipe_from_photo("image/jpeg", &processed_data).await {
                Ok(mut recipe) => {
                    recipe.image = Some(format!("uploads/{}", new_filename));
                    recipe.owner_id = user_id.clone();
                    recipe.is_public =
                        storage::get_user_preferences(&user_id).default_recipe_public;
                    if let Err(e) = storage::save_recipe(&recipe) {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            format!("Failed to save recipe: {:?}", e),
                        )
                            .into_response();
                    }
                    return Json(recipe).into_response();
                }
                Err(e) => {
                    warn!("Failed to parse recipe from photo using AI: {:?}", e);
                    let msg = format!("Failed to parse recipe from photo using AI: {}", e);
                    return (StatusCode::BAD_REQUEST, msg).into_response();
                }
            }
        }
    }

    (StatusCode::BAD_REQUEST, "No photo uploaded").into_response()
}

async fn import_paprika(jar: PrivateCookieJar, mut multipart: Multipart) -> impl IntoResponse {
    let user_id = match get_session_user_id(&jar).await {
        Some(id) => id,
        None => return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response(),
    };
    let mut imported = Vec::new();
    while let Some(field) = multipart.next_field().await.unwrap_or(None) {
        let name = field.name().unwrap_or("").to_string();
        if (name == "paprika_file" || name == "file")
            && let Ok(data) = field.bytes().await
        {
            let recipes = importer::import_paprika_archive(&data).await;
            for mut recipe in recipes {
                recipe.owner_id = user_id.clone();
                recipe.is_public = storage::get_user_preferences(&user_id).default_recipe_public;
                if storage::save_recipe(&recipe).is_ok() {
                    imported.push(recipe);
                }
            }
        }
    }

    Json(imported).into_response()
}

fn is_svg_upload(filename: Option<&str>, bytes: &[u8]) -> bool {
    let ext_svg = filename
        .map(|f| f.to_ascii_lowercase().ends_with(".svg"))
        .unwrap_or(false);
    let head = std::str::from_utf8(&bytes[..bytes.len().min(512)])
        .unwrap_or("")
        .to_ascii_lowercase();
    let trimmed = head.trim_start();
    ext_svg
        || trimmed.starts_with("<svg")
        || (trimmed.starts_with("<?xml") && head.contains("<svg"))
}

#[allow(dead_code)]
fn sanitize_svg_bytes(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let raw = std::str::from_utf8(bytes).map_err(|_| "SVG must be valid UTF-8".to_string())?;
    if !raw.to_ascii_lowercase().contains("<svg") {
        return Err("File does not contain an <svg> element".to_string());
    }
    let script_re = regex::Regex::new(r"(?is)<script\b[^>]*>.*?</script>").unwrap();
    let fo_re = regex::Regex::new(r"(?is)<foreignObject\b[^>]*>.*?</foreignObject>").unwrap();
    let handler_re =
        regex::Regex::new(r#"(?i)\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)"#).unwrap();
    let js_url_re =
        regex::Regex::new(r#"(?i)(href|xlink:href)\s*=\s*["']\s*javascript:[^"']*["']"#).unwrap();
    let cleaned = script_re.replace_all(raw, "");
    let cleaned = fo_re.replace_all(&cleaned, "");
    let cleaned = handler_re.replace_all(&cleaned, "");
    let cleaned = js_url_re.replace_all(&cleaned, "");
    Ok(cleaned.into_owned().into_bytes())
}

fn max_upload_bytes(setting_key: &str, default_mb: usize) -> usize {
    let mb = storage::get_setting(setting_key)
        .and_then(|s| s.trim().parse::<usize>().ok())
        .filter(|&n| n > 0 && n <= 200)
        .unwrap_or(default_mb);
    mb * 1024 * 1024
}

async fn upload_image(_user: api::CurrentUser, mut multipart: Multipart) -> impl IntoResponse {
    let limit = max_upload_bytes("max_upload_size_mb", 20);
    while let Some(field) = multipart.next_field().await.unwrap_or(None) {
        let filename = field.file_name().map(|s| s.to_string());
        let bytes = match field.bytes().await {
            Ok(b) => b,
            Err(_) => continue,
        };
        if bytes.len() > limit {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(UploadResponse {
                    data: None,
                    error: Some("Uploaded image exceeds maximum allowed size".to_string()),
                }),
            )
                .into_response();
        }

        // Reject SVG uploads outright to prevent stored XSS
        if is_svg_upload(filename.as_deref(), &bytes) {
            return (
                StatusCode::BAD_REQUEST,
                Json(UploadResponse {
                    data: None,
                    error: Some(
                        "SVG uploads are not permitted. Please upload PNG, JPEG, WebP, or GIF."
                            .to_string(),
                    ),
                }),
            )
                .into_response();
        }

        // Process raster image: resize and compress (PNG/JPEG/WebP/GIF only)
        let processed_data = match storage::process_image(&bytes) {
            Ok(d) => d,
            Err(e) => {
                warn!("Failed to process upload: {:?}", e);
                return (
                    StatusCode::BAD_REQUEST,
                    Json(UploadResponse {
                        data: None,
                        error: Some("Uploaded file is not a valid image format".to_string()),
                    }),
                )
                    .into_response();
            }
        };

        let new_filename = format!("{}.webp", uuid::Uuid::new_v4());
        let filepath = format!("data/uploads/{}", new_filename);

        if std::fs::write(&filepath, processed_data).is_ok() {
            let _ = storage::generate_or_get_thumbnail(&new_filename);
            let url = format!("uploads/{}", new_filename);
            return (
                StatusCode::OK,
                Json(UploadResponse {
                    data: Some(UploadData { file_path: url }),
                    error: None,
                }),
            )
                .into_response();
        }
    }

    (
        StatusCode::BAD_REQUEST,
        Json(UploadResponse {
            data: None,
            error: Some("Upload failed".to_string()),
        }),
    )
        .into_response()
}

async fn upload_csv(_user: api::CurrentUser, mut multipart: Multipart) -> impl IntoResponse {
    let limit = max_upload_bytes("max_csv_upload_size_mb", 25);
    while let Some(field) = multipart.next_field().await.unwrap_or(None) {
        if let Ok(bytes) = field.bytes().await {
            if bytes.len() > limit {
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(UploadResponse {
                        data: None,
                        error: Some("Uploaded CSV exceeds maximum allowed size".to_string()),
                    }),
                )
                    .into_response();
            }
            if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(UploadResponse {
                        data: None,
                        error: Some(
                            "Uploaded CSV must be valid UTF-8 text without binary data".to_string(),
                        ),
                    }),
                )
                    .into_response();
            }
            let new_filename = format!("{}.csv", uuid::Uuid::new_v4());
            let filepath = format!("data/uploads/{}", new_filename);
            if std::fs::write(&filepath, bytes).is_ok() {
                let url = format!("uploads/{}", new_filename);
                return (
                    StatusCode::OK,
                    Json(UploadResponse {
                        data: Some(UploadData { file_path: url }),
                        error: None,
                    }),
                )
                    .into_response();
            }
        }
    }

    (
        StatusCode::BAD_REQUEST,
        Json(UploadResponse {
            data: None,
            error: Some("Upload failed".to_string()),
        }),
    )
        .into_response()
}

#[allow(clippy::result_large_err)]
async fn require_admin(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    req: Request,
    next: Next,
) -> Result<Response, Response> {
    if get_session_user_id(&jar).await.is_some() {
        Ok(next.run(req).await)
    } else if req.uri().path().starts_with("/api/") {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({
                "error": { "code": "UNAUTHORIZED", "message": "Authentication required" }
            })),
        )
            .into_response())
    } else {
        Err(Redirect::to(&format!("{}/login", state.app_base)).into_response())
    }
}

async fn login_form(State(state): State<AppState>) -> Response {
    default_index(State(state)).await
}

#[derive(Deserialize)]
struct LoginFormData {
    email: Option<String>,
    password: String,
}

async fn login_submit(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Form(form): Form<LoginFormData>,
) -> impl IntoResponse {
    let admin_email = std::env::var("ADMIN_EMAIL").unwrap_or_default();
    let email_lookup = match &form.email {
        Some(e) if !e.trim().is_empty() => {
            if e.trim().to_lowercase() == "admin" && !admin_email.is_empty() {
                admin_email
            } else {
                e.trim().to_string()
            }
        }
        _ => admin_email,
    };

    if storage::get_setting("sso_only_mode").as_deref() == Some("true")
        && (state.effective_oidc().is_some() || state.effective_google_oauth().is_some())
    {
        return (
            StatusCode::FORBIDDEN,
            "Password login is disabled. Please sign in with SSO.",
        )
            .into_response();
    }

    if let Some(user) = storage::find_user_by_email(&email_lookup) {
        if let Ok(true) = bcrypt::verify(&form.password, &user.password_hash) {
            let cookie_path = if state.app_base.is_empty() {
                "/"
            } else {
                state.app_base
            };
            return finish_sso_login_or_mfa(&state, jar, cookie_path, &user, "local", None, None);
        }
    }

    (
        StatusCode::UNAUTHORIZED,
        Redirect::to(&format!(
            "{}/login?error=Invalid+credentials",
            state.app_base
        )),
    )
        .into_response()
}

async fn logout(State(state): State<AppState>, jar: PrivateCookieJar) -> Response {
    if let Some(c) = jar.get("admin_session") {
        storage::revoke_oidc_session_by_token(c.value());
    }
    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };
    let mut response = Redirect::to(&format!("{}/", state.app_base)).into_response();

    // 1. Clear cookie at the current app base path
    let clear_cookie_base = format!(
        "admin_session=; Path={}; Max-Age=0; HttpOnly; SameSite=Lax",
        cookie_path
    );
    if let Ok(val) = axum::http::HeaderValue::from_str(&clear_cookie_base) {
        response
            .headers_mut()
            .append(axum::http::header::SET_COOKIE, val);
    }

    // 2. If the app base path is not root, also clear cookie at root path "/"
    // to clean up any legacy cookies or cookies set by previous buggy passkey logins.
    if cookie_path != "/" {
        let clear_cookie_root = "admin_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax";
        if let Ok(val) = axum::http::HeaderValue::from_str(clear_cookie_root) {
            response
                .headers_mut()
                .append(axum::http::header::SET_COOKIE, val);
        }
    }

    response
}

#[derive(Deserialize)]
struct RegisterFormData {
    email: String,
    password: String,
    confirm_password: Option<String>,
}

async fn register_form(State(state): State<AppState>, jar: PrivateCookieJar) -> impl IntoResponse {
    if get_session_user_id(&jar).await.is_some() {
        return Redirect::to(&format!("{}/", state.app_base)).into_response();
    }
    default_index(State(state)).await.into_response()
}

async fn register_submit(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Form(form): Form<RegisterFormData>,
) -> impl IntoResponse {
    if form.email.trim().is_empty() || form.password.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            "Email and password cannot be empty",
        )
            .into_response();
    }

    if form.password.trim().len() < 8 {
        return (
            StatusCode::BAD_REQUEST,
            "Password must be at least 8 characters long",
        )
            .into_response();
    }

    if storage::get_setting("allow_registration").as_deref() == Some("false") {
        return (
            StatusCode::FORBIDDEN,
            "Public self-registration is currently disabled by the administrator",
        )
            .into_response();
    }

    if let Some(domains) =
        storage::get_setting("allowed_signup_domains").filter(|s| !s.trim().is_empty())
    {
        let email_lower = form.email.trim().to_lowercase();
        let allowed = domains
            .split(',')
            .map(|d| d.trim().to_lowercase())
            .filter(|d| !d.is_empty())
            .any(|d| email_lower.ends_with(&format!("@{d}")));
        if !allowed {
            return (
                StatusCode::FORBIDDEN,
                "Registration is restricted to approved email domains",
            )
                .into_response();
        }
    }

    if let Some(ref confirm) = form.confirm_password {
        if &form.password != confirm {
            return (StatusCode::BAD_REQUEST, "Passwords do not match").into_response();
        }
    }

    if storage::find_user_by_email(&form.email).is_some() {
        return (
            StatusCode::CONFLICT,
            "A user with this email already exists",
        )
            .into_response();
    }

    let password_hash = match bcrypt::hash(&form.password, bcrypt::DEFAULT_COST) {
        Ok(h) => h,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to process password",
            )
                .into_response();
        }
    };

    let user_id = uuid::Uuid::new_v4().to_string();
    let new_user = models::User {
        id: user_id.clone(),
        email: form.email.trim().to_string(),
        password_hash,
        created_at: "".to_string(),
        is_admin: false,
    };

    if let Err(e) = storage::save_user(&new_user) {
        error!("Failed to save new user: {:?}", e);
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to register account",
        )
            .into_response();
    }
    email::send_welcome_email_bg(&new_user.email, state.app_base);

    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };
    let session_token = format!("sess_{}", uuid::Uuid::new_v4());
    storage::create_user_session(&session_token, &user_id, "local", "", "");
    let cookie = Cookie::build(("admin_session", session_token))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(30))
        .build();
    let updated_jar = jar.add(cookie);
    (updated_jar, Redirect::to(&format!("{}/", state.app_base))).into_response()
}

#[derive(Deserialize, Default)]
struct OAuthLinkQuery {
    link: Option<String>,
    mobile: Option<String>,
    mobile_state: Option<String>,
}

fn validate_mobile_state(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() || s.len() > 128 {
        return None;
    }
    if s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Some(s.to_string())
    } else {
        None
    }
}

fn is_mobile_flag(raw: Option<&str>) -> bool {
    matches!(raw, Some("1") | Some("true"))
}

async fn login_google(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Query(query): Query<OAuthLinkQuery>,
) -> impl IntoResponse {
    let eff_google = state.effective_google_oauth();
    let config = match &eff_google {
        Some(c) => c,
        None => {
            warn!("Google OAuth login requested but Google OAuth is not configured");
            return Redirect::to(&format!(
                "{}/login?error=Google+OAuth+not+configured",
                state.app_base
            ))
            .into_response();
        }
    };

    info!("Google OAuth login initiated");

    let state_token = uuid::Uuid::new_v4().to_string();
    let nonce_token = uuid::Uuid::new_v4().to_string();
    let code_verifier = format!(
        "{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    let challenge_hash = sha2::Sha256::digest(code_verifier.as_bytes());
    let code_challenge = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        challenge_hash,
    );
    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };

    let state_cookie = Cookie::build(("oauth_state", state_token.clone()))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .build();
    let nonce_cookie = Cookie::build(("oauth_nonce", nonce_token.clone()))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .build();
    let verifier_cookie = Cookie::build(("oauth_verifier", code_verifier))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .build();

    let mut auth_url = match reqwest::Url::parse("https://accounts.google.com/o/oauth2/v2/auth") {
        Ok(u) => u,
        Err(_) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Invalid Google auth URL").into_response();
        }
    };
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &config.client_id)
        .append_pair("redirect_uri", &config.redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("state", &state_token)
        .append_pair("nonce", &nonce_token)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("prompt", "select_account");

    let mut updated_jar = jar.add(state_cookie).add(nonce_cookie).add(verifier_cookie);
    if query.link.as_deref() == Some("1")
        && let Some(uid) = get_session_user_id(&updated_jar).await
    {
        let link_cookie = Cookie::build(("link_account_user", uid))
            .path(cookie_path)
            .http_only(true)
            .secure(is_cookie_secure())
            .same_site(SameSite::Lax)
            .build();
        updated_jar = updated_jar.add(link_cookie);
    }
    if is_mobile_flag(query.mobile.as_deref()) {
        let mobile_val =
            validate_mobile_state(query.mobile_state.as_deref()).unwrap_or_else(|| "1".to_string());
        let mobile_cookie = Cookie::build(("rr_mobile_auth", mobile_val))
            .path(cookie_path)
            .http_only(true)
            .secure(is_cookie_secure())
            .same_site(SameSite::Lax)
            .max_age(time::Duration::minutes(5))
            .build();
        updated_jar = updated_jar.add(mobile_cookie);
    }
    (updated_jar, Redirect::to(auth_url.as_str())).into_response()
}

#[derive(Deserialize)]
struct GoogleCallbackQuery {
    code: String,
    state: String,
}

#[derive(Deserialize)]
struct GoogleTokenResponse {
    access_token: String,
}

#[derive(Deserialize)]
struct GoogleUserInfo {
    sub: Option<String>,
    email: String,
    email_verified: Option<bool>,
    picture: Option<String>,
}

async fn login_google_callback(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Query(query): Query<GoogleCallbackQuery>,
) -> impl IntoResponse {
    let eff_google = state.effective_google_oauth();
    let config = match &eff_google {
        Some(c) => c,
        None => {
            warn!("Google OAuth callback received but Google OAuth is not configured");
            return Redirect::to(&format!(
                "{}/login?error=Google+OAuth+not+configured",
                state.app_base
            ))
            .into_response();
        }
    };

    info!("Google OAuth callback received");

    let stored_state = jar.get("oauth_state").map(|c| c.value().to_string());
    let stored_verifier = jar.get("oauth_verifier").map(|c| c.value().to_string());

    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };
    let clear_state_cookie = Cookie::build("oauth_state").path(cookie_path).build();
    let clear_nonce_cookie = Cookie::build("oauth_nonce").path(cookie_path).build();
    let clear_verifier_cookie = Cookie::build("oauth_verifier").path(cookie_path).build();
    let jar = jar
        .remove(clear_state_cookie)
        .remove(clear_nonce_cookie)
        .remove(clear_verifier_cookie);

    if stored_state.is_none() || stored_state.unwrap() != query.state {
        warn!("CSRF state mismatch in Google OAuth callback");
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error=Invalid+session+state",
                state.app_base
            )),
        )
            .into_response();
    }

    let mut dummy_url = match reqwest::Url::parse("http://localhost") {
        Ok(u) => u,
        Err(_) => {
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Internal+server+error",
                    state.app_base
                )),
            )
                .into_response();
        }
    };
    dummy_url
        .query_pairs_mut()
        .append_pair("code", &query.code)
        .append_pair("client_id", &config.client_id)
        .append_pair("client_secret", &config.client_secret)
        .append_pair("redirect_uri", &config.redirect_uri)
        .append_pair("grant_type", "authorization_code");
    if let Some(ref verifier) = stored_verifier {
        dummy_url
            .query_pairs_mut()
            .append_pair("code_verifier", verifier);
    }

    let body_str = dummy_url.query().unwrap_or("").to_string();

    let client = reqwest::Client::new();
    let token_res = match client
        .post("https://oauth2.googleapis.com/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body_str)
        .send()
        .await
    {
        Ok(res) => res,
        Err(e) => {
            error!("Failed to contact Google token endpoint: {:?}", e);
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Failed+to+exchange+code+with+Google",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    if !token_res.status().is_success() {
        let err_text = token_res.text().await.unwrap_or_default();
        error!("Google token endpoint returned error: {}", err_text);
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error=Google+login+failed",
                state.app_base
            )),
        )
            .into_response();
    }

    let token_json: GoogleTokenResponse = match token_res.json().await {
        Ok(t) => t,
        Err(e) => {
            error!("Failed to parse token response: {:?}", e);
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Invalid+token+response+from+Google",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    let user_info_res = match client
        .get("https://www.googleapis.com/oauth2/v3/userinfo")
        .bearer_auth(token_json.access_token)
        .send()
        .await
    {
        Ok(res) => res,
        Err(e) => {
            error!("Failed to fetch userinfo from Google: {:?}", e);
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Failed+to+get+user+profile",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    if !user_info_res.status().is_success() {
        error!(
            "Google userinfo endpoint returned error status: {}",
            user_info_res.status()
        );
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error=Failed+to+retrieve+profile+information",
                state.app_base
            )),
        )
            .into_response();
    }

    let user_info: GoogleUserInfo = match user_info_res.json().await {
        Ok(u) => u,
        Err(e) => {
            error!("Failed to parse userinfo response: {:?}", e);
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Invalid+profile+data+from+Google",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    if user_info.email_verified != Some(true) {
        warn!("Google email is not verified: {}", user_info.email);
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error=Google+email+is+not+verified",
                state.app_base
            )),
        )
            .into_response();
    }

    let link_target_uid = jar.get("link_account_user").map(|c| c.value().to_string());
    let jar = jar.remove(Cookie::build("link_account_user").path(cookie_path).build());
    let provider_uid = user_info
        .sub
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&user_info.email)
        .trim()
        .to_string();

    if let Some(target_uid) = link_target_uid {
        return match storage::link_account(&target_uid, "google", &provider_uid, &user_info.email) {
            Ok(_) => {
                email::send_security_alert_to_user_bg(
                    &target_uid,
                    "Google account linked",
                    &format!(
                        "Linked Google account ({}) to your profile.",
                        user_info.email
                    ),
                );
                (
                    jar,
                    Redirect::to(&format!("{}/settings?linked=google", state.app_base)),
                )
                    .into_response()
            }
            Err(e) => (
                jar,
                Redirect::to(&format!(
                    "{}/settings?link_error={}",
                    state.app_base,
                    url::form_urlencoded::byte_serialize(e.to_string().as_bytes())
                        .collect::<String>()
                )),
            )
                .into_response(),
        };
    }

    let user = match storage::find_user_by_linked_account("google", &provider_uid)
        .or_else(|| storage::find_user_by_email(&user_info.email))
    {
        Some(u) => {
            let _ = storage::link_account(&u.id, "google", &provider_uid, &user_info.email);
            u
        }
        None => {
            if storage::get_setting("allow_registration").as_deref() == Some("false") {
                warn!(
                    "Google SSO signup blocked for {} because allow_registration is false",
                    user_info.email
                );
                return (
                    jar,
                    Redirect::to(&format!(
                        "{}/login?error=Registration+is+disabled.+Ask+an+admin+to+create+your+account.",
                        state.app_base
                    )),
                )
                    .into_response();
            }
            let user_id = uuid::Uuid::new_v4().to_string();
            let new_user = models::User {
                id: user_id.clone(),
                email: user_info.email.trim().to_string(),
                password_hash: "".to_string(),
                created_at: "".to_string(),
                is_admin: false,
            };
            let _ = storage::save_user(&new_user);
            let _ = storage::link_account(&new_user.id, "google", &provider_uid, &user_info.email);
            email::send_welcome_email_bg(&new_user.email, state.app_base);
            new_user
        }
    };

    storage::set_user_avatar_url(&user.id, user_info.picture.as_deref());
    info!("OAuth login successful for user: {}", user.email);
    finish_sso_login_or_mfa(&state, jar, cookie_path, &user, "google", None, None)
}

#[derive(Debug, Clone)]
pub(crate) struct MfaChallenge {
    pub user_id: String,
    pub provider: String,
    pub oidc_sub: Option<String>,
    pub oidc_sid: Option<String>,
    pub attempts: u8,
    pub expires_at: std::time::Instant,
}

const MFA_MAX_ATTEMPTS: u8 = 5;
const MFA_CHALLENGE_TTL: std::time::Duration = std::time::Duration::from_secs(300);
pub(crate) const MFA_PENDING_COOKIE: &str = "mfa_pending";

fn mfa_challenge_store()
-> &'static std::sync::Mutex<std::collections::HashMap<String, MfaChallenge>> {
    static STORE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, MfaChallenge>>,
    > = std::sync::OnceLock::new();
    STORE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub(crate) fn create_mfa_challenge(
    user_id: &str,
    provider: &str,
    oidc_sub: Option<&str>,
    oidc_sid: Option<&str>,
) -> String {
    let id = format!("mfa_{}", uuid::Uuid::new_v4().simple());
    let challenge = MfaChallenge {
        user_id: user_id.to_string(),
        provider: provider.to_string(),
        oidc_sub: oidc_sub.map(|s| s.to_string()),
        oidc_sid: oidc_sid.map(|s| s.to_string()),
        attempts: 0,
        expires_at: std::time::Instant::now() + MFA_CHALLENGE_TTL,
    };
    if let Ok(mut map) = mfa_challenge_store().lock() {
        let now = std::time::Instant::now();
        map.retain(|_, c| c.expires_at > now);
        if map.len() >= 1000
            && let Some(oldest) = map
                .iter()
                .min_by_key(|(_, c)| c.expires_at)
                .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        }
        map.insert(id.clone(), challenge);
    }
    id
}

pub(crate) fn peek_mfa_challenge(challenge_id: &str) -> Option<MfaChallenge> {
    let mut map = mfa_challenge_store().lock().ok()?;
    let now = std::time::Instant::now();
    map.retain(|_, c| c.expires_at > now);
    let ch = map.get(challenge_id)?;
    if ch.attempts >= MFA_MAX_ATTEMPTS {
        map.remove(challenge_id);
        return None;
    }
    Some(ch.clone())
}

pub(crate) fn record_mfa_challenge_failure(challenge_id: &str) {
    if let Ok(mut map) = mfa_challenge_store().lock() {
        let remove = if let Some(ch) = map.get_mut(challenge_id) {
            ch.attempts = ch.attempts.saturating_add(1);
            ch.attempts >= MFA_MAX_ATTEMPTS
        } else {
            false
        };
        if remove {
            map.remove(challenge_id);
        }
    }
}

pub(crate) fn consume_mfa_challenge(challenge_id: &str) {
    if let Ok(mut map) = mfa_challenge_store().lock() {
        map.remove(challenge_id);
    }
}

fn finish_sso_login_or_mfa(
    state: &AppState,
    jar: PrivateCookieJar,
    cookie_path: &'static str,
    user: &models::User,
    provider: &str,
    oidc_sub: Option<&str>,
    oidc_sid: Option<&str>,
) -> Response {
    if storage::get_user_mfa(&user.id).is_some_and(|r| r.enabled) {
        let challenge_id = create_mfa_challenge(&user.id, provider, oidc_sub, oidc_sid);
        let pending_cookie = Cookie::build((MFA_PENDING_COOKIE, challenge_id))
            .path(cookie_path)
            .http_only(true)
            .secure(is_cookie_secure())
            .same_site(SameSite::Lax)
            .max_age(time::Duration::minutes(5))
            .build();
        let updated_jar = jar.add(pending_cookie);
        return (
            updated_jar,
            Redirect::to(&format!("{}/login?mfa=1", state.app_base)),
        )
            .into_response();
    }

    let session_value = if provider == "oidc" {
        storage::create_oidc_session(&user.id, oidc_sub.or(Some(user.email.as_str())), oidc_sid)
    } else {
        format!("sess_{}", uuid::Uuid::new_v4())
    };
    storage::create_user_session(&session_value, &user.id, provider, "", "");
    let cookie = Cookie::build(("admin_session", session_value.clone()))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(30))
        .build();
    let mobile_cookie_val = jar.get("rr_mobile_auth").map(|c| c.value().to_string());
    let jar = jar.remove(Cookie::build("rr_mobile_auth").path(cookie_path).build());
    let updated_jar = jar.add(cookie);
    if let Some(mval) = mobile_cookie_val {
        let code = format!("m_{}", uuid::Uuid::new_v4().simple());
        if let Ok(mut map) = mobile_handoff_store().lock() {
            prune_mobile_handoff_store(&mut map);
            map.insert(code.clone(), (session_value, std::time::Instant::now()));
        }
        let redirect_url = if mval != "1" {
            let encoded_state: String =
                url::form_urlencoded::byte_serialize(mval.as_bytes()).collect();
            format!("rustrecipes://auth/callback?code={code}&state={encoded_state}")
        } else {
            format!("rustrecipes://auth/callback?code={code}")
        };
        return (updated_jar, Redirect::to(&redirect_url)).into_response();
    }
    let (updated_jar, oauth_next) = mcp_oauth::take_oauth_next(updated_jar, state.app_base);
    let target = oauth_next.unwrap_or_else(|| format!("{}/", state.app_base));
    (updated_jar, Redirect::to(&target)).into_response()
}

const MOBILE_HANDOFF_TTL: std::time::Duration = std::time::Duration::from_secs(120);
const MOBILE_HANDOFF_MAX: usize = 500;

fn prune_mobile_handoff_store(
    map: &mut std::collections::HashMap<String, (String, std::time::Instant)>,
) {
    let now = std::time::Instant::now();
    map.retain(|_, (_, created)| now.duration_since(*created) < MOBILE_HANDOFF_TTL);
    while map.len() >= MOBILE_HANDOFF_MAX {
        if let Some(oldest) = map
            .iter()
            .min_by_key(|(_, (_, created))| *created)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        } else {
            break;
        }
    }
}

fn mobile_handoff_store()
-> &'static std::sync::Mutex<std::collections::HashMap<String, (String, std::time::Instant)>> {
    static STORE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, (String, std::time::Instant)>>,
    > = std::sync::OnceLock::new();
    STORE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

#[derive(Deserialize)]
struct MobileExchangeQuery {
    code: Option<String>,
}

async fn login_mobile_exchange(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Query(query): Query<MobileExchangeQuery>,
) -> impl IntoResponse {
    let target = format!("{}/", state.app_base);
    let Some(code) = query
        .code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Redirect::to(&target).into_response();
    };
    let Some((session_value, created_at)) =
        mobile_handoff_store().lock().ok().and_then(|mut map| {
            prune_mobile_handoff_store(&mut map);
            map.remove(code)
        })
    else {
        warn!("Mobile auth exchange code missing or expired");
        return Redirect::to(&target).into_response();
    };
    if session_value.is_empty()
        || std::time::Instant::now().duration_since(created_at) >= MOBILE_HANDOFF_TTL
    {
        return Redirect::to(&target).into_response();
    }
    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };
    let cookie = Cookie::build(("admin_session", session_value.clone()))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(30))
        .build();
    let updated_jar = jar.add(cookie);
    info!("Mobile auth exchange succeeded; setting session cookie via HTTP");
    (updated_jar, Redirect::to(&target)).into_response()
}

async fn login_oidc(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Query(query): Query<OAuthLinkQuery>,
) -> impl IntoResponse {
    let effective_oidc = state.effective_oidc();
    let config = match &effective_oidc {
        Some(c) => c,
        None => {
            warn!("OIDC login requested but OIDC is not configured");
            return Redirect::to(&format!(
                "{}/login?error=OIDC+not+configured",
                state.app_base
            ))
            .into_response();
        }
    };

    info!(
        "OIDC login initiated for provider: {}",
        config.provider_name
    );

    let (auth_endpoint, _, _) = match config.resolve_endpoints().await {
        Ok(res) => res,
        Err(e) => {
            error!("Failed to resolve OIDC endpoints: {}", e);
            return Redirect::to(&format!(
                "{}/login?error=OIDC+discovery+failed",
                state.app_base
            ))
            .into_response();
        }
    };

    let state_token = uuid::Uuid::new_v4().to_string();
    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };

    // Generate PKCE code_verifier using cryptographically random UUIDs
    // Two UUID v4s give us 32 random bytes (each UUID v4 has 122 bits of randomness)
    let code_verifier = format!(
        "{}{}",
        uuid::Uuid::new_v4().as_simple(),
        uuid::Uuid::new_v4().as_simple()
    );
    // Compute code_challenge = BASE64URL(SHA256(code_verifier))
    let mut hasher = sha2::Sha256::new();
    hasher.update(code_verifier.as_bytes());
    let challenge_hash = hasher.finalize();
    let code_challenge = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        challenge_hash,
    );

    let nonce_token = uuid::Uuid::new_v4().to_string();
    let nonce_cookie = Cookie::build(("oidc_nonce", nonce_token.clone()))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .build();

    let state_cookie = Cookie::build(("oidc_state", state_token.clone()))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .build();

    let verifier_cookie = Cookie::build(("oidc_verifier", code_verifier))
        .path(cookie_path)
        .http_only(true)
        .secure(is_cookie_secure())
        .same_site(SameSite::Lax)
        .build();

    let mut auth_url = match reqwest::Url::parse(&auth_endpoint) {
        Ok(u) => u,
        Err(_) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Invalid OIDC auth URL").into_response();
        }
    };

    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &config.client_id)
        .append_pair("redirect_uri", &config.redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", &config.scopes)
        .append_pair("state", &state_token)
        .append_pair("nonce", &nonce_token)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256");

    let mut updated_jar = jar.add(state_cookie).add(nonce_cookie).add(verifier_cookie);
    if query.link.as_deref() == Some("1")
        && let Some(uid) = get_session_user_id(&updated_jar).await
    {
        let link_cookie = Cookie::build(("link_account_user", uid))
            .path(cookie_path)
            .http_only(true)
            .secure(is_cookie_secure())
            .same_site(SameSite::Lax)
            .build();
        updated_jar = updated_jar.add(link_cookie);
    }
    if is_mobile_flag(query.mobile.as_deref()) {
        let mobile_val =
            validate_mobile_state(query.mobile_state.as_deref()).unwrap_or_else(|| "1".to_string());
        let mobile_cookie = Cookie::build(("rr_mobile_auth", mobile_val))
            .path(cookie_path)
            .http_only(true)
            .secure(is_cookie_secure())
            .same_site(SameSite::Lax)
            .max_age(time::Duration::minutes(5))
            .build();
        updated_jar = updated_jar.add(mobile_cookie);
    }
    (updated_jar, Redirect::to(auth_url.as_str())).into_response()
}

#[derive(Deserialize)]
struct OidcCallbackQuery {
    code: Option<String>,
    state: String,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Deserialize, Debug)]
struct OidcTokenResponse {
    access_token: String,
    #[allow(dead_code)]
    token_type: Option<String>,
    id_token: Option<String>,
}

#[derive(Deserialize, Debug, Default, Clone)]
struct OidcUserInfo {
    sub: Option<String>,
    sid: Option<String>,
    email: Option<String>,
    email_verified: Option<bool>,
    preferred_username: Option<String>,
    #[allow(dead_code)]
    name: Option<String>,
    picture: Option<String>,
    #[serde(default)]
    groups: Option<serde_json::Value>,
    #[serde(default)]
    roles: Option<serde_json::Value>,
}

impl OidcUserInfo {
    fn extract_groups(&self) -> Vec<String> {
        let mut out = Vec::new();
        for claim in [&self.groups, &self.roles].into_iter().flatten() {
            match claim {
                serde_json::Value::Array(arr) => {
                    for item in arr {
                        if let Some(s) = item.as_str() {
                            let trimmed = s.trim();
                            if !trimmed.is_empty() {
                                out.push(trimmed.to_string());
                            }
                        } else if let Some(obj) = item.as_object() {
                            if let Some(name) = obj.get("name").and_then(|v| v.as_str()) {
                                let trimmed = name.trim();
                                if !trimmed.is_empty() {
                                    out.push(trimmed.to_string());
                                }
                            } else if let Some(val) = obj.get("value").and_then(|v| v.as_str()) {
                                let trimmed = val.trim();
                                if !trimmed.is_empty() {
                                    out.push(trimmed.to_string());
                                }
                            }
                        }
                    }
                }
                serde_json::Value::String(s) => {
                    for part in s.split([',', ' ']) {
                        let trimmed = part.trim();
                        if !trimmed.is_empty() {
                            out.push(trimmed.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
        out
    }
}

fn resolve_startup_admin_credentials(
    admin_email_env: Option<String>,
    admin_password_hash_env: Option<String>,
    oidc_configured: bool,
) -> Result<(String, String), String> {
    if let Some(email) = admin_email_env
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        let password_hash = match admin_password_hash_env.filter(|s| !s.trim().is_empty()) {
            Some(hash) => hash,
            None => {
                let random_pw = if cfg!(test) {
                    "test-admin-password-1234".to_string()
                } else {
                    uuid::Uuid::new_v4().simple().to_string()[..24].to_string()
                };
                warn!(
                    "ADMIN_PASSWORD_HASH is not set. Generated a random 24-character temporary admin password (set ADMIN_PASSWORD_HASH in production!)."
                );
                let cost = if cfg!(test) { 4 } else { bcrypt::DEFAULT_COST };
                bcrypt::hash(&random_pw, cost).unwrap()
            }
        };
        Ok((email, password_hash))
    } else if oidc_configured {
        info!(
            "Starting without ADMIN_EMAIL/ADMIN_PASSWORD_HASH because OIDC is configured. Users in the configured OIDC admin group will be granted admin privileges."
        );
        Ok((String::new(), String::new()))
    } else {
        error!("ADMIN_EMAIL environment variable is not set and OIDC is not configured!");
        Err("Missing required environment variable: ADMIN_EMAIL".to_string())
    }
}

async fn login_oidc_callback(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Query(query): Query<OidcCallbackQuery>,
) -> impl IntoResponse {
    let effective_oidc = state.effective_oidc();
    let config = match &effective_oidc {
        Some(c) => c,
        None => {
            warn!("OIDC callback received but OIDC is not configured");
            return Redirect::to(&format!(
                "{}/login?error=OIDC+not+configured",
                state.app_base
            ))
            .into_response();
        }
    };

    info!(
        "OIDC callback received for provider: {}",
        config.provider_name
    );

    let stored_state = jar.get("oidc_state").map(|c| c.value().to_string());

    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };
    let clear_state_cookie = Cookie::build("oidc_state").path(cookie_path).build();
    let stored_verifier = jar.get("oidc_verifier").map(|c| c.value().to_string());
    let clear_verifier_cookie = Cookie::build("oidc_verifier").path(cookie_path).build();
    let jar = jar.remove(clear_state_cookie).remove(clear_verifier_cookie);

    // Handle error responses from OIDC provider (e.g. missing PKCE, invalid request)
    if let Some(ref err) = query.error {
        let desc = query
            .error_description
            .as_deref()
            .unwrap_or("Unknown error");
        warn!("OIDC provider returned error: {} - {}", err, desc);
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error={}",
                state.app_base,
                url::form_urlencoded::byte_serialize(desc.as_bytes()).collect::<String>()
            )),
        )
            .into_response();
    }

    let auth_code = match query.code {
        Some(ref c) => c.clone(),
        None => {
            warn!("OIDC callback missing both code and error");
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Missing+authorization+code",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    if stored_state.is_none() || stored_state.unwrap() != query.state {
        warn!("CSRF state mismatch in OIDC callback");
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error=Invalid+session+state",
                state.app_base
            )),
        )
            .into_response();
    }

    let (_, token_endpoint, userinfo_endpoint) = match config.resolve_endpoints().await {
        Ok(res) => res,
        Err(e) => {
            error!("Failed to resolve OIDC endpoints during callback: {}", e);
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=OIDC+endpoints+unavailable",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    let mut dummy_url = match reqwest::Url::parse("http://localhost") {
        Ok(u) => u,
        Err(_) => {
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Internal+server+error",
                    state.app_base
                )),
            )
                .into_response();
        }
    };
    dummy_url
        .query_pairs_mut()
        .append_pair("code", &auth_code)
        .append_pair("client_id", &config.client_id)
        .append_pair("client_secret", &config.client_secret)
        .append_pair("redirect_uri", &config.redirect_uri)
        .append_pair("grant_type", "authorization_code");

    // Include PKCE code_verifier if we stored one during the authorization request
    if let Some(ref verifier) = stored_verifier {
        dummy_url
            .query_pairs_mut()
            .append_pair("code_verifier", verifier);
    }

    let body_str = dummy_url.query().unwrap_or("").to_string();

    let client = reqwest::Client::new();
    let token_res = match client
        .post(&token_endpoint)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body_str)
        .send()
        .await
    {
        Ok(res) => res,
        Err(e) => {
            error!("Failed to contact OIDC token endpoint: {:?}", e);
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Failed+to+exchange+code+with+OIDC+provider",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    if !token_res.status().is_success() {
        let err_text = token_res.text().await.unwrap_or_default();
        error!("OIDC token endpoint returned error: {}", err_text);
        return (
            jar,
            Redirect::to(&format!("{}/login?error=OIDC+login+failed", state.app_base)),
        )
            .into_response();
    }

    let token_json: OidcTokenResponse = match token_res.json().await {
        Ok(t) => t,
        Err(e) => {
            error!("Failed to parse token response: {:?}", e);
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Invalid+token+response+from+OIDC+provider",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    // Attempt to fetch userinfo from userinfo endpoint
    let mut endpoint_user_info: Option<OidcUserInfo> = None;
    if let Some(ref u_endpoint) = userinfo_endpoint {
        if let Ok(res) = client
            .get(u_endpoint)
            .bearer_auth(&token_json.access_token)
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(info) = res.json::<OidcUserInfo>().await {
                    endpoint_user_info = Some(info);
                }
            }
        }
    }

    // Also decode claims from id_token payload (for fallback identity or group claims)
    let mut id_token_user_info: Option<OidcUserInfo> = None;
    if let Some(ref id_tok) = token_json.id_token {
        let parts: Vec<&str> = id_tok.split('.').collect();
        if parts.len() >= 2 {
            if let Ok(decoded) =
                base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, parts[1])
            {
                if let Ok(info) = serde_json::from_slice::<OidcUserInfo>(&decoded) {
                    id_token_user_info = Some(info);
                }
            }
        }
    }

    let mut all_groups = Vec::new();
    if let Some(ref info) = endpoint_user_info {
        all_groups.extend(info.extract_groups());
    }
    if let Some(ref info) = id_token_user_info {
        for g in info.extract_groups() {
            if !all_groups
                .iter()
                .any(|existing| existing.eq_ignore_ascii_case(&g))
            {
                all_groups.push(g);
            }
        }
    }

    let resolved_user_info = match (endpoint_user_info, id_token_user_info) {
        (Some(mut ep), Some(idt)) => {
            if ep.email.as_deref().unwrap_or("").trim().is_empty() {
                ep.email = idt.email;
            }
            if ep.email_verified.is_none() {
                ep.email_verified = idt.email_verified;
            }
            if ep
                .preferred_username
                .as_deref()
                .unwrap_or("")
                .trim()
                .is_empty()
            {
                ep.preferred_username = idt.preferred_username;
            }
            if ep.sub.as_deref().unwrap_or("").trim().is_empty() {
                ep.sub = idt.sub;
            }
            if ep.sid.as_deref().unwrap_or("").trim().is_empty() {
                ep.sid = idt.sid;
            }
            if ep.picture.as_deref().unwrap_or("").trim().is_empty() {
                ep.picture = idt.picture;
            }
            Some(ep)
        }
        (Some(ep), None) => Some(ep),
        (None, Some(idt)) => Some(idt),
        (None, None) => None,
    };

    let user_info = match resolved_user_info {
        Some(u) => u,
        None => {
            error!("Failed to retrieve user profile information from OIDC provider");
            return (
                jar,
                Redirect::to(&format!(
                    "{}/login?error=Failed+to+retrieve+profile+information",
                    state.app_base
                )),
            )
                .into_response();
        }
    };

    if user_info.email_verified != Some(true) {
        warn!("OIDC email is not verified: {:?}", user_info.email);
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error=OIDC+email+is+not+verified",
                state.app_base
            )),
        )
            .into_response();
    }

    let email = if let Some(ref e) = user_info.email {
        if !e.trim().is_empty() {
            e.trim().to_string()
        } else {
            user_info
                .preferred_username
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_string()
        }
    } else if let Some(ref u) = user_info.preferred_username {
        u.trim().to_string()
    } else if let Some(ref s) = user_info.sub {
        s.trim().to_string()
    } else {
        "".to_string()
    };

    if email.is_empty() {
        return (
            jar,
            Redirect::to(&format!(
                "{}/login?error=No+valid+user+identity+returned+from+OIDC+provider",
                state.app_base
            )),
        )
            .into_response();
    }

    let target_admin_group = config.admin_group.trim();
    let is_oidc_group_admin = !target_admin_group.is_empty()
        && all_groups
            .iter()
            .any(|g| g.eq_ignore_ascii_case(target_admin_group));
    let is_env_email_admin = std::env::var("ADMIN_EMAIL")
        .ok()
        .map(|e| e.trim().to_string())
        .filter(|e| !e.is_empty())
        .is_some_and(|admin_email| email.eq_ignore_ascii_case(&admin_email));
    let should_be_admin = is_oidc_group_admin || is_env_email_admin;

    let link_target_uid = jar.get("link_account_user").map(|c| c.value().to_string());
    let jar = jar.remove(Cookie::build("link_account_user").path(cookie_path).build());
    let oidc_sub = user_info
        .sub
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&email)
        .trim()
        .to_string();

    if let Some(target_uid) = link_target_uid {
        return match storage::link_account(&target_uid, "oidc", &oidc_sub, &email) {
            Ok(_) => {
                email::send_security_alert_to_user_bg(
                    &target_uid,
                    "OIDC account linked",
                    &format!("Linked OIDC account ({email}) to your profile."),
                );
                (
                    jar,
                    Redirect::to(&format!("{}/settings?linked=oidc", state.app_base)),
                )
                    .into_response()
            }
            Err(e) => (
                jar,
                Redirect::to(&format!(
                    "{}/settings?link_error={}",
                    state.app_base,
                    url::form_urlencoded::byte_serialize(e.to_string().as_bytes())
                        .collect::<String>()
                )),
            )
                .into_response(),
        };
    }

    let user = match storage::find_user_by_linked_account("oidc", &oidc_sub)
        .or_else(|| storage::find_user_by_email(&email))
    {
        Some(mut u) => {
            if u.is_admin != should_be_admin {
                u.is_admin = should_be_admin;
                let _ = storage::save_user(&u);
            }
            let _ = storage::link_account(&u.id, "oidc", &oidc_sub, &email);
            u
        }
        None => {
            if storage::get_setting("allow_registration").as_deref() == Some("false") {
                warn!(
                    "OIDC SSO signup blocked for {} because allow_registration is false",
                    email
                );
                return (
                    jar,
                    Redirect::to(&format!(
                        "{}/login?error=Registration+is+disabled.+Ask+an+admin+to+create+your+account.",
                        state.app_base
                    )),
                )
                    .into_response();
            }
            let user_id = uuid::Uuid::new_v4().to_string();
            let new_user = models::User {
                id: user_id.clone(),
                email: email.clone(),
                password_hash: "".to_string(),
                created_at: "".to_string(),
                is_admin: should_be_admin,
            };
            let _ = storage::save_user(&new_user);
            let _ = storage::link_account(&new_user.id, "oidc", &oidc_sub, &email);
            email::send_welcome_email_bg(&new_user.email, state.app_base);
            new_user
        }
    };

    let resolved_picture = user_info
        .picture
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|pic| {
            if pic.starts_with("https://") || pic.starts_with("http://") {
                pic.to_string()
            } else if pic.starts_with('/') {
                let base = config
                    .issuer_url
                    .as_deref()
                    .or(config.auth_url.as_deref())
                    .or(userinfo_endpoint.as_deref())
                    .and_then(|u| reqwest::Url::parse(u).ok())
                    .map(|u| format!("{}://{}", u.scheme(), u.host_str().unwrap_or_default()))
                    .unwrap_or_default();
                format!("{}{}", base, pic)
            } else {
                pic.to_string()
            }
        });
    storage::set_user_avatar_url(&user.id, resolved_picture.as_deref());
    info!(
        "OIDC login successful for user: {} (is_admin: {}, groups: {:?}, picture: {:?}, scopes: {:?})",
        user.email, user.is_admin, all_groups, resolved_picture, config.scopes
    );
    finish_sso_login_or_mfa(
        &state,
        jar,
        cookie_path,
        &user,
        "oidc",
        user_info.sub.as_deref(),
        user_info.sid.as_deref(),
    )
}

#[derive(Deserialize, Debug)]
struct OidcLogoutTokenClaims {
    iss: Option<String>,
    sub: Option<String>,
    aud: Option<serde_json::Value>,
    #[allow(dead_code)]
    iat: Option<i64>,
    exp: Option<i64>,
    #[allow(dead_code)]
    jti: Option<String>,
    events: Option<serde_json::Value>,
    sid: Option<String>,
    nonce: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct BackchannelLogoutForm {
    logout_token: Option<String>,
}

fn backchannel_error_response(desc: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "error": "invalid_request",
            "error_description": desc,
        })),
    )
        .into_response()
}

pub(crate) async fn logout_oidc_backchannel(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let effective_oidc = state.effective_oidc();
    let config = match &effective_oidc {
        Some(c) => c,
        None => {
            warn!("OIDC back-channel logout received but OIDC is not configured");
            return backchannel_error_response("OIDC is not configured");
        }
    };

    let content_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    let logout_token = if content_type.contains("application/json") {
        serde_json::from_slice::<BackchannelLogoutForm>(&body)
            .ok()
            .and_then(|f| f.logout_token)
    } else {
        url::form_urlencoded::parse(&body)
            .find(|(k, _)| k == "logout_token")
            .map(|(_, v)| v.to_string())
            .or_else(|| {
                serde_json::from_slice::<BackchannelLogoutForm>(&body)
                    .ok()
                    .and_then(|f| f.logout_token)
            })
    };

    let Some(token) = logout_token
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
    else {
        warn!("OIDC back-channel logout missing logout_token parameter");
        return backchannel_error_response("Missing logout_token parameter");
    };

    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 {
        warn!("OIDC back-channel logout_token is not a valid JWT");
        return backchannel_error_response("Malformed logout_token JWT");
    }

    // Verify JWT signature against IdP JWKS (rejects alg: none, invalid sig, wrong iss/aud/exp)
    let Some(ref issuer_url) = config.issuer_url else {
        warn!("OIDC back-channel logout rejected: issuer_url not configured for JWKS verification");
        return backchannel_error_response(
            "OIDC issuer_url is required for logout_token verification",
        );
    };
    let doc = match fetch_oidc_discovery(issuer_url).await {
        Ok(d) => d,
        Err(e) => {
            warn!("OIDC back-channel logout discovery failed: {e}");
            return backchannel_error_response("Failed to fetch OIDC discovery document");
        }
    };
    let Some(ref jwks_uri) = doc.jwks_uri else {
        warn!("OIDC back-channel logout rejected: discovery missing jwks_uri");
        return backchannel_error_response("OIDC provider discovery missing jwks_uri");
    };
    let jwks = match fetch_oidc_jwks(jwks_uri).await {
        Ok(k) => k,
        Err(e) => {
            warn!("OIDC back-channel logout JWKS fetch failed: {e}");
            return backchannel_error_response("Failed to fetch OIDC JWKS");
        }
    };
    let claims: OidcLogoutTokenClaims =
        match verify_jwt_with_jwks(&token, &jwks, Some(issuer_url), &config.client_id) {
            Ok(c) => c,
            Err(e) => {
                warn!("OIDC logout_token JWT verification failed: {e}");
                return backchannel_error_response("Invalid logout_token signature or claims");
            }
        };

    // OIDC Back-Channel Logout 1.0 Section 2.6 validations:
    // 0. Require jti and reject replays.
    let Some(jti) = claims
        .jti
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return backchannel_error_response("logout_token missing required jti claim");
    };
    if !record_logout_jti(jti) {
        warn!("OIDC logout_token rejected: replayed jti '{jti}'");
        return backchannel_error_response("logout_token jti already processed");
    }

    // 1. Verify that the Logout Token doesn't contain a nonce Claim.
    if claims.nonce.is_some() {
        warn!("OIDC logout_token rejected: contains prohibited nonce claim");
        return backchannel_error_response("logout_token must not contain a nonce claim");
    }

    // 2. Verify that the Logout Token contains an events Claim with member
    //    "http://schemas.openid.net/event/backchannel-logout" whose value is a JSON object.
    let valid_event = claims
        .events
        .as_ref()
        .and_then(|ev| ev.as_object())
        .and_then(|obj| obj.get("http://schemas.openid.net/event/backchannel-logout"))
        .is_some_and(|val| val.is_object());
    if !valid_event {
        warn!("OIDC logout_token rejected: missing or invalid backchannel-logout event claim");
        return backchannel_error_response(
            "Missing or invalid http://schemas.openid.net/event/backchannel-logout event claim",
        );
    }

    // 3. Verify that the Logout Token contains a sub Claim, a sid Claim, or both.
    let has_sub = claims.sub.as_deref().is_some_and(|s| !s.trim().is_empty());
    let has_sid = claims.sid.as_deref().is_some_and(|s| !s.trim().is_empty());
    if !has_sub && !has_sid {
        warn!("OIDC logout_token rejected: neither sub nor sid claim present");
        return backchannel_error_response("logout_token must contain sub, sid, or both");
    }

    // 4. Verify aud matches client_id if aud is present.
    if let Some(ref aud) = claims.aud {
        let aud_matches = match aud {
            serde_json::Value::String(s) => s == &config.client_id,
            serde_json::Value::Array(arr) => arr
                .iter()
                .any(|v| v.as_str() == Some(config.client_id.as_str())),
            _ => false,
        };
        if !aud_matches {
            warn!(
                "OIDC logout_token rejected: aud {:?} does not match client_id '{}'",
                aud, config.client_id
            );
            return backchannel_error_response("logout_token audience mismatch");
        }
    }

    // 5. Verify iss matches configured issuer_url if both are present.
    if let (Some(expected_iss), Some(token_iss)) = (&config.issuer_url, &claims.iss) {
        if !expected_iss.trim().is_empty()
            && token_iss.trim_end_matches('/') != expected_iss.trim_end_matches('/')
        {
            warn!(
                "OIDC logout_token rejected: iss '{}' does not match configured issuer '{}'",
                token_iss, expected_iss
            );
            return backchannel_error_response("logout_token issuer mismatch");
        }
    }

    // 6. Verify exp if present.
    if let Some(exp) = claims.exp {
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        if exp <= now {
            warn!(
                "OIDC logout_token rejected: token expired (exp={}, now={})",
                exp, now
            );
            return backchannel_error_response("logout_token has expired");
        }
    }

    let revoked = storage::revoke_oidc_sessions(claims.sub.as_deref(), claims.sid.as_deref());
    info!(
        "OIDC back-channel logout processed for provider '{}' (sub: {:?}, sid: {:?}, revoked_sessions: {})",
        config.provider_name, claims.sub, claims.sid, revoked
    );

    (
        StatusCode::OK,
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "status": "ok",
            "revoked_sessions": revoked,
        })),
    )
        .into_response()
}

#[tokio::main]
async fn main() {
    if std::env::args().any(|a| a == "--healthcheck") {
        let port = std::env::var("PORT").unwrap_or_else(|_| "3000".to_string());
        let addr = format!("127.0.0.1:{port}");
        match std::net::TcpStream::connect(&addr) {
            Ok(_) => std::process::exit(0),
            Err(_) => std::process::exit(1),
        }
    }

    let log_buffer = logs::LogBuffer::new(2000);
    {
        use tracing_subscriber::{layer::SubscriberExt, reload, util::SubscriberInitExt};
        let env_filter = storage::get_setting("runtime_log_level")
            .filter(|s| !s.trim().is_empty())
            .map(|lvl| {
                let l = lvl.trim().to_lowercase();
                tracing_subscriber::EnvFilter::new(format!("recipemanager={l},tower_http={l}"))
            })
            .unwrap_or_else(|| {
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| "recipemanager=info,tower_http=info".into())
            });
        let (filter_layer, reload_handle) = reload::Layer::new(env_filter);
        let _ = LOG_FILTER_HANDLE.set(reload_handle);
        tracing_subscriber::registry()
            .with(filter_layer)
            .with(tracing_subscriber::fmt::layer())
            .with(logs::LogBufferLayer::new(log_buffer.clone()))
            .init();
    }

    // Ensure data directories exist (important for volume mounts)
    let _ = std::fs::create_dir_all("data/recipes");
    let _ = std::fs::create_dir_all("data/uploads");
    let _ = std::fs::create_dir_all("frontend/dist");

    // Derive 64-byte cookie Key via domain-separated SHA-512 KDF.
    // Fail startup if SESSION_SECRET is set and shorter than 32 bytes.
    let key = if let Ok(secret) = std::env::var("SESSION_SECRET") {
        let secret_bytes = secret.as_bytes();
        if !cfg!(test) && secret_bytes.len() < 32 {
            panic!("SESSION_SECRET must be at least 32 bytes long");
        }
        use sha2::Sha512;
        let mut hasher = Sha512::new();
        hasher.update(b"rustrecipes-cookie-key-v1:");
        hasher.update(secret_bytes);
        let digest = hasher.finalize();
        Key::from(&digest)
    } else {
        warn!(
            "SESSION_SECRET not set. Using a random key for signed cookies. Sessions will be invalidated on server restart."
        );
        Key::generate()
    };

    let app_base = std::env::var("APP_BASE").unwrap_or_default();
    let app_base = if !app_base.is_empty() && !app_base.starts_with('/') {
        format!("/{}", app_base)
    } else {
        app_base
    };
    let app_base: &'static str =
        Box::leak(app_base.trim_end_matches('/').to_string().into_boxed_str());

    let oidc = {
        let client_id = std::env::var("OIDC_CLIENT_ID")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let client_secret = std::env::var("OIDC_CLIENT_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty());

        if let (Some(client_id), Some(client_secret)) = (client_id, client_secret) {
            let provider_name =
                std::env::var("OIDC_PROVIDER_NAME").unwrap_or_else(|_| "OIDC".to_string());

            let redirect_uri = std::env::var("OIDC_REDIRECT_URI").unwrap_or_else(|_| {
                let base = if app_base.is_empty() {
                    "http://localhost:3000"
                } else {
                    app_base
                };
                format!("{}/login/oidc/callback", base)
            });

            let scopes = std::env::var("OIDC_SCOPES")
                .unwrap_or_else(|_| "openid email profile groups".to_string());

            let admin_group = resolve_oidc_admin_group();

            let issuer_url = std::env::var("OIDC_ISSUER_URL").ok();

            let auth_url = std::env::var("OIDC_AUTH_URL").ok();
            let token_url = std::env::var("OIDC_TOKEN_URL").ok();
            let userinfo_url = std::env::var("OIDC_USERINFO_URL").ok();

            let mut config = OidcConfig {
                provider_name,
                client_id,
                client_secret,
                redirect_uri,
                scopes,
                admin_group,
                issuer_url,
                auth_url,
                token_url,
                userinfo_url,
            };

            match config.resolve_endpoints().await {
                Ok((a, t, u)) => {
                    info!(
                        "OIDC provider '{}' configured with endpoints (auth: {}, token: {}, admin_group: '{}')",
                        config.provider_name, a, t, config.admin_group
                    );
                    config.auth_url = Some(a);
                    config.token_url = Some(t);
                    if u.is_some() {
                        config.userinfo_url = u;
                    }
                }
                Err(e) => {
                    warn!(
                        "OIDC provider '{}' registered, but endpoint resolution failed at startup: {}. Will retry on demand.",
                        config.provider_name, e
                    );
                }
            }

            Some(config)
        } else {
            None
        }
    };

    let (admin_email, password_hash) = match resolve_startup_admin_credentials(
        std::env::var("ADMIN_EMAIL").ok(),
        std::env::var("ADMIN_PASSWORD_HASH").ok(),
        oidc.is_some(),
    ) {
        Ok(creds) => creds,
        Err(msg) => panic!("{}", msg),
    };

    let google_oauth = if let (Ok(client_id), Ok(client_secret)) = (
        std::env::var("GOOGLE_CLIENT_ID"),
        std::env::var("GOOGLE_CLIENT_SECRET"),
    ) {
        let redirect_uri = match std::env::var("GOOGLE_REDIRECT_URI") {
            Ok(uri) => uri,
            Err(_) => {
                let base = if app_base.is_empty() {
                    "http://localhost:3000"
                } else {
                    app_base
                };
                format!("{}/login/google/callback", base)
            }
        };

        info!("Google OAuth enabled");
        Some(GoogleOauthConfig {
            client_id,
            client_secret,
            redirect_uri,
            admin_email: admin_email.clone(),
        })
    } else {
        info!("Google OAuth is not configured. Falling back to standard password login.");
        None
    };

    let rp_id = std::env::var("WEBAUTHN_RP_ID").unwrap_or_else(|_| "localhost".to_string());
    let rp_origin_str =
        std::env::var("WEBAUTHN_RP_ORIGIN").unwrap_or_else(|_| "http://localhost:3000".to_string());
    let rp_origin = url::Url::parse(&rp_origin_str).expect("Invalid WEBAUTHN_RP_ORIGIN URL");
    let webauthn_builder = webauthn_rs::WebauthnBuilder::new(&rp_id, &rp_origin)
        .expect("Failed to create WebauthnBuilder");
    let webauthn_builder = webauthn_builder.rp_name("Recipe Manager");
    let webauthn = std::sync::Arc::new(webauthn_builder.build().expect("Failed to build Webauthn"));

    let reg_states = std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
    let auth_states = std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));

    let api_token = std::env::var("API_TOKEN")
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());

    let state = AppState {
        key,
        password_hash,
        app_base,
        google_oauth,
        oidc,
        webauthn,
        reg_states,
        auth_states,
        api_token,
        log_buffer,
    };

    storage::db_init(&state.password_hash, &admin_email).unwrap();
    live_probe::LiveProbeHub::global().hydrate_from_disk();
    jobs::spawn_scheduler();

    let protected_routes = Router::new()
        .route("/upload", post(upload_image))
        .route("/upload-csv", post(upload_csv))
        .route("/import/photo", post(import_photo))
        .route("/import/paprika", post(import_paprika))
        .route("/api/v1/auth/passkeys", get(passkeys::passkeys_list))
        .route(
            "/api/v1/auth/passkeys/register/start",
            post(passkeys::passkeys_register_start),
        )
        .route(
            "/api/v1/auth/passkeys/register/finish",
            post(passkeys::passkeys_register_finish),
        )
        .route(
            "/api/v1/auth/passkeys/{id}",
            delete(passkeys::passkeys_delete),
        )
        .route_layer(middleware::from_fn_with_state(state.clone(), require_admin));

    let static_assets = Router::new()
        .nest_service("/static", ServeDir::new("static"))
        .nest_service("/uploads", ServeDir::new("data/uploads"))
        .nest_service("/data/uploads", ServeDir::new("data/uploads"))
        .nest_service("/assets", ServeDir::new("frontend/dist/assets"))
        .nest_service("/app/assets", ServeDir::new("frontend/dist/assets"))
        .nest_service(
            "/app",
            ServeDir::new("frontend/dist").fallback(ServeFile::new("frontend/dist/index.html")),
        );

    let public_routes = Router::new()
        .route("/manifest.json", get(dynamic_manifest_json))
        .route("/", get(default_index))
        .route("/new", get(default_index))
        .route("/edit/{id}", get(default_index))
        .route("/meal-plan", get(default_index))
        .route("/meal-plan/", get(default_index))
        .route("/shopping-list", get(default_index))
        .route("/shopping-list/", get(default_index))
        .route("/temps", get(default_index))
        .route("/temps/", get(default_index))
        .route("/cooking-temps", get(default_index))
        .route("/cooking-temps/", get(default_index))
        .route("/combustion", get(default_index))
        .route("/combustion/", get(default_index))
        .route("/recipe/{id}", get(default_index))
        .route("/recipe/{id}/edit", get(default_index))
        .route("/share/{token}", get(default_index))
        .route("/admin", get(default_index))
        .route("/admin/", get(default_index))
        .route("/about", get(default_index))
        .route("/about/", get(default_index))
        .route("/admin/users", get(admin_users_page))
        .route("/admin/users/", get(admin_users_page))
        .route("/mcp", post(mcp::handle_mcp).get(mcp::mcp_get_not_allowed))
        .route(
            "/.well-known/oauth-protected-resource",
            get(mcp_oauth::protected_resource_metadata),
        )
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(mcp_oauth::protected_resource_metadata),
        )
        .route(
            "/.well-known/oauth-protected-resource/api/v1/mcp",
            get(mcp_oauth::protected_resource_metadata),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(mcp_oauth::authorization_server_metadata),
        )
        .route("/oauth/register", post(mcp_oauth::register_client))
        .route(
            "/oauth/authorize",
            get(mcp_oauth::authorize_get).post(mcp_oauth::authorize_post),
        )
        .route("/oauth/token", post(mcp_oauth::token))
        .route("/oauth/revoke", post(mcp_oauth::revoke))
        .route("/recipe/favorite/{id}", post(toggle_favorite))
        .route("/login", get(login_form).post(login_submit))
        .route("/login/google", get(login_google))
        .route("/login/google/callback", get(login_google_callback))
        .route("/login/oidc", get(login_oidc))
        .route("/login/mobile-exchange", get(login_mobile_exchange))
        .route("/login/oidc/callback", get(login_oidc_callback))
        .route("/logout/oidc/backchannel", post(logout_oidc_backchannel))
        .route("/oidc/backchannel-logout", post(logout_oidc_backchannel))
        .route(
            "/login/oidc/backchannel-logout",
            post(logout_oidc_backchannel),
        )
        .route("/register", get(register_form).post(register_submit))
        .route("/logout", post(logout))
        .route("/export", get(export_data_page))
        .route("/spa", get(redirect_to_app))
        .route("/spa/", get(redirect_to_app))
        .route("/api", get(api_guide))
        .route("/api/", get(api_guide))
        .route("/api/docs", get(docs_page))
        .route("/api/docs-init.js", get(docs_init_js))
        .route(
            "/api/v1/auth/passkeys/login/start",
            post(passkeys::passkeys_login_start),
        )
        .route(
            "/api/v1/auth/passkeys/login/finish",
            post(passkeys::passkeys_login_finish),
        )
        .merge(static_assets);

    let mut app = Router::new()
        .merge(public_routes.clone().with_state(state.clone()))
        .merge(protected_routes.clone().with_state(state.clone()))
        .nest(
            "/api/v1",
            api::router(state.clone()).with_state(state.clone()),
        );

    if !state.app_base.is_empty() {
        let base = state.app_base.trim_end_matches('/');
        let sub_app = Router::new()
            .merge(public_routes.with_state(state.clone()))
            .merge(protected_routes.with_state(state.clone()))
            .nest(
                "/api/v1",
                api::router(state.clone()).with_state(state.clone()),
            );
        app = app.nest(base, sub_app);
    }

    let auth_limiter = rate_limit::RateLimiter::new(20, 60);
    let api_limiter = rate_limit::RateLimiter::new(60, 60);
    let app = app
        .fallback(spa_fallback)
        .with_state(state)
        .layer(axum::middleware::from_fn(move |req, next| {
            let a = auth_limiter.clone();
            let b = api_limiter.clone();
            rate_limit::rate_limit_middleware(req, next, a, b)
        }))
        .layer(axum::middleware::from_fn(add_security_headers))
        .layer(tower_http::compression::CompressionLayer::new())
        .layer(axum::middleware::from_fn(csrf_header_check))
        .layer(TraceLayer::new_for_http())
        .layer(DefaultBodyLimit::max(1024 * 1024 * 250)); // 250 MB limit

    let addr = SocketAddr::from(([0, 0, 0, 0], 3000));
    info!("Server starting at http://{}", addr);
    let listener = tokio::net::TcpListener::bind(&addr).await.unwrap();
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .unwrap();
}

async fn redirect_to_app(State(state): State<AppState>) -> impl IntoResponse {
    let target = if state.app_base.is_empty() {
        "/app/".to_string()
    } else {
        format!("{}/app/", state.app_base)
    };
    Redirect::temporary(&target)
}

async fn export_data_page(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
) -> impl IntoResponse {
    let user_id = match get_session_user_id(&jar).await {
        Some(id) => id,
        None => return Redirect::to(&format!("{}/login", state.app_base)).into_response(),
    };
    info!("Web export_data_page: user_id='{}'", user_id);
    match storage::export_user_data(&user_id) {
        Ok(export) => match serde_json::to_string_pretty(&export) {
            Ok(json_str) => {
                let prefix = &user_id[..8.min(user_id.len())];
                let filename = format!("recipe_manager_export_{}.json", prefix);
                Response::builder()
                    .status(StatusCode::OK)
                    .header(
                        axum::http::header::CONTENT_TYPE,
                        "application/json; charset=utf-8",
                    )
                    .header(
                        axum::http::header::CONTENT_DISPOSITION,
                        format!("attachment; filename=\"{}\"", filename),
                    )
                    .body(axum::body::Body::from(json_str))
                    .unwrap()
                    .into_response()
            }
            Err(e) => {
                error!("Failed to serialize user export data: {:?}", e);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Failed to serialize export data",
                )
                    .into_response()
            }
        },
        Err(e) => {
            error!("Failed to generate user export data: {:?}", e);
            (StatusCode::INTERNAL_SERVER_ERROR, "Failed to export data").into_response()
        }
    }
}

async fn docs_page(State(state): State<AppState>) -> impl IntoResponse {
    openapi::swagger_ui(state.app_base).await
}

async fn docs_init_js(State(state): State<AppState>) -> impl IntoResponse {
    openapi::swagger_ui_init_js(state.app_base).await
}

pub(crate) fn is_cookie_secure() -> bool {
    std::env::var("COOKIE_SECURE")
        .map(|v| v.to_lowercase() == "true")
        .unwrap_or(true)
}

async fn add_security_headers(req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let log_start = std::time::Instant::now();
    let method = req.method().clone();
    let req_path = path.clone();
    let mut response = next.run(req).await;
    let status = response.status();
    let elapsed_ms = log_start.elapsed().as_millis();
    if status.is_server_error() {
        tracing::error!(method = %method, path = %req_path, status = status.as_u16(), elapsed_ms = elapsed_ms, "HTTP request failed");
    } else if status.is_client_error() && status != StatusCode::NOT_FOUND {
        tracing::warn!(method = %method, path = %req_path, status = status.as_u16(), elapsed_ms = elapsed_ms, "HTTP client error");
    } else if req_path.contains("/api/") && elapsed_ms >= 200 {
        tracing::warn!(method = %method, path = %req_path, status = status.as_u16(), elapsed_ms = elapsed_ms, "Slow API request");
    } else if req_path.contains("/api/") {
        tracing::info!(method = %method, path = %req_path, status = status.as_u16(), elapsed_ms = elapsed_ms, "API request");
    }
    let is_success = status.is_success();
    let headers = response.headers_mut();
    headers.insert(
        "X-Frame-Options",
        axum::http::HeaderValue::from_static("SAMEORIGIN"),
    );
    headers.insert(
        "X-Content-Type-Options",
        axum::http::HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        "Referrer-Policy",
        axum::http::HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    let is_uploads = path.contains("/uploads/") || path.contains("/data/uploads/");
    let is_docs = path.ends_with("/api/docs");
    if is_uploads {
        headers.insert(
            "Content-Security-Policy",
            axum::http::HeaderValue::from_static("default-src 'none'; sandbox"),
        );
    } else if is_docs {
        headers.insert(
            "Content-Security-Policy",
            axum::http::HeaderValue::from_static(
                "default-src 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com https://maxcdn.bootstrapcdn.com https://cdn.jsdelivr.net; font-src 'self' https://fonts.gstatic.com https://maxcdn.bootstrapcdn.com https://cdn.jsdelivr.net; script-src 'self' https://cdn.jsdelivr.net https://unpkg.com; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self';"
            ),
        );
    } else {
        headers.insert(
            "Content-Security-Policy",
            axum::http::HeaderValue::from_static(
                "default-src 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com https://maxcdn.bootstrapcdn.com https://cdn.jsdelivr.net; font-src 'self' https://fonts.gstatic.com https://maxcdn.bootstrapcdn.com https://cdn.jsdelivr.net; script-src 'self'; frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self';"
            ),
        );
    }
    headers.insert(
        "Strict-Transport-Security",
        axum::http::HeaderValue::from_static("max-age=31536000; includeSubDomains"),
    );
    headers.insert(
        "Permissions-Policy",
        axum::http::HeaderValue::from_static("geolocation=(), microphone=(self), camera=(self)"),
    );
    headers.insert(
        "Cross-Origin-Opener-Policy",
        axum::http::HeaderValue::from_static("same-origin"),
    );
    if is_success
        && !headers.contains_key(axum::http::header::CACHE_CONTROL)
        && (path.contains("/assets/")
            || path.contains("/uploads/")
            || path.contains("/images/thumb/"))
    {
        headers.insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    response
}

async fn csrf_header_check(req: Request, next: Next) -> Result<Response, StatusCode> {
    let path = req.uri().path();
    let has_bearer = req
        .headers()
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("Bearer ") || v.starts_with("bearer "));

    if has_bearer
        || path.ends_with("/logout/oidc/backchannel")
        || path.ends_with("/oidc/backchannel-logout")
        || path.ends_with("/login/oidc/backchannel-logout")
        || path.ends_with("/auth/oidc/backchannel-logout")
        || path.ends_with("/oauth/register")
        || path.ends_with("/oauth/token")
        || path.ends_with("/oauth/revoke")
    {
        return Ok(next.run(req).await);
    }

    if matches!(
        req.method(),
        &axum::http::Method::POST
            | &axum::http::Method::PUT
            | &axum::http::Method::DELETE
            | &axum::http::Method::PATCH
    ) {
        let headers = req.headers();
        let origin = headers
            .get(axum::http::header::ORIGIN)
            .and_then(|v| v.to_str().ok());
        let referer = headers
            .get(axum::http::header::REFERER)
            .and_then(|v| v.to_str().ok());
        let host = headers
            .get("x-forwarded-host")
            .or_else(|| headers.get(axum::http::header::HOST))
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(',').next().unwrap_or(s).trim())
            .unwrap_or("");
        let has_session_cookie = headers
            .get_all(axum::http::header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .any(|s| s.contains("admin_session="));

        let matches_host = |val: &str| -> bool {
            if host.is_empty() {
                return false;
            }
            let Ok(parsed) = url::Url::parse(val) else {
                return false;
            };
            if !matches!(parsed.scheme(), "http" | "https") {
                return false;
            }
            let Some(parsed_host) = parsed.host_str() else {
                return false;
            };
            let parsed_host_port = match parsed.port() {
                Some(p) => format!("{parsed_host}:{p}"),
                None => parsed_host.to_string(),
            };
            parsed_host_port.eq_ignore_ascii_case(host) || parsed_host.eq_ignore_ascii_case(host)
        };

        let matched = if let Some(o) = origin {
            matches_host(o)
        } else if let Some(r) = referer {
            matches_host(r)
        } else {
            // Reject cookie-authenticated mutating requests missing both Origin and Referer.
            !has_session_cookie
        };

        if !matched {
            warn!(
                "Blocked potential CSRF request. Origin ({:?}) and Referer ({:?}) did not match Host header ({:?}).",
                origin, referer, host
            );
            return Err(StatusCode::FORBIDDEN);
        }
    }
    Ok(next.run(req).await)
}

#[cfg(test)]
mod oauth_tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    async fn build_test_app(
        google_config: Option<GoogleOauthConfig>,
        oidc_config: Option<OidcConfig>,
    ) -> Router {
        build_test_app_internal(google_config, oidc_config, "").await
    }

    async fn build_test_app_with_base(app_base: &'static str) -> Router {
        build_test_app_internal(None, None, app_base).await
    }

    async fn build_test_app_internal(
        google_config: Option<GoogleOauthConfig>,
        oidc_config: Option<OidcConfig>,
        app_base: &'static str,
    ) -> Router {
        unsafe {
            std::env::set_var("ADMIN_EMAIL", "admin@example.com");
        }
        let _ = std::fs::remove_file("data/recipes.db"); // Deterministic db state
        let _ = std::fs::create_dir_all("frontend/dist");
        let index_file = std::path::Path::new("frontend/dist/index.html");
        if !index_file.exists() {
            let _ = std::fs::write(
                index_file,
                r#"<!DOCTYPE html><html><head><title>SPA</title><link rel="manifest" href="manifest.json" /><link rel="apple-touch-icon" href="icon-192.png" /></head><body><div id="root"></div></body></html>"#,
            );
        }
        let rp_id = "localhost".to_string();
        let rp_origin = url::Url::parse("http://localhost:3000").unwrap();
        let webauthn_builder = webauthn_rs::WebauthnBuilder::new(&rp_id, &rp_origin).unwrap();
        let webauthn = std::sync::Arc::new(webauthn_builder.build().unwrap());
        let reg_states =
            std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
        let auth_states =
            std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));

        let state = AppState {
            key: axum_extra::extract::cookie::Key::generate(),
            password_hash: "".to_string(),
            app_base,
            google_oauth: google_config,
            oidc: oidc_config,
            webauthn,
            reg_states,
            auth_states,
            api_token: None,
            log_buffer: logs::LogBuffer::new(200),
        };

        storage::db_init(&state.password_hash, "admin@example.com").unwrap();

        let static_assets = Router::new()
            .nest_service("/static", ServeDir::new("static"))
            .nest_service("/uploads", ServeDir::new("data/uploads"))
            .nest_service("/data/uploads", ServeDir::new("data/uploads"))
            .nest_service("/assets", ServeDir::new("frontend/dist/assets"))
            .nest_service("/app/assets", ServeDir::new("frontend/dist/assets"))
            .nest_service(
                "/app",
                ServeDir::new("frontend/dist").fallback(ServeFile::new("frontend/dist/index.html")),
            );

        let public_routes = Router::new()
            .route("/manifest.json", get(dynamic_manifest_json))
            .route("/", get(default_index))
            .route("/meal-plan", get(default_index))
            .route("/meal-plan/", get(default_index))
            .route("/login", get(login_form).post(login_submit))
            .route("/login/google", get(login_google))
            .route("/login/google/callback", get(login_google_callback))
            .route("/login/oidc", get(login_oidc))
            .route("/login/mobile-exchange", get(login_mobile_exchange))
            .route("/login/oidc/callback", get(login_oidc_callback))
            .route("/logout/oidc/backchannel", post(logout_oidc_backchannel))
            .route("/oidc/backchannel-logout", post(logout_oidc_backchannel))
            .route(
                "/login/oidc/backchannel-logout",
                post(logout_oidc_backchannel),
            )
            .route("/register", get(register_form).post(register_submit))
            .route("/logout", post(logout))
            .route("/export", get(export_data_page))
            .route("/spa", get(redirect_to_app))
            .route("/spa/", get(redirect_to_app))
            .merge(static_assets);

        let mut app = Router::new().merge(public_routes).nest(
            "/api/v1",
            api::router(state.clone()).with_state(state.clone()),
        );

        if !state.app_base.is_empty() {
            let base = state.app_base.trim_end_matches('/');
            app = app
                .nest(
                    &format!("{}/api/v1", base),
                    api::router(state.clone()).with_state(state.clone()),
                )
                .route(base, get(default_index))
                .route(&format!("{}/", base), get(default_index))
                .route(&format!("{}/meal-plan", base), get(default_index))
                .route(&format!("{}/meal-plan/", base), get(default_index));
        }

        app.fallback(spa_fallback).with_state(state)
    }

    #[tokio::test]
    async fn test_google_oauth_disabled_by_default() {
        let app = build_test_app(None, None).await;

        let req = Request::builder()
            .method("GET")
            .uri("/api/v1/auth/me")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["config"]["google_auth_enabled"], false);
        assert_eq!(json["config"]["oidc_auth_enabled"], false);
    }

    #[tokio::test]
    async fn test_google_oauth_enabled_shows_button() {
        let config = GoogleOauthConfig {
            client_id: "test-client-id".to_string(),
            client_secret: "test-client-secret".to_string(),
            redirect_uri: "http://localhost/callback".to_string(),
            admin_email: "admin@example.com".to_string(),
        };
        let app = build_test_app(Some(config), None).await;

        let req = Request::builder()
            .method("GET")
            .uri("/api/v1/auth/me")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["config"]["google_auth_enabled"], true);
    }

    #[tokio::test]
    async fn test_google_oauth_redirect() {
        let config = GoogleOauthConfig {
            client_id: "test-client-id".to_string(),
            client_secret: "test-client-secret".to_string(),
            redirect_uri: "http://localhost/callback".to_string(),
            admin_email: "admin@example.com".to_string(),
        };
        let app = build_test_app(Some(config), None).await;

        let req = Request::builder()
            .method("GET")
            .uri("/login/google")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = response
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(location.contains("accounts.google.com"));
        assert!(location.contains("client_id=test-client-id"));
        assert!(location.contains("redirect_uri=http%3A%2F%2Flocalhost%2Fcallback"));
        assert!(location.contains("state="));
        assert!(location.contains("prompt=select_account"));

        let cookies: Vec<String> = response
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(str::to_string)
            .collect();
        assert!(
            cookies.iter().any(|c| c.contains("oauth_state=")),
            "expected oauth_state cookie, got: {cookies:?}"
        );
        assert!(
            cookies.iter().any(|c| c.contains("oauth_nonce=")),
            "expected oauth_nonce cookie"
        );
        assert!(
            cookies.iter().any(|c| c.contains("oauth_verifier=")),
            "expected oauth_verifier cookie"
        );
    }

    #[tokio::test]
    async fn test_google_oauth_callback_csrf_protection() {
        let config = GoogleOauthConfig {
            client_id: "test-client-id".to_string(),
            client_secret: "test-client-secret".to_string(),
            redirect_uri: "http://localhost/callback".to_string(),
            admin_email: "admin@example.com".to_string(),
        };
        let app = build_test_app(Some(config), None).await;

        let req = Request::builder()
            .method("GET")
            .uri("/login/google/callback?code=some-code&state=mismatched-state")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = response
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(location.contains("/login?error=Invalid+session+state"));
    }

    #[tokio::test]
    async fn test_oidc_enabled_shows_button() {
        let oidc_config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "oidc-client".to_string(),
            client_secret: "oidc-secret".to_string(),
            redirect_uri: "http://localhost:3000/login/oidc/callback".to_string(),
            scopes: "openid email profile".to_string(),
            admin_group: "admins".to_string(),
            issuer_url: None,
            auth_url: Some("https://id.example.com/authorize".to_string()),
            token_url: Some("https://id.example.com/api/oidc/token".to_string()),
            userinfo_url: Some("https://id.example.com/api/oidc/userinfo".to_string()),
        };
        let app = build_test_app(None, Some(oidc_config)).await;

        let req = Request::builder()
            .method("GET")
            .uri("/api/v1/auth/me")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["config"]["oidc_auth_enabled"], true);
        assert_eq!(json["config"]["oidc_provider_name"], "Pocket ID");
        assert_eq!(json["config"]["google_auth_enabled"], false);
    }

    #[tokio::test]
    async fn test_oidc_and_google_both_enabled_shows_both_buttons() {
        let google_config = GoogleOauthConfig {
            client_id: "google-client".to_string(),
            client_secret: "google-secret".to_string(),
            redirect_uri: "http://localhost/callback".to_string(),
            admin_email: "admin@example.com".to_string(),
        };
        let oidc_config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "oidc-client".to_string(),
            client_secret: "oidc-secret".to_string(),
            redirect_uri: "http://localhost:3000/login/oidc/callback".to_string(),
            scopes: "openid email profile".to_string(),
            admin_group: "admins".to_string(),
            issuer_url: None,
            auth_url: Some("https://id.example.com/authorize".to_string()),
            token_url: Some("https://id.example.com/api/oidc/token".to_string()),
            userinfo_url: Some("https://id.example.com/api/oidc/userinfo".to_string()),
        };
        let app = build_test_app(Some(google_config), Some(oidc_config)).await;

        let req = Request::builder()
            .method("GET")
            .uri("/api/v1/auth/me")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["config"]["oidc_auth_enabled"], true);
        assert_eq!(json["config"]["google_auth_enabled"], true);
    }

    #[tokio::test]
    async fn test_oidc_redirect() {
        let oidc_config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "oidc-client-123".to_string(),
            client_secret: "secret-abc".to_string(),
            redirect_uri: "http://localhost:3000/login/oidc/callback".to_string(),
            scopes: "openid email profile".to_string(),
            admin_group: "admins".to_string(),
            issuer_url: None,
            auth_url: Some("https://id.example.com/authorize".to_string()),
            token_url: Some("https://id.example.com/api/oidc/token".to_string()),
            userinfo_url: Some("https://id.example.com/api/oidc/userinfo".to_string()),
        };
        let app = build_test_app(None, Some(oidc_config)).await;

        let req = Request::builder()
            .method("GET")
            .uri("/login/oidc")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = response
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(location.contains("https://id.example.com/authorize"));
        assert!(location.contains("client_id=oidc-client-123"));
        assert!(
            location
                .contains("redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Flogin%2Foidc%2Fcallback")
        );
        assert!(location.contains("scope=openid+email+profile"));
        assert!(location.contains("state="));
        // Verify PKCE parameters are present
        assert!(location.contains("code_challenge="));
        assert!(location.contains("code_challenge_method=S256"));

        let cookie_headers: Vec<String> = response
            .headers()
            .get_all("set-cookie")
            .iter()
            .map(|v| v.to_str().unwrap().to_string())
            .collect();
        let combined = cookie_headers.join(" ");
        assert!(combined.contains("oidc_state="));
        assert!(combined.contains("oidc_verifier="));
    }

    #[tokio::test]
    async fn test_oidc_callback_csrf_protection() {
        let oidc_config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "test-client".to_string(),
            client_secret: "test-secret".to_string(),
            redirect_uri: "http://localhost:3000/login/oidc/callback".to_string(),
            scopes: "openid email profile".to_string(),
            admin_group: "admins".to_string(),
            issuer_url: None,
            auth_url: Some("https://id.example.com/authorize".to_string()),
            token_url: Some("https://id.example.com/api/oidc/token".to_string()),
            userinfo_url: Some("https://id.example.com/api/oidc/userinfo".to_string()),
        };
        let app = build_test_app(None, Some(oidc_config)).await;

        let req = Request::builder()
            .method("GET")
            .uri("/login/oidc/callback?code=fake-code&state=mismatched-csrf-token")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = response
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(location.contains("/login?error=Invalid+session+state"));
    }

    #[tokio::test]
    async fn test_oidc_endpoint_resolution_from_endpoints() {
        let config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "id".to_string(),
            client_secret: "sec".to_string(),
            redirect_uri: "uri".to_string(),
            scopes: "openid".to_string(),
            admin_group: "admins".to_string(),
            issuer_url: None,
            auth_url: Some("https://id.example.com/auth".to_string()),
            token_url: Some("https://id.example.com/token".to_string()),
            userinfo_url: Some("https://id.example.com/userinfo".to_string()),
        };

        let (auth, token, userinfo) = config.resolve_endpoints().await.unwrap();
        assert_eq!(auth, "https://id.example.com/auth");
        assert_eq!(token, "https://id.example.com/token");
        assert_eq!(
            userinfo,
            Some("https://id.example.com/userinfo".to_string())
        );
    }

    #[test]
    fn test_startup_with_oidc_without_admin_env_vars() {
        // When OIDC is configured, ADMIN_EMAIL and ADMIN_PASSWORD_HASH are optional
        let res = resolve_startup_admin_credentials(None, None, true);
        assert!(res.is_ok());
        let (email, hash) = res.unwrap();
        assert_eq!(email, "");
        assert_eq!(hash, "");

        // When OIDC is NOT configured and ADMIN_EMAIL is missing, startup fails
        let err_res = resolve_startup_admin_credentials(None, None, false);
        assert!(err_res.is_err());

        // Also verify db_init succeeds with empty admin_email and password_hash
        let _ = std::fs::create_dir_all("data");
        assert!(storage::db_init("", "").is_ok());
    }

    #[tokio::test]
    async fn test_oidc_callback_grants_admin_to_custom_group_member() {
        // Start a mock OIDC server for /token and /userinfo
        let mock_oidc = Router::new()
            .route(
                "/token",
                post(|| async {
                    Json(serde_json::json!({
                        "access_token": "mock-access-token",
                        "token_type": "Bearer"
                    }))
                }),
            )
            .route(
                "/userinfo",
                get(|| async {
                    Json(serde_json::json!({
                        "sub": "oidc-user-1",
                        "email": "chef-admin@example.com",
                        "email_verified": true,
                        "groups": ["recipe-masters", "users"]
                    }))
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, mock_oidc).await.unwrap();
        });

        let oidc_config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "oidc-client".to_string(),
            client_secret: "oidc-secret".to_string(),
            redirect_uri: "http://localhost:3000/login/oidc/callback".to_string(),
            scopes: "openid email profile groups".to_string(),
            admin_group: "recipe-masters".to_string(),
            issuer_url: None,
            auth_url: Some(format!("http://{}/authorize", addr)),
            token_url: Some(format!("http://{}/token", addr)),
            userinfo_url: Some(format!("http://{}/userinfo", addr)),
        };

        let app = build_test_app(None, Some(oidc_config)).await;

        // 1. Initiate OIDC login to obtain signed oidc_state & oidc_verifier cookies
        let req_init = Request::builder()
            .method("GET")
            .uri("/login/oidc")
            .body(Body::empty())
            .unwrap();
        let res_init = app.clone().oneshot(req_init).await.unwrap();
        assert_eq!(res_init.status(), StatusCode::SEE_OTHER);

        let location = res_init
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let parsed_url = reqwest::Url::parse(&location).unwrap();
        let state_param = parsed_url
            .query_pairs()
            .find(|(k, _)| k == "state")
            .map(|(_, v)| v.to_string())
            .unwrap();

        let cookies: Vec<String> = res_init
            .headers()
            .get_all("set-cookie")
            .iter()
            .map(|v| v.to_str().unwrap().split(';').next().unwrap().to_string())
            .collect();
        let cookie_header = cookies.join("; ");

        // 2. Call /login/oidc/callback with the matching state and cookies
        let req_cb = Request::builder()
            .method("GET")
            .uri(format!(
                "/login/oidc/callback?code=valid-code&state={}",
                state_param
            ))
            .header("cookie", &cookie_header)
            .body(Body::empty())
            .unwrap();
        let res_cb = app.clone().oneshot(req_cb).await.unwrap();
        assert_eq!(res_cb.status(), StatusCode::SEE_OTHER);

        let session_cookie = res_cb
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| s.starts_with("admin_session=") && !s.starts_with("admin_session=;"))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        // 3. Verify /api/v1/auth/me reports is_admin = true for the OIDC group member
        let req_me = Request::builder()
            .method("GET")
            .uri("/api/v1/auth/me")
            .header("cookie", &session_cookie)
            .body(Body::empty())
            .unwrap();
        let res_me = app.oneshot(req_me).await.unwrap();
        assert_eq!(res_me.status(), StatusCode::OK);
        let body = res_me.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["user"]["email"], "chef-admin@example.com");
        assert_eq!(json["user"]["is_admin"], true);
    }

    #[tokio::test]
    async fn test_oidc_callback_requires_mfa_when_enabled() {
        let mock_oidc = Router::new()
            .route(
                "/token",
                post(|| async {
                    Json(serde_json::json!({
                        "access_token": "mock-access-token",
                        "token_type": "Bearer"
                    }))
                }),
            )
            .route(
                "/userinfo",
                get(|| async {
                    Json(serde_json::json!({
                        "sub": "oidc-mfa-user",
                        "email": "mfa-sso@example.com",
                        "email_verified": true
                    }))
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, mock_oidc).await.unwrap();
        });

        let oidc_config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "oidc-client".to_string(),
            client_secret: "oidc-secret".to_string(),
            redirect_uri: "http://localhost:3000/login/oidc/callback".to_string(),
            scopes: "openid email profile".to_string(),
            admin_group: "admins".to_string(),
            issuer_url: None,
            auth_url: Some(format!("http://{}/authorize", addr)),
            token_url: Some(format!("http://{}/token", addr)),
            userinfo_url: Some(format!("http://{}/userinfo", addr)),
        };

        let app = build_test_app(None, Some(oidc_config)).await;

        // Seed user with MFA enabled
        let user = models::User {
            id: uuid::Uuid::new_v4().to_string(),
            email: "mfa-sso@example.com".to_string(),
            password_hash: "".to_string(),
            created_at: "".to_string(),
            is_admin: false,
        };
        storage::save_user(&user).unwrap();
        let secret = mfa::generate_secret_base32();
        storage::save_user_mfa_pending(&user.id, &secret).unwrap();
        let (_plain, hashed) = mfa::generate_recovery_codes();
        storage::enable_user_mfa(&user.id, &hashed).unwrap();

        // 1. Initiate OIDC login
        let req_init = Request::builder()
            .method("GET")
            .uri("/login/oidc")
            .body(Body::empty())
            .unwrap();
        let res_init = app.clone().oneshot(req_init).await.unwrap();
        assert_eq!(res_init.status(), StatusCode::SEE_OTHER);

        let location = res_init
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let state_param = reqwest::Url::parse(&location)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "state")
            .map(|(_, v)| v.to_string())
            .unwrap();
        let init_cookies = res_init
            .headers()
            .get_all("set-cookie")
            .iter()
            .map(|v| v.to_str().unwrap().split(';').next().unwrap().to_string())
            .collect::<Vec<_>>()
            .join("; ");

        // 2. Callback must redirect to /login?mfa=1 with mfa_pending cookie and NO admin_session
        let req_cb = Request::builder()
            .method("GET")
            .uri(format!(
                "/login/oidc/callback?code=valid-code&state={}",
                state_param
            ))
            .header("cookie", &init_cookies)
            .body(Body::empty())
            .unwrap();
        let res_cb = app.clone().oneshot(req_cb).await.unwrap();
        assert_eq!(res_cb.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            res_cb.headers().get("location").unwrap().to_str().unwrap(),
            "/login?mfa=1"
        );
        let set_cookies: Vec<String> = res_cb
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(|s| s.to_string())
            .collect();
        assert!(
            !set_cookies
                .iter()
                .any(|s| s.starts_with("admin_session=") && !s.starts_with("admin_session=;")),
            "admin_session must not be set before MFA verification"
        );
        let pending_cookie = set_cookies
            .iter()
            .find(|s| s.starts_with("mfa_pending="))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        // 3. Invalid code returns 401
        let req_bad = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/mfa/verify")
            .header("content-type", "application/json")
            .header("cookie", &pending_cookie)
            .body(Body::from(r#"{"totp_code":"000000"}"#))
            .unwrap();
        let res_bad = app.clone().oneshot(req_bad).await.unwrap();
        assert_eq!(res_bad.status(), StatusCode::UNAUTHORIZED);

        // 4. Valid TOTP code completes sign-in and sets admin_session
        let valid_code = mfa::build_totp(&secret, &user.email, "RustRecipes")
            .unwrap()
            .generate_current()
            .unwrap();
        let req_ok = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/mfa/verify")
            .header("content-type", "application/json")
            .header("cookie", &pending_cookie)
            .body(Body::from(
                serde_json::json!({ "totp_code": valid_code }).to_string(),
            ))
            .unwrap();
        let res_ok = app.clone().oneshot(req_ok).await.unwrap();
        assert_eq!(res_ok.status(), StatusCode::OK);
        let session_cookie = res_ok
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| s.starts_with("admin_session=") && !s.starts_with("admin_session=;"))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        let req_me = Request::builder()
            .method("GET")
            .uri("/api/v1/auth/me")
            .header("cookie", &session_cookie)
            .body(Body::empty())
            .unwrap();
        let res_me = app.oneshot(req_me).await.unwrap();
        assert_eq!(res_me.status(), StatusCode::OK);
        let body = res_me.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["user"]["email"], "mfa-sso@example.com");
    }

    #[tokio::test]
    async fn test_logout_get_rejected_and_post_succeeds() {
        let app = build_test_app(None, None).await;

        let get_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/logout")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_res.status(), StatusCode::METHOD_NOT_ALLOWED);

        let req = Request::builder()
            .method("POST")
            .uri("/logout")
            .header("host", "localhost:3000")
            .header("origin", "http://localhost:3000")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = response
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap();
        assert_eq!(location, "/");
        let cookie_header = response
            .headers()
            .get("set-cookie")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(cookie_header.contains("admin_session=;"));
    }

    #[tokio::test]
    async fn test_spa_routing() {
        let app = build_test_app(None, None).await;

        // / serves modern UI index.html (200 OK) with injected base and app_base
        let req_root = Request::builder().uri("/").body(Body::empty()).unwrap();
        let res_root = app.clone().oneshot(req_root).await.unwrap();
        assert_eq!(res_root.status(), StatusCode::OK);
        let root_body = res_root.into_body().collect().await.unwrap().to_bytes();
        let root_str = String::from_utf8(root_body.to_vec()).unwrap();
        assert!(root_str.contains("<base href=\"/\" />"));
        assert!(root_str.contains(r#"<meta name="app-base" content="" />"#));

        // /app serves index.html directly
        let req_app = Request::builder().uri("/app").body(Body::empty()).unwrap();
        let res_app = app.clone().oneshot(req_app).await.unwrap();
        assert_eq!(res_app.status(), StatusCode::OK);

        // /spa redirects to /app/
        let req_spa = Request::builder().uri("/spa").body(Body::empty()).unwrap();
        let res_spa = app.clone().oneshot(req_spa).await.unwrap();
        assert_eq!(res_spa.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(
            res_spa.headers().get("location").unwrap().to_str().unwrap(),
            "/app/"
        );

        // /app/ returns 200 OK index.html
        let req_slash = Request::builder().uri("/app/").body(Body::empty()).unwrap();
        let res_slash = app.clone().oneshot(req_slash).await.unwrap();
        assert_eq!(res_slash.status(), StatusCode::OK);

        // /export unauthenticated redirects to /login
        let req_export = Request::builder()
            .uri("/export")
            .body(Body::empty())
            .unwrap();
        let res_export = app.oneshot(req_export).await.unwrap();
        assert_eq!(res_export.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            res_export
                .headers()
                .get("location")
                .unwrap()
                .to_str()
                .unwrap(),
            "/login"
        );
    }

    #[tokio::test]
    async fn test_spa_subpath_base_injection() {
        let app = build_test_app_with_base("/recipes").await;
        let req = Request::builder().uri("/").body(Body::empty()).unwrap();
        let res = app.oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let html = String::from_utf8(body.to_vec()).unwrap();
        assert!(html.contains("<base href=\"/recipes/\" />"));
        assert!(html.contains(r#"<meta name="app-base" content="/recipes" />"#));
        assert!(html.contains(r#"href="/recipes/manifest.json?v=2""#));
        assert!(html.contains(r#"href="/recipes/icon-192.png""#));
    }

    #[tokio::test]
    async fn test_dynamic_manifest_json_android_and_subpath() {
        let app = build_test_app_with_base("/recipes").await;

        // Android UA: omits desktop-only file_handlers, keeps explicit /recipes/ URLs & share_target
        let req_android = Request::builder()
            .uri("/manifest.json")
            .header(
                axum::http::header::USER_AGENT,
                "Mozilla/5.0 (Linux; Android 14) Chrome/126.0.0.0 Mobile Safari/537.36",
            )
            .body(Body::empty())
            .unwrap();
        let res_android = app.clone().oneshot(req_android).await.unwrap();
        assert_eq!(res_android.status(), StatusCode::OK);
        let body_android = res_android.into_body().collect().await.unwrap().to_bytes();
        let json_android: serde_json::Value = serde_json::from_slice(&body_android).unwrap();
        assert_eq!(json_android["id"], "/recipes/");
        assert_eq!(json_android["start_url"], "/recipes/");
        assert_eq!(json_android["scope"], "/recipes/");
        assert_eq!(
            json_android["share_target"]["action"],
            "/recipes/share-target"
        );
        assert!(json_android.get("file_handlers").is_none());
        assert_eq!(json_android["icons"][0]["src"], "/recipes/icon-192.png");

        // Desktop UA: keeps file_handlers with resolved /recipes/ action
        let req_desktop = Request::builder()
            .uri("/manifest.json")
            .header(
                axum::http::header::USER_AGENT,
                "Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0.0.0 Safari/537.36",
            )
            .body(Body::empty())
            .unwrap();
        let res_desktop = app.oneshot(req_desktop).await.unwrap();
        assert_eq!(res_desktop.status(), StatusCode::OK);
        let body_desktop = res_desktop.into_body().collect().await.unwrap().to_bytes();
        let json_desktop: serde_json::Value = serde_json::from_slice(&body_desktop).unwrap();
        assert_eq!(
            json_desktop["file_handlers"][0]["action"],
            "/recipes/?opened_file=1"
        );
    }

    fn build_mock_jwt(claims: &serde_json::Value) -> String {
        let header = base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            r#"{"alg":"RS256","typ":"logout+jwt"}"#.as_bytes(),
        );
        let payload = base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            serde_json::to_vec(claims).unwrap(),
        );
        format!("{}.{}.mock-signature", header, payload)
    }

    #[tokio::test]
    async fn test_oidc_backchannel_logout_revokes_active_session() {
        let id_token = build_mock_jwt(&serde_json::json!({
            "sub": "oidc-user-bc-1",
            "sid": "oidc-session-42",
            "email": "bc-user@example.com",
            "email_verified": true,
            "groups": ["users"]
        }));

        let id_token_clone = id_token.clone();
        let mock_oidc = Router::new()
            .route(
                "/token",
                post(move || {
                    let tok = id_token_clone.clone();
                    async move {
                        Json(serde_json::json!({
                            "access_token": "mock-access-token",
                            "token_type": "Bearer",
                            "id_token": tok
                        }))
                    }
                }),
            )
            .route(
                "/userinfo",
                get(|| async {
                    Json(serde_json::json!({
                        "sub": "oidc-user-bc-1",
                        "email": "bc-user@example.com",
                        "email_verified": true
                    }))
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, mock_oidc).await.unwrap();
        });

        let oidc_config = OidcConfig {
            provider_name: "Pocket ID".to_string(),
            client_id: "oidc-client".to_string(),
            client_secret: "oidc-secret".to_string(),
            redirect_uri: "http://localhost:3000/login/oidc/callback".to_string(),
            scopes: "openid email profile".to_string(),
            admin_group: "admins".to_string(),
            issuer_url: Some("https://id.example.com".to_string()),
            auth_url: Some(format!("http://{}/authorize", addr)),
            token_url: Some(format!("http://{}/token", addr)),
            userinfo_url: Some(format!("http://{}/userinfo", addr)),
        };

        let app = build_test_app(None, Some(oidc_config)).await;

        // 1. Complete OIDC login
        let res_init = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/login/oidc")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let location = res_init
            .headers()
            .get("location")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let parsed_url = reqwest::Url::parse(&location).unwrap();
        let state_param = parsed_url
            .query_pairs()
            .find(|(k, _)| k == "state")
            .map(|(_, v)| v.to_string())
            .unwrap();
        let cookie_header = res_init
            .headers()
            .get_all("set-cookie")
            .iter()
            .map(|v| v.to_str().unwrap().split(';').next().unwrap().to_string())
            .collect::<Vec<_>>()
            .join("; ");

        let res_cb = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!(
                        "/login/oidc/callback?code=valid-code&state={}",
                        state_param
                    ))
                    .header("cookie", &cookie_header)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_cb.status(), StatusCode::SEE_OTHER);

        let session_cookie = res_cb
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| s.starts_with("admin_session=") && !s.starts_with("admin_session=;"))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        // 2. Verify session is authenticated before back-channel logout
        let res_me_before = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/auth/me")
                    .header("cookie", &session_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let me_before_bytes = res_me_before
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        let me_before_json: serde_json::Value = serde_json::from_slice(&me_before_bytes).unwrap();
        assert_eq!(me_before_json["user"]["email"], "bc-user@example.com");

        // 3. Reject a logout_token that contains a prohibited `nonce` claim
        let bad_logout_token = build_mock_jwt(&serde_json::json!({
            "iss": "https://id.example.com",
            "sub": "oidc-user-bc-1",
            "aud": "oidc-client",
            "iat": 1700000000,
            "jti": "logout-bad-1",
            "nonce": "prohibited-nonce",
            "events": {
                "http://schemas.openid.net/event/backchannel-logout": {}
            }
        }));
        let res_bad_bc = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/logout/oidc/backchannel")
                    .header("content-type", "application/x-www-form-urlencoded")
                    .body(Body::from(format!("logout_token={}", bad_logout_token)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_bad_bc.status(), StatusCode::BAD_REQUEST);

        // 4. Unsigned / forged OIDC back-channel logout token must be rejected (400)
        // because JWKS signature verification is required (H-6).
        let valid_logout_token = build_mock_jwt(&serde_json::json!({
            "iss": "https://id.example.com",
            "sub": "oidc-user-bc-1",
            "sid": "oidc-session-42",
            "aud": "oidc-client",
            "iat": 1700000000,
            "jti": "logout-ok-1",
            "events": {
                "http://schemas.openid.net/event/backchannel-logout": {}
            }
        }));
        let res_bc = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/logout/oidc/backchannel")
                    .header("content-type", "application/x-www-form-urlencoded")
                    .body(Body::from(format!("logout_token={}", valid_logout_token)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_bc.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            res_bc
                .headers()
                .get("cache-control")
                .unwrap()
                .to_str()
                .unwrap(),
            "no-store"
        );

        // 5. Session remains active after rejected unsigned logout_token
        let res_me_after = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/auth/me")
                    .header("cookie", &session_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let me_after_bytes = res_me_after.into_body().collect().await.unwrap().to_bytes();
        let me_after_json: serde_json::Value = serde_json::from_slice(&me_after_bytes).unwrap();
        assert!(!me_after_json["user"].is_null());

        // 6. JTI replay tracking rejects duplicate jti values
        let jti_test = format!("jti-test-{}", uuid::Uuid::new_v4());
        assert!(record_logout_jti(&jti_test));
        assert!(!record_logout_jti(&jti_test));
    }

    #[test]
    fn test_mobile_state_validation_and_mfa_lockout() {
        assert_eq!(
            validate_mobile_state(Some("abc-123_XYZ")),
            Some("abc-123_XYZ".to_string())
        );
        assert!(validate_mobile_state(Some("bad state!")).is_none());
        assert!(validate_mobile_state(Some(&"a".repeat(129))).is_none());
        assert!(validate_mobile_state(Some("")).is_none());

        let cid = create_mfa_challenge("u1", "local", None, None);
        assert!(peek_mfa_challenge(&cid).is_some());
        for _ in 0..4 {
            record_mfa_challenge_failure(&cid);
            assert!(peek_mfa_challenge(&cid).is_some());
        }
        // 5th failure invalidates challenge
        record_mfa_challenge_failure(&cid);
        assert!(peek_mfa_challenge(&cid).is_none());
    }

    async fn build_non_destructive_app() -> (Router, AppState) {
        unsafe {
            std::env::set_var("ADMIN_EMAIL", "admin@example.com");
        }
        let rp_id = "localhost".to_string();
        let rp_origin = url::Url::parse("http://localhost:3000").unwrap();
        let webauthn_builder = webauthn_rs::WebauthnBuilder::new(&rp_id, &rp_origin).unwrap();
        let webauthn = std::sync::Arc::new(webauthn_builder.build().unwrap());
        let state = AppState {
            key: axum_extra::extract::cookie::Key::generate(),
            password_hash: "".to_string(),
            app_base: "",
            google_oauth: None,
            oidc: None,
            webauthn,
            reg_states: std::sync::Arc::new(
                std::sync::Mutex::new(std::collections::HashMap::new()),
            ),
            auth_states: std::sync::Arc::new(std::sync::Mutex::new(
                std::collections::HashMap::new(),
            )),
            api_token: None,
            log_buffer: logs::LogBuffer::new(200),
        };
        storage::db_init(&state.password_hash, "admin@example.com").unwrap();
        let app = Router::new()
            .route("/login", get(login_form).post(login_submit))
            .route("/register", post(register_submit))
            .route("/login/mobile/exchange", get(login_mobile_exchange))
            .route("/upload-image", post(upload_image))
            .route("/upload-csv", post(upload_csv))
            .route("/api/docs", get(|| async { StatusCode::OK }))
            .route("/uploads/test.png", get(|| async { StatusCode::OK }))
            .route("/assets/app.js", get(|| async { StatusCode::OK }))
            .route("/api/v1/ok", post(|| async { StatusCode::OK }))
            .fallback(spa_fallback)
            .layer(axum::middleware::from_fn(csrf_header_check))
            .layer(axum::middleware::from_fn(add_security_headers))
            .with_state(state.clone());
        (app, state)
    }

    #[tokio::test]
    async fn test_security_headers_and_csrf_middleware() {
        let (app, _state) = build_non_destructive_app().await;

        // Default route gets strict CSP & security headers
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/history")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            res.headers().get("X-Content-Type-Options").unwrap(),
            "nosniff"
        );
        assert_eq!(res.headers().get("X-Frame-Options").unwrap(), "SAMEORIGIN");
        assert!(res.headers().get("Content-Security-Policy").is_some());

        // /uploads/ gets sandbox CSP + immutable cache header
        let up_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/uploads/test.png")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            up_res
                .headers()
                .get("Content-Security-Policy")
                .unwrap()
                .to_str()
                .unwrap()
                .contains("sandbox")
        );
        assert!(up_res.headers().get("Cache-Control").is_some());

        // /api/docs gets Swagger CSP
        let docs_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/docs")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            docs_res
                .headers()
                .get("Content-Security-Policy")
                .unwrap()
                .to_str()
                .unwrap()
                .contains("cdn.jsdelivr.net")
        );

        // /assets/ gets immutable cache header
        let asset_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/assets/app.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(asset_res.headers().get("Cache-Control").is_some());

        // CSRF: mismatched Origin blocked with 403
        let bad_csrf = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/ok")
                    .header("Host", "localhost:3000")
                    .header("Origin", "https://evil.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_csrf.status(), StatusCode::FORBIDDEN);

        // CSRF: matching Origin passes
        let good_csrf = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/ok")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(good_csrf.status(), StatusCode::OK);

        // CSRF: session cookie POST missing both Origin & Referer rejected
        let missing_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/ok")
                    .header("Host", "localhost:3000")
                    .header("Cookie", "admin_session=abc")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_origin.status(), StatusCode::FORBIDDEN);

        // CSRF: Bearer token bypasses Origin check
        let bearer_ok = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/ok")
                    .header("Authorization", "Bearer some-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bearer_ok.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn test_register_login_and_mobile_exchange_handlers() {
        let (app, _state) = build_non_destructive_app().await;
        let email = format!("reg-cov-{}@example.com", uuid::Uuid::new_v4().as_simple());

        // Short password rejected
        let short_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/register")
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .body(Body::from(format!("email={email}&password=123")))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(short_res.status(), StatusCode::BAD_REQUEST);

        // Valid registration succeeds (redirect or 200)
        let reg_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/register")
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .body(Body::from(format!("email={email}&password=password1234")))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            reg_res.status() == StatusCode::SEE_OTHER
                || reg_res.status() == StatusCode::FOUND
                || reg_res.status() == StatusCode::OK
        );

        // Duplicate registration rejected
        let dup_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/register")
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .body(Body::from(format!("email={email}&password=password1234")))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(dup_res.status().is_client_error());

        // Login wrong password
        let bad_login = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/login")
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .body(Body::from(format!("email={email}&password=wrong")))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_login.status(), StatusCode::UNAUTHORIZED);

        // Login valid password
        let ok_login = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/login")
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .body(Body::from(format!("email={email}&password=password1234")))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            ok_login.status() == StatusCode::SEE_OTHER || ok_login.status() == StatusCode::FOUND
        );

        // Mobile exchange: invalid token redirects cleanly without setting session cookie
        let bad_ex = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/login/mobile/exchange?code=invalid-code-xyz")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(bad_ex.status() == StatusCode::SEE_OTHER || bad_ex.status() == StatusCode::FOUND);
        assert!(
            bad_ex
                .headers()
                .get(axum::http::header::SET_COOKIE)
                .is_none()
        );

        // SPA fallback serves index for client routes and 404 for unknown /api/ routes
        let api_404 = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/does-not-exist")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api_404.status(), StatusCode::NOT_FOUND);

        if let Some(u) = storage::find_user_by_email(&email) {
            let _ = storage::delete_user(&u.id);
        }
    }

    #[tokio::test]
    async fn test_upload_image_and_csv_handlers() {
        let (app, state) = build_non_destructive_app().await;
        let _ = std::fs::create_dir_all("data/uploads");
        let uid = format!("upl-user-{}", uuid::Uuid::new_v4().as_simple());
        storage::save_user(&models::User {
            id: uid.clone(),
            email: format!("{uid}@example.com"),
            password_hash: "hash".to_string(),
            created_at: "".to_string(),
            is_admin: false,
        })
        .unwrap();
        let token = format!("sess_{}", uuid::Uuid::new_v4());
        storage::create_user_session(&token, &uid, "test", "", "");
        let cookie = axum_extra::extract::cookie::PrivateCookieJar::new(state.key.clone())
            .add(Cookie::new("admin_session", token));
        let cookie_hdr = axum::response::IntoResponse::into_response(cookie)
            .headers()
            .get(axum::http::header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();

        let make_mp = |boundary: &str, field: &str, fname: &str, ctype: &str, data: &[u8]| {
            let mut body = Vec::new();
            body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
            body.extend_from_slice(
                format!(
                    "Content-Disposition: form-data; name=\"{field}\"; filename=\"{fname}\"\r\n"
                )
                .as_bytes(),
            );
            body.extend_from_slice(format!("Content-Type: {ctype}\r\n\r\n").as_bytes());
            body.extend_from_slice(data);
            body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
            body
        };

        // 1. SVG rejected
        let b = "----testbound1";
        let svg_body = make_mp(
            b,
            "file",
            "evil.svg",
            "image/svg+xml",
            b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
        );
        let svg_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/upload-image")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .header("Cookie", &cookie_hdr)
                    .header("Content-Type", format!("multipart/form-data; boundary={b}"))
                    .body(Body::from(svg_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(svg_res.status(), StatusCode::BAD_REQUEST);

        // 2. Invalid image bytes rejected
        let bad_img = make_mp(b, "file", "bad.png", "image/png", b"not-a-png");
        let bad_img_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/upload-image")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .header("Cookie", &cookie_hdr)
                    .header("Content-Type", format!("multipart/form-data; boundary={b}"))
                    .body(Body::from(bad_img))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_img_res.status(), StatusCode::BAD_REQUEST);

        // 3. Valid minimal 1x1 PNG accepted (and cleaned up)
        let png_bytes: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00,
            0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08,
            0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D,
            0xB0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        let good_img = make_mp(b, "file", "tiny.png", "image/png", png_bytes);
        let good_img_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/upload-image")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .header("Cookie", &cookie_hdr)
                    .header("Content-Type", format!("multipart/form-data; boundary={b}"))
                    .body(Body::from(good_img))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(good_img_res.status(), StatusCode::OK);
        let j: serde_json::Value =
            serde_json::from_slice(&good_img_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        if let Some(p) = j["data"]["file_path"].as_str() {
            let _ = std::fs::remove_file(format!("data/{p}"));
            let fname = p.trim_start_matches("uploads/");
            let _ = std::fs::remove_file(format!("data/uploads/thumbs/{fname}"));
        }

        // 4. CSV: binary bytes rejected
        let bad_csv = make_mp(b, "file", "bad.csv", "text/csv", b"a,b\x00c");
        let bad_csv_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/upload-csv")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .header("Cookie", &cookie_hdr)
                    .header("Content-Type", format!("multipart/form-data; boundary={b}"))
                    .body(Body::from(bad_csv))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_csv_res.status(), StatusCode::BAD_REQUEST);

        // 5. CSV: valid UTF-8 CSV accepted (and cleaned up)
        let good_csv = make_mp(b, "file", "probe.csv", "text/csv", b"time,core\n0,45.0\n");
        let good_csv_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/upload-csv")
                    .header("Host", "localhost:3000")
                    .header("Origin", "http://localhost:3000")
                    .header("Cookie", &cookie_hdr)
                    .header("Content-Type", format!("multipart/form-data; boundary={b}"))
                    .body(Body::from(good_csv))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(good_csv_res.status(), StatusCode::OK);
        let cj: serde_json::Value =
            serde_json::from_slice(&good_csv_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        if let Some(p) = cj["data"]["file_path"].as_str() {
            let _ = std::fs::remove_file(format!("data/{p}"));
        }

        let _ = storage::delete_user(&uid);
    }
}
