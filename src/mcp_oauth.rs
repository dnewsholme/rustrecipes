//! OAuth 2.1 Authorization Server endpoints for the MCP server.
//!
//! Implements the discovery and authorization flows expected by OAuth-only MCP
//! connectors such as Gemini:
//! - RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource`)
//! - RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`)
//! - RFC 7591 Dynamic Client Registration (`POST /oauth/register`)
//! - OAuth 2.1 Authorization Code + PKCE `S256` (`GET/POST /oauth/authorize`, `POST /oauth/token`)
//! - RFC 7009 Token Revocation (`POST /oauth/revoke`)

use axum::{
    Form,
    body::Bytes,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse, Redirect, Response},
};
use axum_extra::extract::cookie::{Cookie, PrivateCookieJar, SameSite};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{AppState, storage};

pub const OAUTH_ACCESS_TTL_SECS: i64 = 3600; // 1 hour
pub const OAUTH_REFRESH_TTL_SECS: i64 = 30 * 24 * 3600; // 30 days
pub const OAUTH_CODE_TTL_SECS: i64 = 600; // 10 minutes
pub const OAUTH_NEXT_COOKIE: &str = "oauth_next";
pub const OAUTH_CSRF_COOKIE: &str = "oauth_csrf";
pub const SUPPORTED_SCOPES: [&str; 2] = ["mcp", "recipes"];

pub(crate) fn is_safe_host_header(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
}

fn request_origin(headers: &HeaderMap) -> String {
    if !cfg!(test) {
        for env_key in ["PUBLIC_ORIGIN", "WEBAUTHN_RP_ORIGIN"] {
            if let Ok(val) = std::env::var(env_key)
                && let Ok(parsed) = url::Url::parse(val.trim())
                && matches!(parsed.scheme(), "http" | "https")
                && let Some(host) = parsed.host_str()
            {
                let port_part = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
                return format!("{}://{}{}", parsed.scheme(), host, port_part);
            }
        }
    }

    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or(s).trim())
        .filter(|s| is_safe_host_header(s))
        .unwrap_or("localhost:3000");

    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or(s).trim())
        .filter(|s| *s == "http" || *s == "https")
        .unwrap_or_else(|| {
            if host.starts_with("localhost")
                || host.starts_with("127.0.0.1")
                || host.starts_with("[::1]")
            {
                "http"
            } else {
                "https"
            }
        });

    format!("{proto}://{host}")
}

fn issuer_url(headers: &HeaderMap, app_base: &str) -> String {
    let origin = request_origin(headers);
    let base = app_base.trim_end_matches('/');
    if base.is_empty() {
        origin
    } else {
        format!("{origin}{base}")
    }
}

pub fn resource_metadata_url(headers: &HeaderMap, app_base: &str) -> String {
    format!(
        "{}/.well-known/oauth-protected-resource",
        issuer_url(headers, app_base)
    )
}

fn json_no_store(status: StatusCode, value: Value) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
            (header::PRAGMA, "no-cache"),
        ],
        value.to_string(),
    )
        .into_response()
}

fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response {
    json_no_store(
        status,
        json!({
            "error": error,
            "error_description": description
        }),
    )
}

fn redirect_with_params(base: &str, params: &[(&str, &str)]) -> Response {
    let Ok(mut parsed) = url::Url::parse(base) else {
        return oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Invalid redirect_uri",
        );
    };
    {
        let mut pairs = parsed.query_pairs_mut();
        for (k, v) in params {
            pairs.append_pair(k, v);
        }
    }
    Redirect::to(parsed.as_str()).into_response()
}

fn is_allowed_redirect_uri(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    if parsed.fragment().is_some() {
        return false;
    }
    match parsed.scheme() {
        "https" => parsed.host_str().is_some(),
        "http" => matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "::1")),
        _ => false,
    }
}

/// `GET /.well-known/oauth-protected-resource` (RFC 9728)
pub async fn protected_resource_metadata(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let issuer = issuer_url(&headers, state.app_base);
    json_no_store(
        StatusCode::OK,
        json!({
            "resource": format!("{issuer}/mcp"),
            "authorization_servers": [issuer],
            "bearer_methods_supported": ["header"],
            "scopes_supported": SUPPORTED_SCOPES,
            "resource_documentation": format!("{issuer}/api")
        }),
    )
}

