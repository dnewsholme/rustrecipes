use crate::{AppState, models::UserPasskey, storage};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
};
use axum_extra::extract::cookie::{Cookie, PrivateCookieJar, SameSite};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use uuid::Uuid;
use webauthn_rs::prelude::*;

pub(crate) const PASSKEY_STATE_TTL: Duration = Duration::from_secs(300); // 5 minutes
pub(crate) const PASSKEY_STATE_MAX_ENTRIES: usize = 1000;

fn prune_and_cap<T>(map: &mut std::collections::HashMap<String, (String, T, Instant)>) {
    let now = Instant::now();
    map.retain(|_, (_, _, created)| now.duration_since(*created) < PASSKEY_STATE_TTL);
    while map.len() >= PASSKEY_STATE_MAX_ENTRIES {
        if let Some(oldest_key) = map
            .iter()
            .min_by_key(|(_, (_, _, created))| *created)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest_key);
        } else {
            break;
        }
    }
}

#[derive(Deserialize)]
pub struct RegisterStartRequest {
    #[allow(dead_code)]
    #[serde(alias = "name")]
    pub key_name: Option<String>,
}

pub async fn passkeys_register_start(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Json(_req): Json<RegisterStartRequest>,
) -> impl IntoResponse {
    let user_id = match crate::get_session_user_id(&jar).await {
        Some(id) => id,
        None => return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response(),
    };

    let user = match storage::find_user_by_id(&user_id) {
        Some(u) => u,
        None => return (StatusCode::UNAUTHORIZED, "User not found").into_response(),
    };

    let user_uuid = match Uuid::parse_str(&user.id) {
        Ok(u) => u,
        Err(_) => Uuid::new_v5(&Uuid::NAMESPACE_DNS, user.id.as_bytes()),
    };

    let existing_passkeys = storage::find_passkeys_by_user_id(&user_id);
    let exclude_credentials = if existing_passkeys.is_empty() {
        None
    } else {
        let creds = existing_passkeys
            .iter()
            .filter_map(|pk| {
                let p: Passkey = serde_json::from_str(&pk.passkey_json).ok()?;
                Some(p.cred_id().clone())
            })
            .collect::<Vec<_>>();
        Some(creds)
    };

    match state.webauthn.start_passkey_registration(
        user_uuid,
        &user.email,
        &user.email,
        exclude_credentials,
    ) {
        Ok((challenge, registration)) => {
            let reg_id = Uuid::new_v4().to_string();
            {
                let mut map = state.reg_states.lock().unwrap();
                prune_and_cap(&mut map);
                map.insert(
                    reg_id.clone(),
                    (user_id.clone(), registration, Instant::now()),
                );
            }

            #[derive(Serialize)]
            struct RegisterStartResponse {
                reg_id: String,
                challenge: CreationChallengeResponse,
                #[serde(rename = "publicKey")]
                public_key: serde_json::Value,
            }
            let public_key =
                serde_json::to_value(&challenge.public_key).unwrap_or(serde_json::Value::Null);
            tracing::info!("Passkey registration started for user_id='{}'", user_id);
            (
                StatusCode::OK,
                Json(RegisterStartResponse {
                    reg_id,
                    challenge,
                    public_key,
                }),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!("Failed to start passkey registration: {:?}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to start registration",
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
pub struct RegisterFinishRequest {
    pub reg_id: String,
    #[serde(alias = "name")]
    pub key_name: Option<String>,
    #[serde(alias = "response")]
    pub credential: RegisterPublicKeyCredential,
}

pub async fn passkeys_register_finish(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Json(req): Json<RegisterFinishRequest>,
) -> impl IntoResponse {
    let user_id = match crate::get_session_user_id(&jar).await {
        Some(id) => id,
        None => return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response(),
    };

    let (reg_user_id, registration, created_at) = {
        let mut map = state.reg_states.lock().unwrap();
        match map.remove(&req.reg_id) {
            Some(entry) => entry,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    "Registration session expired or invalid",
                )
                    .into_response();
            }
        }
    };

    if Instant::now().duration_since(created_at) >= PASSKEY_STATE_TTL || reg_user_id != user_id {
        return (
            StatusCode::BAD_REQUEST,
            "Registration session expired or invalid",
        )
            .into_response();
    }

    match state
        .webauthn
        .finish_passkey_registration(&req.credential, &registration)
    {
        Ok(passkey) => {
            let passkey_json = serde_json::to_string(&passkey).unwrap();
            let cred_id_str =
                base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(passkey.cred_id());

            let key_name_final = req
                .key_name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Passkey".to_string());

            let user_passkey = UserPasskey {
                id: cred_id_str,
                user_id: user_id.clone(),
                name: key_name_final,
                passkey_json,
                created_at: "".to_string(),
            };

            if let Err(e) = storage::save_passkey(&user_passkey) {
                tracing::error!("Failed to save passkey: {:?}", e);
                return (StatusCode::INTERNAL_SERVER_ERROR, "Failed to save passkey")
                    .into_response();
            }

            tracing::info!("Passkey registered successfully for user_id='{}'", user_id);
            crate::email::send_security_alert_to_user_bg(
                &user_id,
                "Passkey added",
                &format!("A new passkey (\"{}\") was registered.", user_passkey.name),
            );
            (StatusCode::OK, "Passkey registered successfully").into_response()
        }
        Err(e) => {
            tracing::error!("Failed to finish passkey registration: {:?}", e);
            (
                StatusCode::BAD_REQUEST,
                "Failed to verify passkey credential",
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
pub struct LoginStartRequest {
    pub email: String,
}

pub async fn passkeys_login_start(
    State(state): State<AppState>,
    Json(req): Json<LoginStartRequest>,
) -> impl IntoResponse {
    let admin_email = std::env::var("ADMIN_EMAIL").unwrap_or_default();
    let email_lookup = if req.email.trim().to_lowercase() == "admin" && !admin_email.is_empty() {
        admin_email
    } else {
        req.email.trim().to_string()
    };

    let user = match storage::find_user_by_email(&email_lookup) {
        Some(u) => u,
        None => return (StatusCode::NOT_FOUND, "User not found").into_response(),
    };

    let existing_passkeys = storage::find_passkeys_by_user_id(&user.id);
    if existing_passkeys.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            "No passkeys registered for this user",
        )
            .into_response();
    }

    let credentials = existing_passkeys
        .iter()
        .filter_map(|pk| {
            let p: Passkey = serde_json::from_str(&pk.passkey_json).ok()?;
            Some(p)
        })
        .collect::<Vec<_>>();

    match state.webauthn.start_passkey_authentication(&credentials) {
        Ok((challenge, authentication)) => {
            let auth_id = Uuid::new_v4().to_string();
            {
                let mut map = state.auth_states.lock().unwrap();
                prune_and_cap(&mut map);
                map.insert(
                    auth_id.clone(),
                    (user.id.clone(), authentication, Instant::now()),
                );
            }

            #[derive(Serialize)]
            struct LoginStartResponse {
                auth_id: String,
                challenge: RequestChallengeResponse,
                #[serde(rename = "publicKey")]
                public_key: serde_json::Value,
            }
            let public_key =
                serde_json::to_value(&challenge.public_key).unwrap_or(serde_json::Value::Null);
            tracing::info!("Passkey login started for email='{}'", email_lookup);
            (
                StatusCode::OK,
                Json(LoginStartResponse {
                    auth_id,
                    challenge,
                    public_key,
                }),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!("Failed to start passkey authentication: {:?}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to start authentication",
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
pub struct LoginFinishRequest {
    pub auth_id: String,
    /// Ignored on the server; user identity is bound strictly to `auth_id`.
    #[allow(dead_code)]
    #[serde(default)]
    pub email: Option<String>,
    #[serde(alias = "response")]
    pub credential: PublicKeyCredential,
}

pub async fn passkeys_login_finish(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Json(req): Json<LoginFinishRequest>,
) -> impl IntoResponse {
    // Always resolve user identity strictly from the server-side auth challenge state.
    let (auth_user_id, authentication, created_at) = {
        let mut map = state.auth_states.lock().unwrap();
        match map.remove(&req.auth_id) {
            Some(entry) => entry,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    "Authentication session expired or invalid",
                )
                    .into_response();
            }
        }
    };

    if Instant::now().duration_since(created_at) >= PASSKEY_STATE_TTL {
        return (
            StatusCode::BAD_REQUEST,
            "Authentication session expired or invalid",
        )
            .into_response();
    }

    let user = match storage::find_user_by_id(&auth_user_id) {
        Some(u) => u,
        None => {
            return (
                StatusCode::UNAUTHORIZED,
                "Authentication session expired or invalid",
            )
                .into_response();
        }
    };

    // Verify that the presented credential actually belongs to the challenged user.
    let cred_id_b64 =
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(req.credential.raw_id.as_ref());
    let user_passkeys = storage::find_passkeys_by_user_id(&user.id);
    let Some(mut matched_pk) = user_passkeys.into_iter().find(|pk| pk.id == cred_id_b64) else {
        tracing::warn!(
            user_id = %user.id,
            "Passkey login rejected: credential does not belong to challenged user"
        );
        return (
            StatusCode::BAD_REQUEST,
            "Failed to verify passkey signature",
        )
            .into_response();
    };

    match state
        .webauthn
        .finish_passkey_authentication(&req.credential, &authentication)
    {
        Ok(auth_result) => {
            // Persist updated signature counter / backup flags to defend against cloned authenticators.
            if let Ok(mut passkey) = serde_json::from_str::<Passkey>(&matched_pk.passkey_json) {
                passkey.update_credential(&auth_result);
                if let Ok(updated_json) = serde_json::to_string(&passkey) {
                    matched_pk.passkey_json = updated_json;
                    if let Err(e) = storage::save_passkey(&matched_pk) {
                        tracing::warn!("Failed to persist updated passkey counter: {:?}", e);
                    }
                }
            }

            let cookie_path = if state.app_base.is_empty() {
                "/"
            } else {
                state.app_base
            };
            let session_token = format!("sess_{}", uuid::Uuid::new_v4());
            storage::create_user_session(&session_token, &user.id, "passkey", "", "");
            let cookie = Cookie::build(("admin_session", session_token))
                .path(cookie_path)
                .http_only(true)
                .secure(crate::is_cookie_secure())
                .same_site(SameSite::Lax)
                .max_age(time::Duration::days(30))
                .build();
            let jar = jar.add(cookie);

            tracing::info!("Passkey login successful for user: {}", user.email);

            #[derive(Serialize)]
            struct LoginFinishResponse {
                status: String,
            }
            (
                StatusCode::OK,
                jar,
                Json(LoginFinishResponse {
                    status: "success".to_string(),
                }),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!("Failed to finish passkey authentication: {:?}", e);
            (
                StatusCode::BAD_REQUEST,
                "Failed to verify passkey signature",
            )
                .into_response()
        }
    }
}

pub async fn passkeys_list(jar: PrivateCookieJar) -> impl IntoResponse {
    let user_id = match crate::get_session_user_id(&jar).await {
        Some(id) => id,
        None => return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response(),
    };

    let passkeys = storage::find_passkeys_by_user_id(&user_id);

    #[derive(Serialize)]
    pub struct PasskeyResponse {
        pub id: String,
        pub name: String,
        pub created_at: String,
    }

    let resp = passkeys
        .into_iter()
        .map(|pk| PasskeyResponse {
            id: pk.id,
            name: pk.name,
            created_at: pk.created_at,
        })
        .collect::<Vec<_>>();

    tracing::info!(
        "Listing passkeys for user_id='{}', found={}",
        user_id,
        resp.len()
    );
    (StatusCode::OK, Json(resp)).into_response()
}

pub async fn passkeys_delete(jar: PrivateCookieJar, Path(id): Path<String>) -> impl IntoResponse {
    let user_id = match crate::get_session_user_id(&jar).await {
        Some(id) => id,
        None => return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response(),
    };

    match storage::delete_passkey_by_id(&id, &user_id) {
        Ok(_) => {
            tracing::info!("Passkey deleted: id='{}' for user_id='{}'", id, user_id);
            crate::email::send_security_alert_to_user_bg(
                &user_id,
                "Passkey removed",
                "A passkey was deleted from your account.",
            );
            (StatusCode::OK, "Passkey deleted").into_response()
        }
        Err(e) => {
            tracing::error!("Failed to delete passkey: {:?}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to delete passkey",
            )
                .into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        body::Body,
        http::Request,
        routing::{delete, get, post},
    };
    use axum_extra::extract::cookie::{Cookie, Key, PrivateCookieJar};
    use tower::ServiceExt;

    fn test_state() -> AppState {
        let _ = storage::db_init("", "admin@example.com");
        let rp_origin = url::Url::parse("http://localhost:3000").unwrap();
        let webauthn = std::sync::Arc::new(
            webauthn_rs::WebauthnBuilder::new("localhost", &rp_origin)
                .unwrap()
                .build()
                .unwrap(),
        );
        AppState {
            key: Key::generate(),
            password_hash: String::new(),
            app_base: "",
            google_oauth: None,
            oidc: None,
            webauthn,
            reg_states: std::sync::Arc::new(std::sync::Mutex::new(Default::default())),
            auth_states: std::sync::Arc::new(std::sync::Mutex::new(Default::default())),
            api_token: None,
            log_buffer: crate::logs::LogBuffer::new(50),
        }
    }

    fn signed_session_cookie(key: &Key, user_id: &str) -> String {
        let token = storage::create_oidc_session(user_id, None, None);
        let jar = PrivateCookieJar::new(key.clone()).add(Cookie::new("admin_session", token));
        jar.into_response()
            .headers()
            .get(axum::http::header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string()
    }

    #[tokio::test]
    async fn test_passkeys_auth_guards_and_flows() {
        let state = test_state();
        let cookie = {
            let uid = storage::list_users().into_iter().next().unwrap().id;
            signed_session_cookie(&state.key, &uid)
        };
        let app = Router::new()
            .route("/passkeys", get(passkeys_list))
            .route("/passkeys/{id}", delete(passkeys_delete))
            .route("/passkeys/reg/start", post(passkeys_register_start))
            .route("/passkeys/reg/finish", post(passkeys_register_finish))
            .route("/passkeys/login/start", post(passkeys_login_start))
            .route("/passkeys/login/finish", post(passkeys_login_finish))
            .with_state(state);

        for (method, uri, body) in [
            ("GET", "/passkeys", ""),
            ("DELETE", "/passkeys/nope", ""),
            ("POST", "/passkeys/reg/start", r#"{"key_name":"Test"}"#),
            (
                "POST",
                "/passkeys/reg/finish",
                r#"{"reg_id":"x","key_name":"Test","credential":{}}"#,
            ),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(uri)
                        .header("Content-Type", "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert!(
                res.status() == StatusCode::UNAUTHORIZED
                    || res.status() == StatusCode::UNPROCESSABLE_ENTITY,
                "{method} {uri} -> {}",
                res.status()
            );
        }

        let list_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/passkeys")
                    .header("Cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_res.status(), StatusCode::OK);

        let reg_start = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/passkeys/reg/start")
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"key_name":"Laptop"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(reg_start.status(), StatusCode::OK);

        let reg_fin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/passkeys/reg/finish")
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        r#"{"reg_id":"missing","key_name":"Laptop","credential":{}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            reg_fin.status() == StatusCode::BAD_REQUEST
                || reg_fin.status() == StatusCode::UNPROCESSABLE_ENTITY
        );

        let del_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/passkeys/nonexistent")
                    .header("Cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_res.status(), StatusCode::OK);

        let login_start = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/passkeys/login/start")
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"email":"nobody@example.com"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            login_start.status() == StatusCode::BAD_REQUEST
                || login_start.status() == StatusCode::NOT_FOUND
        );

        // Login finish without email field (server ignores email, binds strictly to auth_id)
        let login_fin = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/passkeys/login/finish")
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"auth_id":"missing","credential":{}}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            login_fin.status() == StatusCode::BAD_REQUEST
                || login_fin.status() == StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    #[test]
    fn test_prune_and_cap_evicts_expired_and_overflow() {
        let mut map = std::collections::HashMap::new();
        let now = std::time::Instant::now();
        let expired = now - (PASSKEY_STATE_TTL + std::time::Duration::from_secs(10));
        map.insert("expired".to_string(), ("u0".to_string(), 0u32, expired));
        for i in 0..(PASSKEY_STATE_MAX_ENTRIES + 10) {
            map.insert(
                format!("fresh-{i}"),
                (
                    format!("u-{i}"),
                    i as u32,
                    now + std::time::Duration::from_millis(i as u64),
                ),
            );
        }
        prune_and_cap(&mut map);
        assert!(!map.contains_key("expired"));
        assert!(map.len() < PASSKEY_STATE_MAX_ENTRIES);
    }
}
