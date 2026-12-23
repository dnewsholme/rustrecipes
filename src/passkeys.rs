use crate::{AppState, models::UserPasskey, storage};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
};
use axum_extra::extract::cookie::{Cookie, PrivateCookieJar, SameSite};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use webauthn_rs::prelude::*;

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
        Err(_) => {
            // Generate a namespace UUID if it's not a standard UUID (like fallback admin ID)
            Uuid::new_v5(&Uuid::NAMESPACE_DNS, user.id.as_bytes())
        }
    };

    // Exclude existing credentials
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
                map.insert(reg_id.clone(), registration);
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

    let registration = {
        let mut map = state.reg_states.lock().unwrap();
        match map.remove(&req.reg_id) {
            Some(r) => r,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    "Registration session expired or invalid",
                )
                    .into_response();
            }
        }
    };

    match state
        .webauthn
        .finish_passkey_registration(&req.credential, &registration)
    {
        Ok(passkey) => {
            let passkey_json = serde_json::to_string(&passkey).unwrap();
            use base64::Engine;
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
                map.insert(auth_id.clone(), authentication);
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
    pub email: String,
    #[serde(alias = "response")]
    pub credential: PublicKeyCredential,
}

pub async fn passkeys_login_finish(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
    Json(req): Json<LoginFinishRequest>,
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

    let authentication = {
        let mut map = state.auth_states.lock().unwrap();
        match map.remove(&req.auth_id) {
            Some(a) => a,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    "Authentication session expired or invalid",
                )
                    .into_response();
            }
        }
    };

    match state
        .webauthn
        .finish_passkey_authentication(&req.credential, &authentication)
    {
        Ok(_auth_result) => {
            let cookie_path = if state.app_base.is_empty() {
                "/"
            } else {
                state.app_base
            };
            let cookie = Cookie::build(("admin_session", user.id.clone()))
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

        // Unauthenticated requests return 401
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

        // Authenticated list -> 200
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

        // Authenticated register start -> 200 challenge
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

        // Authenticated register finish with unknown reg_id -> 400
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

        // Authenticated delete nonexistent -> 200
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

        // Login start with unknown user -> 400 or 404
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

        // Login finish with unknown auth_id -> 400
        let login_fin = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/passkeys/login/finish")
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        r#"{"auth_id":"missing","email":"admin@example.com","credential":{}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            login_fin.status() == StatusCode::BAD_REQUEST
                || login_fin.status() == StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}