/// `GET /.well-known/oauth-authorization-server` (RFC 8414)
pub async fn authorization_server_metadata(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let issuer = issuer_url(&headers, state.app_base);
    json_no_store(
        StatusCode::OK,
        json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{issuer}/oauth/authorize"),
            "token_endpoint": format!("{issuer}/oauth/token"),
            "registration_endpoint": format!("{issuer}/oauth/register"),
            "revocation_endpoint": format!("{issuer}/oauth/revoke"),
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": [
                "none",
                "client_secret_post",
                "client_secret_basic"
            ],
            "scopes_supported": SUPPORTED_SCOPES
        }),
    )
}

#[derive(Deserialize)]
pub struct RegisterClientRequest {
    client_name: Option<String>,
    redirect_uris: Option<Vec<String>>,
    token_endpoint_auth_method: Option<String>,
}

/// `POST /oauth/register` (RFC 7591 Dynamic Client Registration)
pub async fn register_client(body: Bytes) -> Response {
    let dcr_enabled = std::env::var("OAUTH_DCR_ENABLED")
        .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "false" | "0" | "no"))
        .unwrap_or(true);
    if !dcr_enabled {
        return oauth_error(
            StatusCode::FORBIDDEN,
            "access_denied",
            "Dynamic client registration is disabled",
        );
    }

    let payload: RegisterClientRequest = match serde_json::from_slice(&body) {
        Ok(p) => p,
        Err(e) => {
            return oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_client_metadata",
                &format!("Invalid JSON body: {e}"),
            );
        }
    };

    let redirect_uris = payload.redirect_uris.unwrap_or_default();
    if redirect_uris.is_empty() {
        return oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "At least one redirect_uri is required",
        );
    }
    for uri in &redirect_uris {
        if !is_allowed_redirect_uri(uri) {
            return oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_redirect_uri",
                "redirect_uri must use https:// (or http://localhost / 127.0.0.1)",
            );
        }
    }

    let auth_method = payload
        .token_endpoint_auth_method
        .as_deref()
        .map(str::trim)
        .unwrap_or("none");
    let normalized_method = match auth_method {
        "none" | "client_secret_post" | "client_secret_basic" => auth_method,
        _ => {
            return oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_client_metadata",
                "Unsupported token_endpoint_auth_method",
            );
        }
    };

    let name = payload.client_name.as_deref().unwrap_or("MCP Client");
    match storage::create_oauth_client(name, &redirect_uris, normalized_method) {
        Ok((client, raw_secret)) => {
            tracing::info!(
                client_id = %client.client_id,
                client_name = %client.client_name,
                auth_method = %client.token_endpoint_auth_method,
                "Registered OAuth MCP client"
            );
            let mut resp = json!({
                "client_id": client.client_id,
                "client_name": client.client_name,
                "redirect_uris": client.redirect_uris,
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": client.token_endpoint_auth_method,
                "client_id_issued_at": client.created_at
            });
            if let Some(secret) = raw_secret {
                resp["client_secret"] = json!(secret);
                resp["client_secret_expires_at"] = json!(0);
            }
            json_no_store(StatusCode::CREATED, resp)
        }
        Err(e) => {
            tracing::error!("Failed to register OAuth client: {e}");
            oauth_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                "Failed to persist OAuth client",
            )
        }
    }
}

#[derive(Deserialize)]
pub struct AuthorizeParams {
    response_type: Option<String>,
    client_id: Option<String>,
    redirect_uri: Option<String>,
    code_challenge: Option<String>,
    code_challenge_method: Option<String>,
    state: Option<String>,
    scope: Option<String>,
}

fn validate_authorize_params(
    params: &AuthorizeParams,
) -> Result<(storage::OAuthClient, String, String, String), Response> {
    let client_id = params
        .client_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "Missing client_id",
            )
        })?;
    let client = storage::get_oauth_client(client_id).ok_or_else(|| {
        oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_client",
            "Unknown client_id",
        )
    })?;
    let redirect_uri = params
        .redirect_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "Missing redirect_uri",
            )
        })?;
    if !client.redirect_uris.iter().any(|u| u == redirect_uri) {
        return Err(oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "redirect_uri does not match registered URIs",
        ));
    }
    if params.response_type.as_deref() != Some("code") {
        let state = params.state.as_deref().unwrap_or("");
        return Err(redirect_with_params(
            redirect_uri,
            &[("error", "unsupported_response_type"), ("state", state)],
        ));
    }
    let challenge = params
        .code_challenge
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "PKCE code_challenge is required",
            )
        })?;
    if params.code_challenge_method.as_deref() != Some("S256") {
        return Err(oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "code_challenge_method must be S256",
        ));
    }
    let scope = params
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("mcp")
        .to_string();
    Ok((
        client,
        redirect_uri.to_string(),
        challenge.to_string(),
        scope,
    ))
}

#[allow(clippy::too_many_arguments)]
fn consent_html(
    action_url: &str,
    client: &storage::OAuthClient,
    user_email: &str,
    redirect_uri: &str,
    code_challenge: &str,
    scope: &str,
    state: &str,
    csrf_token: &str,
) -> String {
    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize {client_name} - Recipe Manager</title>
<style>
  body {{ margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#0f172a; color:#f1f5f9; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:1rem; }}
  .card {{ background:#1e293b; border:1px solid #334155; border-radius:16px; max-width:440px; width:100%; padding:2rem; box-shadow:0 20px 50px rgba(0,0,0,0.45); }}
  h1 {{ margin:0 0 0.5rem; font-size:1.35rem; }}
  p {{ color:#cbd5e1; line-height:1.5; font-size:0.95rem; margin:0.5rem 0 1.25rem; }}
  .meta {{ background:#0f172a; border:1px solid #334155; border-radius:10px; padding:0.9rem 1rem; margin-bottom:1.25rem; font-size:0.875rem; }}
  .meta div {{ margin:0.25rem 0; }}
  .label {{ color:#94a3b8; }}
  .actions {{ display:flex; gap:0.75rem; }}
  button {{ flex:1; padding:0.7rem 1rem; border-radius:10px; border:none; font-size:0.95rem; font-weight:600; cursor:pointer; }}
  .allow {{ background:#10b981; color:#052e16; }}
  .allow:hover {{ background:#34d399; }}
  .deny {{ background:#334155; color:#f1f5f9; }}
  .deny:hover {{ background:#475569; }}
</style>
</head>
<body>
  <div class="card">
    <h1>Authorize MCP Access</h1>
    <p><strong>{client_name}</strong> is requesting access to your Recipe Manager account via MCP.</p>
    <div class="meta">
      <div><span class="label">Account:</span> {user_email}</div>
      <div><span class="label">Scopes:</span> {scope}</div>
      <div><span class="label">Client ID:</span> {client_id}</div>
    </div>
    <form method="POST" action="{action_url}">
      <input type="hidden" name="csrf_token" value="{csrf_attr}">
      <input type="hidden" name="client_id" value="{client_id_attr}">
      <input type="hidden" name="redirect_uri" value="{redirect_uri_attr}">
      <input type="hidden" name="code_challenge" value="{challenge_attr}">
      <input type="hidden" name="code_challenge_method" value="S256">
      <input type="hidden" name="scope" value="{scope_attr}">
      <input type="hidden" name="state" value="{state_attr}">
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="deny">Deny</button>
        <button type="submit" name="decision" value="approve" class="allow">Allow</button>
      </div>
    </form>
  </div>
</body>
</html>"#,
        client_name = html_escape::encode_text(&client.client_name),
        user_email = html_escape::encode_text(user_email),
        scope = html_escape::encode_text(scope),
        client_id = html_escape::encode_text(&client.client_id),
        action_url = html_escape::encode_double_quoted_attribute(action_url),
        client_id_attr = html_escape::encode_double_quoted_attribute(&client.client_id),
        redirect_uri_attr = html_escape::encode_double_quoted_attribute(redirect_uri),
        challenge_attr = html_escape::encode_double_quoted_attribute(code_challenge),
        scope_attr = html_escape::encode_double_quoted_attribute(scope),
        state_attr = html_escape::encode_double_quoted_attribute(state),
        csrf_attr = html_escape::encode_double_quoted_attribute(csrf_token),
    )
}

/// `GET /oauth/authorize`
pub async fn authorize_get(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Query(params): Query<AuthorizeParams>,
    uri: axum::http::Uri,
) -> Response {
    let (client, redirect_uri, challenge, scope) = match validate_authorize_params(&params) {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    let Some(user_id) = crate::get_session_user_id(&jar).await else {
        let base = state.app_base.trim_end_matches('/');
        let query = uri.query().unwrap_or("");
        let next_path = format!("{base}/oauth/authorize?{query}");
        let cookie_path = if base.is_empty() { "/" } else { base };
        let next_cookie = Cookie::build((OAUTH_NEXT_COOKIE, next_path))
            .path(cookie_path)
            .http_only(true)
            .secure(crate::is_cookie_secure())
            .same_site(SameSite::Lax)
            .max_age(time::Duration::minutes(10))
            .build();
        let login_url = format!("{base}/login");
        return (jar.add(next_cookie), Redirect::to(&login_url)).into_response();
    };

    let user_email = storage::find_user_by_id(&user_id)
        .map(|u| u.email)
        .unwrap_or(user_id);
    let base = state.app_base.trim_end_matches('/');
    let cookie_path = if base.is_empty() { "/" } else { base };
    let csrf_token = uuid::Uuid::new_v4().to_string();
    let csrf_cookie = Cookie::build((OAUTH_CSRF_COOKIE, csrf_token.clone()))
        .path(cookie_path)
        .http_only(true)
        .secure(crate::is_cookie_secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::minutes(10))
        .build();
    let action_url = format!("{base}/oauth/authorize");
    let html = consent_html(
        &action_url,
        &client,
        &user_email,
        &redirect_uri,
        &challenge,
        &scope,
        params.state.as_deref().unwrap_or(""),
        &csrf_token,
    );
    (jar.add(csrf_cookie), Html(html)).into_response()
}

#[derive(Deserialize)]
pub struct AuthorizeDecisionForm {
    csrf_token: Option<String>,
    client_id: Option<String>,
    redirect_uri: Option<String>,
    code_challenge: Option<String>,
    code_challenge_method: Option<String>,
    scope: Option<String>,
    state: Option<String>,
    decision: Option<String>,
}

/// `POST /oauth/authorize`
pub async fn authorize_post(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Form(form): Form<AuthorizeDecisionForm>,
) -> Response {
    let Some(user_id) = crate::get_session_user_id(&jar).await else {
        let login_url = format!("{}/login", state.app_base.trim_end_matches('/'));
        return Redirect::to(&login_url).into_response();
    };

    let base = state.app_base.trim_end_matches('/');
    let cookie_path = if base.is_empty() { "/" } else { base };
    let stored_csrf = jar.get(OAUTH_CSRF_COOKIE).map(|c| c.value().to_string());
    let jar = jar.remove(
        Cookie::build((OAUTH_CSRF_COOKIE, ""))
            .path(cookie_path)
            .max_age(time::Duration::seconds(0))
            .build(),
    );
    let provided_csrf = form.csrf_token.as_deref().unwrap_or("");
    if stored_csrf.as_deref().is_none_or(|expected| {
        expected.is_empty() || !storage::ct_eq(expected.as_bytes(), provided_csrf.as_bytes())
    }) {
        return (
            jar,
            oauth_error(
                StatusCode::FORBIDDEN,
                "invalid_request",
                "Invalid or missing CSRF token",
            ),
        )
            .into_response();
    }

    let params = AuthorizeParams {
        response_type: Some("code".to_string()),
        client_id: form.client_id,
        redirect_uri: form.redirect_uri,
        code_challenge: form.code_challenge,
        code_challenge_method: form.code_challenge_method,
        state: form.state.clone(),
        scope: form.scope,
    };
    let (client, redirect_uri, challenge, scope) = match validate_authorize_params(&params) {
        Ok(v) => v,
        Err(resp) => return (jar, resp).into_response(),
    };

    let oauth_state = form.state.unwrap_or_default();
    if form.decision.as_deref() != Some("approve") {
        let mut pairs = vec![("error", "access_denied")];
        if !oauth_state.is_empty() {
            pairs.push(("state", &oauth_state));
        }
        return (jar, redirect_with_params(&redirect_uri, &pairs)).into_response();
    }

    match storage::create_oauth_auth_code(
        &client.client_id,
        &user_id,
        &redirect_uri,
        &challenge,
        &scope,
        OAUTH_CODE_TTL_SECS,
    ) {
        Ok(code) => {
            tracing::info!(
                client_id = %client.client_id,
                user_id = %user_id,
                "Issued OAuth authorization code"
            );
            let mut pairs = vec![("code", code.as_str())];
            if !oauth_state.is_empty() {
                pairs.push(("state", &oauth_state));
            }
            (jar, redirect_with_params(&redirect_uri, &pairs)).into_response()
        }
        Err(e) => {
            tracing::error!("Failed to create OAuth auth code: {e}");
            (
                jar,
                redirect_with_params(
                    &redirect_uri,
                    &[("error", "server_error"), ("state", &oauth_state)],
                ),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize, Default)]
pub struct TokenRequest {
    grant_type: Option<String>,
    code: Option<String>,
    redirect_uri: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
}

fn parse_basic_auth(headers: &HeaderMap) -> Option<(String, String)> {
    let auth = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let encoded = auth.strip_prefix("Basic ")?.trim();
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let s = String::from_utf8(decoded).ok()?;
    let (id, secret) = s.split_once(':')?;
    Some((id.to_string(), secret.to_string()))
}

fn parse_token_request(headers: &HeaderMap, body: &Bytes) -> Result<TokenRequest, String> {
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if ct.contains("application/json") {
        serde_json::from_slice(body).map_err(|e| format!("Invalid JSON: {e}"))
    } else {
        let parsed: std::collections::HashMap<String, String> =
            url::form_urlencoded::parse(body).into_owned().collect();
        Ok(TokenRequest {
            grant_type: parsed.get("grant_type").cloned(),
            code: parsed.get("code").cloned(),
            redirect_uri: parsed.get("redirect_uri").cloned(),
            client_id: parsed.get("client_id").cloned(),
            client_secret: parsed.get("client_secret").cloned(),
            code_verifier: parsed.get("code_verifier").cloned(),
            refresh_token: parsed.get("refresh_token").cloned(),
        })
    }
}

fn verify_pkce_s256(verifier: &str, expected_challenge: &str) -> bool {
    if verifier.len() < 43 || verifier.len() > 128 {
        return false;
    }
    let digest = Sha256::digest(verifier.as_bytes());
    let computed = URL_SAFE_NO_PAD.encode(digest);
    computed == expected_challenge
}

/// `POST /oauth/token`
pub async fn token(headers: HeaderMap, body: Bytes) -> Response {
    let req = match parse_token_request(&headers, &body) {
        Ok(r) => r,
        Err(e) => return oauth_error(StatusCode::BAD_REQUEST, "invalid_request", &e),
    };

    let basic = parse_basic_auth(&headers);
    let client_id = req
        .client_id
        .as_deref()
        .or_else(|| basic.as_ref().map(|(id, _)| id.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let client_secret = req
        .client_secret
        .as_deref()
        .or_else(|| basic.as_ref().map(|(_, s)| s.as_str()));

    let Some(client_id) = client_id else {
        return oauth_error(
            StatusCode::UNAUTHORIZED,
            "invalid_client",
            "Missing client_id",
        );
    };
    let Some(client) = storage::get_oauth_client(client_id) else {
        return oauth_error(
            StatusCode::UNAUTHORIZED,
            "invalid_client",
            "Unknown client_id",
        );
    };
    if !storage::verify_oauth_client_secret(&client, client_secret) {
        return oauth_error(
            StatusCode::UNAUTHORIZED,
            "invalid_client",
            "Invalid client credentials",
        );
    }

    match req.grant_type.as_deref() {
        Some("authorization_code") => {
            let Some(raw_code) = req.code.as_deref().filter(|s| !s.trim().is_empty()) else {
                return oauth_error(StatusCode::BAD_REQUEST, "invalid_request", "Missing code");
            };
            let Some(code_rec) = storage::consume_oauth_auth_code(raw_code) else {
                return oauth_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_grant",
                    "Invalid or expired authorization code",
                );
            };
            if code_rec.client_id != client.client_id {
                return oauth_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_grant",
                    "Authorization code was not issued to this client",
                );
            }
            let Some(ru) = req
                .redirect_uri
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return oauth_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_request",
                    "Missing redirect_uri",
                );
            };
            if ru != code_rec.redirect_uri {
                return oauth_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_grant",
                    "redirect_uri mismatch",
                );
            }
            let Some(verifier) = req.code_verifier.as_deref() else {
                return oauth_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_grant",
                    "Missing PKCE code_verifier",
                );
            };
            if !verify_pkce_s256(verifier, &code_rec.code_challenge) {
                return oauth_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_grant",
                    "PKCE code_verifier verification failed",
                );
            }
            match storage::issue_oauth_token_pair(
                &client.client_id,
                &code_rec.user_id,
                &code_rec.scope,
                OAUTH_ACCESS_TTL_SECS,
                OAUTH_REFRESH_TTL_SECS,
            ) {
                Ok(pair) => {
                    tracing::info!(
                        client_id = %client.client_id,
                        user_id = %code_rec.user_id,
                        "Issued OAuth access/refresh token pair"
                    );
                    json_no_store(
                        StatusCode::OK,
                        json!({
                            "access_token": pair.access_token,
                            "token_type": "Bearer",
                            "expires_in": pair.expires_in,
                            "refresh_token": pair.refresh_token,
                            "scope": pair.scope
                        }),
                    )
                }
                Err(e) => {
                    tracing::error!("Failed to issue OAuth token pair: {e}");
                    oauth_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "server_error",
                        "Failed to issue token",
                    )
                }
            }
        }
        Some("refresh_token") => {
            let Some(rt) = req
                .refresh_token
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            else {
                return oauth_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_request",
                    "Missing refresh_token",
                );
            };
            match storage::rotate_oauth_refresh_token(
                rt,
                &client.client_id,
                OAUTH_ACCESS_TTL_SECS,
                OAUTH_REFRESH_TTL_SECS,
            ) {
                Some(pair) => {
                    tracing::info!(
                        client_id = %client.client_id,
                        "Rotated OAuth refresh token"
                    );
                    json_no_store(
                        StatusCode::OK,
                        json!({
                            "access_token": pair.access_token,
                            "token_type": "Bearer",
                            "expires_in": pair.expires_in,
                            "refresh_token": pair.refresh_token,
                            "scope": pair.scope
                        }),
                    )
                }
                None => {
                    tracing::warn!(
                        client_id = %client.client_id,
                        "OAuth refresh token rejected (invalid or expired)"
                    );
                    oauth_error(
                        StatusCode::BAD_REQUEST,
                        "invalid_grant",
                        "Invalid or expired refresh_token",
                    )
                }
            }
        }
        _ => oauth_error(
            StatusCode::BAD_REQUEST,
            "unsupported_grant_type",
            "Supported grant types: authorization_code, refresh_token",
        ),
    }
}

/// `POST /oauth/revoke` (RFC 7009)
pub async fn revoke(body: Bytes) -> Response {
    let parsed: std::collections::HashMap<String, String> =
        url::form_urlencoded::parse(&body).into_owned().collect();
    if let Some(tok) = parsed.get("token") {
        storage::revoke_oauth_token(tok);
        tracing::info!("Revoked OAuth MCP token");
    }
    StatusCode::OK.into_response()
}

/// Consume the `oauth_next` cookie if present and safe (same-origin relative path).
pub fn take_oauth_next(
    jar: PrivateCookieJar,
    app_base: &str,
) -> (PrivateCookieJar, Option<String>) {
    let Some(c) = jar.get(OAUTH_NEXT_COOKIE) else {
        return (jar, None);
    };
    let val = c.value().to_string();
    let cookie_path = if app_base.trim_end_matches('/').is_empty() {
        "/".to_string()
    } else {
        app_base.trim_end_matches('/').to_string()
    };
    let removal = Cookie::build((OAUTH_NEXT_COOKIE, ""))
        .path(cookie_path)
        .max_age(time::Duration::seconds(0))
        .build();
    let jar = jar.remove(removal);
    let safe = if val.starts_with('/') && !val.starts_with("//") {
        Some(val)
    } else {
        None
    };
    (jar, safe)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        body::Body,
        http::Request,
        routing::{get, post},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_state() -> AppState {
        let dir = std::env::temp_dir().join(format!("rm-oauth-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("recipes.db");
        unsafe {
            std::env::set_var("DB_PATH", &db);
        }
        storage::db_init("hash", "oauth@example.com").unwrap();
        let rp_id = "localhost".to_string();
        let rp_origin = url::Url::parse("http://localhost:3000").unwrap();
        let webauthn = std::sync::Arc::new(
            webauthn_rs::WebauthnBuilder::new(&rp_id, &rp_origin)
                .unwrap()
                .build()
                .unwrap(),
        );
        AppState {
            key: axum_extra::extract::cookie::Key::generate(),
            password_hash: String::new(),
            app_base: "/recipes",
            google_oauth: None,
            oidc: None,
            webauthn,
            reg_states: std::sync::Arc::new(std::sync::Mutex::new(Default::default())),
            auth_states: std::sync::Arc::new(std::sync::Mutex::new(Default::default())),
            api_token: Some("env-tok".to_string()),
            log_buffer: crate::logs::LogBuffer::new(32),
        }
    }

    fn test_router(state: AppState) -> Router {
        Router::new()
            .route(
                "/.well-known/oauth-protected-resource",
                get(protected_resource_metadata),
            )
            .route(
                "/.well-known/oauth-authorization-server",
                get(authorization_server_metadata),
            )
            .route("/oauth/register", post(register_client))
            .route("/oauth/authorize", get(authorize_get).post(authorize_post))
            .route("/oauth/token", post(token))
            .route("/oauth/revoke", post(revoke))
            .route("/mcp", post(crate::mcp::handle_mcp))
            .with_state(state)
    }

    async fn json_body(res: Response) -> Value {
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn test_oauth_discovery_dcr_pkce_refresh_revoke_and_mcp() {
        let state = test_state();
        let user = storage::find_user_by_email("oauth@example.com").unwrap();
        let sess_tok = format!("sess_{}", uuid::Uuid::new_v4());
        storage::create_user_session(&sess_tok, &user.id, "local", "", "");
        let cookie_jar =
            PrivateCookieJar::new(state.key.clone()).add(Cookie::new("admin_session", sess_tok));
        let cookie_header = cookie_jar
            .into_response()
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();
        let app = test_router(state);

        // 1. Discovery metadata
        let prm = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/.well-known/oauth-protected-resource")
                    .header("x-forwarded-host", "example.com")
                    .header("x-forwarded-proto", "https")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(prm.status(), StatusCode::OK);
        let prm_json = json_body(prm).await;
        assert_eq!(prm_json["resource"], "https://example.com/recipes/mcp");
        assert_eq!(
            prm_json["authorization_servers"][0],
            "https://example.com/recipes"
        );

        let asm = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/.well-known/oauth-authorization-server")
                    .header("x-forwarded-host", "example.com")
                    .header("x-forwarded-proto", "https")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(asm.status(), StatusCode::OK);
        let asm_json = json_body(asm).await;
        assert_eq!(
            asm_json["token_endpoint"],
            "https://example.com/recipes/oauth/token"
        );
        assert_eq!(asm_json["code_challenge_methods_supported"][0], "S256");

        // 2. Reject insecure redirect_uri
        let bad_reg = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/register")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "client_name": "Bad",
                            "redirect_uris": ["http://evil.example/cb"]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_reg.status(), StatusCode::BAD_REQUEST);

        // 3. Register valid public PKCE client
        let reg = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/register")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "client_name": "Gemini",
                            "redirect_uris": ["https://oauth.example.com/callback"],
                            "token_endpoint_auth_method": "none"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(reg.status(), StatusCode::CREATED);
        let reg_json = json_body(reg).await;
        let client_id = reg_json["client_id"].as_str().unwrap().to_string();

        // PKCE S256 pair
        let verifier = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH";
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

        // 4. Unauthenticated GET /oauth/authorize redirects to /recipes/login
        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/oauth/authorize?response_type=code&client_id={client_id}&redirect_uri=https%3A%2F%2Foauth.example.com%2Fcallback&code_challenge={challenge}&code_challenge_method=S256&state=xyz"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            unauth.headers().get(header::LOCATION).unwrap(),
            "/recipes/login"
        );
        assert!(unauth.headers().get(header::SET_COOKIE).is_some());

        // 5. Authenticated GET /oauth/authorize shows consent HTML (no inline <script>)
        let consent = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/oauth/authorize?response_type=code&client_id={client_id}&redirect_uri=https%3A%2F%2Foauth.example.com%2Fcallback&code_challenge={challenge}&code_challenge_method=S256&state=xyz"
                    ))
                    .header(header::COOKIE, &cookie_header)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(consent.status(), StatusCode::OK);
        let csrf_cookie = consent
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| s.starts_with("oauth_csrf="))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();
        let html_bytes = consent.into_body().collect().await.unwrap().to_bytes();
        let html = String::from_utf8(html_bytes.to_vec()).unwrap();
        assert!(html.contains("Gemini"));
        assert!(!html.contains("<script"));
        let csrf_token = html
            .split(r#"name="csrf_token" value=""#)
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .to_string();

        // 6. POST /oauth/authorize approve issues code (requires matching CSRF token)
        let approve_body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("csrf_token", &csrf_token)
            .append_pair("client_id", &client_id)
            .append_pair("redirect_uri", "https://oauth.example.com/callback")
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("scope", "mcp")
            .append_pair("state", "xyz")
            .append_pair("decision", "approve")
            .finish();
        let approved = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/authorize")
                    .header(header::COOKIE, format!("{cookie_header}; {csrf_cookie}"))
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from(approve_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(approved.status(), StatusCode::SEE_OTHER);
        let loc = approved
            .headers()
            .get(header::LOCATION)
            .unwrap()
            .to_str()
            .unwrap();
        let loc_url = url::Url::parse(loc).unwrap();
        let code = loc_url
            .query_pairs()
            .find(|(k, _)| k == "code")
            .unwrap()
            .1
            .to_string();
        assert_eq!(
            loc_url.query_pairs().find(|(k, _)| k == "state").unwrap().1,
            "xyz"
        );

        // 7. Wrong verifier fails (and consumes code)
        let bad_tok_body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("grant_type", "authorization_code")
            .append_pair("code", &code)
            .append_pair("redirect_uri", "https://oauth.example.com/callback")
            .append_pair("client_id", &client_id)
            .append_pair(
                "code_verifier",
                "wrong-verifier-0123456789012345678901234567890",
            )
            .finish();
        let bad_tok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/token")
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from(bad_tok_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_tok.status(), StatusCode::BAD_REQUEST);

        // Issue a fresh code and exchange with the valid verifier
        let code2 = storage::create_oauth_auth_code(
            &client_id,
            &user.id,
            "https://oauth.example.com/callback",
            &challenge,
            "mcp",
            300,
        )
        .unwrap();
        let tok_body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("grant_type", "authorization_code")
            .append_pair("code", &code2)
            .append_pair("redirect_uri", "https://oauth.example.com/callback")
            .append_pair("client_id", &client_id)
            .append_pair("code_verifier", verifier)
            .finish();
        let tok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/token")
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from(tok_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(tok.status(), StatusCode::OK);
        let tok_json = json_body(tok).await;
        let access_token = tok_json["access_token"].as_str().unwrap().to_string();
        let refresh_token = tok_json["refresh_token"].as_str().unwrap().to_string();

        // 8. Access token authenticates POST /mcp
        let mcp_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {access_token}"))
                    .body(Body::from(
                        json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mcp_res.status(), StatusCode::OK);

        // 9. Refresh token rotation
        let ref_body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("grant_type", "refresh_token")
            .append_pair("refresh_token", &refresh_token)
            .append_pair("client_id", &client_id)
            .finish();
        let ref_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/token")
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from(ref_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ref_res.status(), StatusCode::OK);
        let ref_json = json_body(ref_res).await;
        let new_access = ref_json["access_token"].as_str().unwrap().to_string();

        // 10. Revoke new access token -> subsequent /mcp returns 401
        let rev_body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("token", &new_access)
            .finish();
        let rev_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/revoke")
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from(rev_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rev_res.status(), StatusCode::OK);

        let after_rev = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, format!("Bearer {new_access}"))
                    .body(Body::from(
                        json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(after_rev.status(), StatusCode::UNAUTHORIZED);
    }
}
