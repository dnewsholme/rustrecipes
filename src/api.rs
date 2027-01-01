use crate::{AppState, models::Recipe, storage};
use axum::{
    Router,
    extract::{FromRequestParts, Multipart, Path, Query, State},
    http::{StatusCode, header, request::Parts},
    response::{IntoResponse, Json, Response},
    routing::{delete, get, post},
};
use axum_extra::extract::cookie::{Cookie, PrivateCookieJar, SameSite};
use serde::{Deserialize, Serialize};
use tracing::{debug, error, info, warn};

// ---------------------------------------------------------------------------
// Limits used for request validation
// ---------------------------------------------------------------------------

const MAX_TITLE_LEN: usize = 200;
const MAX_SHORT_TEXT_LEN: usize = 2_000;
const MAX_MARKDOWN_LEN: usize = 200_000;
const MAX_CSV_LEN: usize = 10 * 1024 * 1024;
const MAX_TAGS: usize = 50;
const MAX_TAG_LEN: usize = 100;
const MAX_LIST_ITEMS: usize = 500;
const MAX_ITEM_LEN: usize = 1_000;
const MAX_SERVINGS: u32 = 1_000;
const MAX_NOTES_LEN: usize = 50_000;
const MAX_IDS_PER_REQUEST: usize = 100;
const MAX_ID_LEN: usize = 300;
const MAX_PORTIONS: u32 = 100;
const MAX_SCALE: f64 = 100.0;
const MAX_URL_LEN: usize = 2_048;
const MAX_PAGE_SIZE: usize = 200;

pub fn router(_state: AppState) -> Router<AppState> {
    // Authentication/authorisation is enforced per handler through the
    // `CurrentUser` (required) and `MaybeUser` (optional) extractors, rather
    // than by matching request paths in a middleware.
    Router::new()
        .route(
            "/recipes",
            get(list_recipes).post(create_recipe).put(create_recipe),
        )
        .route(
            "/recipes/",
            get(list_recipes).post(create_recipe).put(create_recipe),
        )
        .route(
            "/recipes/bulk-update",
            post(bulk_update_recipes)
                .put(bulk_update_recipes)
                .patch(bulk_update_recipes),
        )
        .route(
            "/recipes/{id}",
            get(get_recipe).put(update_recipe).delete(delete_recipe),
        )
        .route(
            "/recipes/{id}/notes",
            get(get_recipe_notes_api).post(save_recipe_notes_api),
        )
        .route("/recipes/{id}/favorite", post(toggle_recipe_favorite_api))
        .route("/ferment", get(calculate_fermentation))
        .route("/temps", get(get_cooking_temps))
        .route("/spices", get(get_spices))
        .route("/log7", get(calculate_log7))
        .route("/import", post(import_recipe))
        .route("/import/photo", post(crate::import_photo))
        .route("/import/paprika", post(crate::import_paprika))
        .route("/uploads/image", post(crate::upload_image))
        .route("/uploads/csv", post(crate::upload_csv))
        .route("/images/thumb/{filename}", get(get_image_thumbnail))
        .route(
            "/shopping-list",
            get(get_shopping_list)
                .post(generate_shopping_list)
                .put(update_shopping_list)
                .delete(clear_shopping_list),
        )
        .route(
            "/meal-plan",
            get(get_meal_plan)
                .post(add_to_meal_plan)
                .delete(clear_meal_plan),
        )
        .route("/meal-plan/{id}", delete(delete_meal_plan_item))
        .route("/meal-plan/toggle", post(toggle_meal_plan))
        .route(
            "/meal-plan/assign",
            post(assign_meal_plan_day).put(assign_meal_plan_day),
        )
        .route("/openapi.json", get(crate::openapi::openapi_json))
        .route("/auth/me", get(get_current_user_api))
        .route("/auth/login", post(api_login))
        .route("/auth/token-login", post(api_token_login))
        .route("/auth/mfa/verify", post(api_mfa_verify))
        .route("/auth/logout", post(api_logout))
        .route(
            "/auth/oidc/backchannel-logout",
            post(crate::logout_oidc_backchannel),
        )
        .route(
            "/auth/tokens",
            get(list_user_api_tokens).post(create_user_api_token),
        )
        .route("/auth/tokens/{id}", delete(delete_user_api_token))
        .route("/user/export", get(export_user_data_api))
        .route(
            "/admin/users",
            get(admin_list_users).post(admin_create_user),
        )
        .route("/admin/users/{id}", delete(admin_delete_user))
        .route(
            "/admin/users/{id}/role",
            post(admin_update_user_role).put(admin_update_user_role),
        )
        .route(
            "/admin/users/{id}/reset-password",
            post(admin_reset_password),
        )
        .route("/admin/logs", get(admin_get_logs).delete(admin_clear_logs))
        .route("/admin/audit-logs", get(admin_get_audit_logs))
        .route(
            "/admin/settings",
            get(admin_get_settings)
                .post(admin_update_settings)
                .put(admin_update_settings),
        )
        .route("/admin/settings/oidc/test", post(admin_test_oidc_discovery))
        .route("/admin/settings/smtp/test", post(admin_test_smtp))
        .route("/admin/settings/gemini/test", post(admin_test_gemini))
        .route(
            "/admin/settings/gemini/models",
            get(admin_list_gemini_models),
        )
        .route("/admin/system-info", get(admin_system_info))
        .route("/about", get(get_about_info))
        .route(
            "/admin/backups",
            get(admin_list_backups).post(admin_create_backup),
        )
        .route(
            "/admin/backups/{filename}",
            get(admin_download_backup).delete(admin_delete_backup),
        )
        .route(
            "/admin/backups/{filename}/restore",
            post(admin_restore_backup),
        )
        .route("/admin/export/recipes", get(admin_export_all_recipes))
        .route("/admin/import/recipes", post(admin_import_all_recipes))
        .route("/admin/jobs", get(admin_list_jobs))
        .route(
            "/admin/jobs/{id}",
            axum::routing::put(admin_update_job).post(admin_update_job),
        )
        .route("/admin/jobs/{id}/run", post(admin_run_job))
        .route(
            "/admin/jobs/{id}/logs",
            get(admin_get_job_logs).delete(admin_clear_job_logs),
        )
        .route("/admin/jobs/{id}/reset", post(admin_reset_job_processed))
        .route("/admin/oauth/clients", get(admin_list_oauth_clients))
        .route(
            "/admin/oauth/clients/{id}",
            delete(admin_revoke_oauth_client),
        )
        .route("/admin/mcp/activity", get(admin_get_mcp_activity))
        .route("/auth/oauth/grants", get(list_my_oauth_grants))
        .route("/auth/oauth/grants/{id}", delete(revoke_my_oauth_grant))
        .route(
            "/recipes/{id}/shares",
            get(list_recipe_shares_api).post(create_recipe_share_api),
        )
        .route(
            "/recipes/{id}/shares/{share_id}",
            delete(delete_recipe_share_api),
        )
        .route("/users/directory", get(list_user_directory_api))
        .route(
            "/recipes/{id}/user-shares",
            get(list_recipe_user_shares_api).post(create_recipe_user_share_api),
        )
        .route(
            "/recipes/{id}/user-shares/{user_id}",
            delete(delete_recipe_user_share_api),
        )
        .route("/share/{token}", get(get_shared_recipe_api))
        .route("/cook-log", get(list_recent_cook_logs_api))
        .route("/cook-log/stats", get(get_cook_stats_api))
        .route(
            "/combustion/live",
            get(get_combustion_live_api).post(ingest_combustion_live_api),
        )
        .route(
            "/recipes/{id}/cook-log",
            get(list_cook_log_api).post(add_cook_log_api),
        )
        .route(
            "/recipes/{id}/cook-log/{log_id}",
            axum::routing::put(update_cook_log_api)
                .patch(update_cook_log_api)
                .delete(delete_cook_log_api),
        )
        .route(
            "/household",
            get(get_household_api).post(create_household_api),
        )
        .route("/household/join", post(join_household_api))
        .route("/household/leave", post(leave_household_api))
        .route("/household/members", post(add_household_member_api))
        .route(
            "/household/members/{user_id}",
            delete(remove_household_member_api),
        )
        .route(
            "/household/invites/{id}/accept",
            post(accept_household_invite_api),
        )
        .route(
            "/household/invites/{id}/decline",
            post(decline_household_invite_api),
        )
        .route(
            "/user/preferences",
            get(get_user_preferences_api).put(save_user_preferences_api),
        )
        .route("/user/linked-accounts", get(list_linked_accounts_api))
        .route("/user/linked-accounts/{id}", delete(unlink_account_api))
        .route("/user/password", post(change_user_password_api))
        .route("/user/mfa/status", get(mfa_status_api))
        .route("/user/mfa/setup", post(mfa_setup_api))
        .route("/user/mfa/enable", post(mfa_enable_api))
        .route("/user/mfa/disable", post(mfa_disable_api))
        .route("/user/sessions", get(list_user_sessions_api))
        .route(
            "/user/sessions/revoke-others",
            post(revoke_other_sessions_api),
        )
        .route(
            "/user/sessions/{session_id}",
            delete(revoke_user_session_api),
        )
        .route("/recipes/estimate-nutrition", post(estimate_nutrition_api))
        .route("/recipes/{id}/versions", get(list_recipe_versions_api))
        .route(
            "/recipes/{id}/versions/{version_id}/restore",
            post(restore_recipe_version_api),
        )
        .route(
            "/collections",
            get(list_collections_api).post(create_collection_api),
        )
        .route("/collections/{id}", delete(delete_collection_api))
        .route(
            "/collections/{id}/recipes",
            post(add_recipe_to_collection_api),
        )
        .route(
            "/collections/{id}/recipes/{recipe_id}",
            delete(remove_recipe_from_collection_api),
        )
        .route(
            "/shopping-list/aisles",
            get(get_aisle_prefs_api).put(save_aisle_prefs_api),
        )
        .route("/tags", get(list_tags_api))
        .route("/tags/rename", post(rename_tag_api))
        .route("/tags/delete", post(delete_tag_api))
        .route(
            "/mcp",
            post(crate::mcp::handle_mcp).get(crate::mcp::mcp_get_not_allowed),
        )
        .layer(axum::middleware::from_fn(reject_oauth_on_sensitive_routes))
}

fn is_oauth_blocked_api_path(path: &str) -> bool {
    // Strip optional app_base prefix if nested, checking relative API segments.
    let rel = path.split_once("/api/v1").map(|(_, r)| r).unwrap_or(path);
    rel.starts_with("/admin/")
        || rel == "/admin"
        || rel.starts_with("/user/password")
        || rel.starts_with("/user/mfa/")
        || rel.starts_with("/auth/tokens")
        || rel.starts_with("/auth/sessions")
        || rel.starts_with("/user/sessions")
        || rel.starts_with("/household")
}

async fn reject_oauth_on_sensitive_routes(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if is_oauth_blocked_api_path(req.uri().path())
        && let Some(token) = req
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .map(str::trim)
            .filter(|s| !s.is_empty())
        && storage::find_user_by_oauth_access_token_with_scopes(token).is_some()
    {
        return ApiError::Forbidden.into_response();
    }
    next.run(req).await
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/// Unified API error. Always rendered as
/// `{"error": {"code": "...", "message": "..."}}` with a matching status code.
/// Internal details are logged server-side and never returned to clients.
#[derive(Debug)]
pub(crate) enum ApiError {
    Unauthorized,
    Forbidden,
    NotFound,
    BadRequest(String),
    Internal(String),
}

type ApiResult<T> = Result<T, ApiError>;

#[derive(Serialize)]
struct ErrorBody {
    error: ErrorDetail,
}

#[derive(Serialize)]
struct ErrorDetail {
    code: &'static str,
    message: String,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            ApiError::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                "Authentication required".to_string(),
            ),
            ApiError::Forbidden => (
                StatusCode::FORBIDDEN,
                "forbidden",
                "You do not have permission to access this resource".to_string(),
            ),
            ApiError::NotFound => (
                StatusCode::NOT_FOUND,
                "not_found",
                "Resource not found".to_string(),
            ),
            ApiError::BadRequest(msg) => (StatusCode::BAD_REQUEST, "bad_request", msg),
            ApiError::Internal(detail) => {
                error!("Internal API error: {}", detail);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal_error",
                    "An internal error occurred".to_string(),
                )
            }
        };
        (
            status,
            Json(ErrorBody {
                error: ErrorDetail { code, message },
            }),
        )
            .into_response()
    }
}

fn bad_request(msg: impl Into<String>) -> ApiError {
    ApiError::BadRequest(msg.into())
}

fn blocking<T, F>(f: F) -> std::future::Ready<ApiResult<T>>
where
    F: FnOnce() -> T,
{
    std::future::ready(Ok(f()))
}

// ---------------------------------------------------------------------------
// Authentication extractors
// ---------------------------------------------------------------------------

#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AuthKind {
    Session,
    ApiToken,
    OAuth { scopes: Vec<String> },
}

/// An authenticated caller, resolved either from the `admin_session` cookie
/// or from a valid `Authorization: Bearer <API_TOKEN>` header (which acts as
/// the admin user).
#[derive(Clone, Debug)]
pub(crate) struct CurrentUser {
    pub id: String,
    pub is_admin: bool,
    #[allow(dead_code)]
    pub auth_kind: AuthKind,
}

impl CurrentUser {
    fn can_modify(&self, recipe: &Recipe) -> bool {
        self.is_admin || self.id == recipe.owner_id
    }
}

pub(crate) fn is_safe_upload_csv_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return true;
    }
    let path = trimmed.strip_prefix('/').unwrap_or(trimmed);
    // Allow same-origin relative /uploads/<filename>.csv without traversal
    let Some(rest) = path.strip_prefix("uploads/") else {
        return false;
    };
    !rest.is_empty()
        && !rest.contains('/')
        && !rest.contains('\\')
        && !rest.contains("..")
        && rest.to_ascii_lowercase().ends_with(".csv")
}

pub(crate) fn is_safe_upload_image_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return true;
    }
    let path = trimmed.strip_prefix('/').unwrap_or(trimmed);
    let Some(rest) = path.strip_prefix("uploads/") else {
        return false;
    };
    if rest.is_empty() || rest.contains('/') || rest.contains('\\') || rest.contains("..") {
        return false;
    }
    let lower = rest.to_ascii_lowercase();
    lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".gif")
}

/// Optional authentication: `None` for anonymous callers.
pub(crate) struct MaybeUser(pub Option<CurrentUser>);

fn user_log_label(user_id: &str) -> String {
    storage::find_user_by_id(user_id)
        .map(|u| u.email)
        .unwrap_or_else(|| user_id.to_string())
}

fn can_view(user: Option<&CurrentUser>, recipe: &Recipe) -> bool {
    let require_login = storage::get_setting("require_login").as_deref() == Some("true");
    if require_login && user.is_none() {
        return false;
    }
    recipe.is_public
        || user.is_some_and(|u| {
            u.can_modify(recipe) || storage::is_recipe_shared_with_user(&recipe.id, &u.id)
        })
}

fn admin_user_id() -> Option<String> {
    if let Ok(email) = std::env::var("ADMIN_EMAIL") {
        let trimmed = email.trim();
        if !trimmed.is_empty()
            && let Some(u) = storage::find_user_by_email(trimmed)
        {
            return Some(u.id);
        }
    }
    storage::list_users()
        .into_iter()
        .find(|u| u.is_admin)
        .map(|u| u.id)
}

/// Constant-time token comparison. Both values are hashed first so neither
/// the content nor the length of the expected token leaks through timing.
fn token_matches(presented: &str, expected: &str) -> bool {
    use sha2::{Digest, Sha256};
    let a = Sha256::digest(presented.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    a.iter()
        .zip(b.iter())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

impl FromRequestParts<AppState> for MaybeUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        // 1. Bearer token. If a header is supplied it must be valid; we never
        //    silently fall back to anonymous access for a bad token.
        if let Some(auth) = parts.headers.get(header::AUTHORIZATION) {
            let presented = auth
                .to_str()
                .ok()
                .and_then(|s| s.strip_prefix("Bearer "))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or(ApiError::Unauthorized)?;

            // 1a. Check user-generated API tokens or OAuth access tokens scoped to that user's permissions.
            let tok_lookup = presented.to_string();
            let oauth_lookup = presented.to_string();
            if let Some(user) =
                blocking(move || storage::find_user_by_api_token(&tok_lookup)).await?
            {
                let admin_id = blocking(admin_user_id).await?;
                let is_admin = user.is_admin || admin_id.as_deref() == Some(user.id.as_str());
                return Ok(MaybeUser(Some(CurrentUser {
                    id: user.id,
                    is_admin,
                    auth_kind: AuthKind::ApiToken,
                })));
            }
            if let Some((user, scopes)) = blocking(move || {
                storage::find_user_by_oauth_access_token_with_scopes(&oauth_lookup)
            })
            .await?
            {
                let admin_id = blocking(admin_user_id).await?;
                let is_admin = user.is_admin || admin_id.as_deref() == Some(user.id.as_str());
                return Ok(MaybeUser(Some(CurrentUser {
                    id: user.id,
                    is_admin,
                    auth_kind: AuthKind::OAuth { scopes },
                })));
            }

            // 1b. Optional legacy/test static token fallback if configured.
            if let Some(expected) = state.api_token.as_deref()
                && token_matches(presented, expected)
            {
                let admin_id = blocking(admin_user_id)
                    .await?
                    .ok_or_else(|| ApiError::Internal("admin user not found".into()))?;
                return Ok(MaybeUser(Some(CurrentUser {
                    id: admin_id,
                    is_admin: true,
                    auth_kind: AuthKind::ApiToken,
                })));
            }

            return Err(ApiError::Unauthorized);
        }

        // 2. Session cookie.
        // Note: A client may carry a stale `admin_session` cookie on a broader path (e.g. `Path=/`
        // alongside `Path=/recipes`), which in CookieJar::from_headers overwrites the earlier
        // more-specific cookie. Collect all `admin_session` candidate values (preserving RFC 6265
        // most-specific-first order) and accept the first valid unrevoked session.
        let mut candidate_tokens: Vec<String> = Vec::new();
        for header_val in parts.headers.get_all(header::COOKIE) {
            if let Ok(header_str) = header_val.to_str() {
                for piece in header_str.split(';') {
                    let trimmed = piece.trim();
                    if trimmed.starts_with("admin_session=") {
                        let mut single_headers = axum::http::HeaderMap::new();
                        if let Ok(hv) = axum::http::HeaderValue::from_str(trimmed) {
                            single_headers.insert(header::COOKIE, hv);
                            let single_jar =
                                PrivateCookieJar::from_headers(&single_headers, state.key.clone());
                            if let Some(c) = single_jar.get("admin_session") {
                                let v = c.value().to_string();
                                if !v.is_empty() && !candidate_tokens.contains(&v) {
                                    candidate_tokens.push(v);
                                }
                            }
                        }
                    }
                }
            }
        }
        if candidate_tokens.is_empty() {
            return Ok(MaybeUser(None));
        }

        let admin_id = blocking(admin_user_id).await?;
        let mut resolved_uid: Option<String> = None;
        for raw in candidate_tokens {
            let tok = raw.clone();
            if let Some(uid) = blocking(move || storage::resolve_session_user_id(&tok)).await? {
                resolved_uid = Some(uid);
                break;
            }
        }
        let Some(id) = resolved_uid else {
            return Ok(MaybeUser(None));
        };
        let is_admin = admin_id.as_deref() == Some(id.as_str())
            || blocking({
                let uid = id.clone();
                move || storage::is_user_admin(&uid)
            })
            .await?;
        Ok(MaybeUser(Some(CurrentUser {
            id,
            is_admin,
            auth_kind: AuthKind::Session,
        })))
    }
}

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        MaybeUser::from_request_parts(parts, state)
            .await?
            .0
            .ok_or(ApiError::Unauthorized)
    }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

fn check_len(field: &str, value: &str, max: usize) -> ApiResult<()> {
    if value.chars().count() > max {
        return Err(bad_request(format!(
            "'{field}' must be at most {max} characters"
        )));
    }
    Ok(())
}

fn check_opt_len(field: &str, value: &Option<String>, max: usize) -> ApiResult<()> {
    match value {
        Some(v) => check_len(field, v, max),
        None => Ok(()),
    }
}

fn check_list(field: &str, items: &[String], max_items: usize, max_len: usize) -> ApiResult<()> {
    if items.len() > max_items {
        return Err(bad_request(format!(
            "'{field}' must contain at most {max_items} entries"
        )));
    }
    for item in items {
        check_len(field, item, max_len)?;
    }
    Ok(())
}

fn check_ids(field: &str, ids: &[String]) -> ApiResult<()> {
    if ids.is_empty() {
        return Err(bad_request(format!("'{field}' must not be empty")));
    }
    if ids.iter().any(|id| id.trim().is_empty()) {
        return Err(bad_request(format!("'{field}' must not contain empty ids")));
    }
    check_list(field, ids, MAX_IDS_PER_REQUEST, MAX_ID_LEN)
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct RecipeListResponse {
    recipes: Vec<RecipeSummary>,
    total: usize,
}

#[derive(Serialize)]
struct RecipeSummary {
    id: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_url: Option<String>,
    image: Option<String>,
    tags: Vec<String>,
    prep_time: Option<String>,
    cook_time: Option<String>,
    hydration: Option<f64>,
    owner_id: String,
    is_public: bool,
    favorite: bool,
    has_video: bool,
    has_combustion: bool,
    shared_with_me: bool,
    cook_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_made_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    avg_rating: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    ingredients: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    nutrition: Option<crate::models::NutritionInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    desired_cook_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pull_temp_c: Option<f64>,
}

#[derive(Deserialize)]
struct ListRecipesQuery {
    /// Case-insensitive substring match on title.
    q: Option<String>,
    /// Case-insensitive exact tag match.
    tag: Option<String>,
    /// Filter by favorite status.
    favorite: Option<bool>,
    limit: Option<usize>,
    offset: Option<usize>,
}

async fn list_recipes(
    MaybeUser(user): MaybeUser,
    headers: axum::http::HeaderMap,
    Query(query): Query<ListRecipesQuery>,
) -> ApiResult<axum::response::Response> {
    if query.limit.is_some_and(|l| l == 0 || l > MAX_PAGE_SIZE) {
        return Err(bad_request(format!(
            "'limit' must be between 1 and {MAX_PAGE_SIZE}"
        )));
    }

    let user_id = user.map(|u| u.id);
    let ver = storage::recipes_version();
    let etag_raw = format!(
        "W/\"rv{ver}-n2-u{}-q{}-t{}-f{:?}-o{:?}-l{:?}\"",
        user_id.as_deref().unwrap_or("anon"),
        query.q.as_deref().unwrap_or(""),
        query.tag.as_deref().unwrap_or(""),
        query.favorite,
        query.offset,
        query.limit
    );
    if let Some(inm) = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        && inm == etag_raw
    {
        let mut resp = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(val) = axum::http::HeaderValue::from_str(&etag_raw) {
            resp.headers_mut().insert(header::ETAG, val);
        }
        return Ok(resp);
    }

    info!(
        "API list_recipes: user={:?}, q={:?}, tag={:?}",
        user_id, query.q, query.tag
    );
    let uid_for_cook = user_id.clone();
    let uid_for_shares = user_id.clone();
    let recipes = blocking(move || storage::list_recipes_for_user(user_id.as_deref())).await?;
    let shared_ids: std::collections::HashSet<String> = if let Some(uid) = uid_for_shares {
        blocking(move || storage::list_recipe_ids_shared_with_user(&uid)).await?
    } else {
        std::collections::HashSet::new()
    };
    let cook_summaries: std::collections::HashMap<String, storage::RecipeCookSummary> =
        if let Some(uid) = uid_for_cook {
            blocking(move || {
                storage::get_user_cook_summaries(&uid)
                    .into_iter()
                    .map(|s| (s.recipe_id.clone(), s))
                    .collect()
            })
            .await?
        } else {
            std::collections::HashMap::new()
        };

    let q = query
        .q
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let tag = query
        .tag
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let filtered: Vec<Recipe> = recipes
        .into_iter()
        .filter(|r| {
            q.as_ref().is_none_or(|q| {
                r.title.to_lowercase().contains(q)
                    || r.source_url
                        .as_ref()
                        .is_some_and(|s| s.to_lowercase().contains(q))
            })
        })
        .filter(|r| {
            tag.as_ref()
                .is_none_or(|t| r.tags.iter().any(|rt| rt.trim().to_lowercase() == *t))
        })
        .filter(|r| query.favorite.is_none_or(|fav| r.favorite == fav))
        .collect();
    let total = filtered.len();

    let summaries = filtered
        .into_iter()
        .skip(query.offset.unwrap_or(0))
        .take(query.limit.unwrap_or(usize::MAX))
        .map(|r| {
            let totals = crate::conversions::calculate_totals(&r.ingredients, 1.0);
            let hydration = if totals.total_flour > 0.0 {
                Some(totals.total_water / totals.total_flour)
            } else {
                None
            };
            let has_video = r.has_video();
            let has_combustion = r.has_combustion();
            let favorite = r.favorite;

            let cook = cook_summaries.get(&r.id);
            let shared_with_me = shared_ids.contains(&r.id);
            RecipeSummary {
                id: r.id,
                title: r.title,
                source_url: r.source_url,
                image: r.image,
                tags: r.tags,
                prep_time: r.prep_time,
                cook_time: r.cook_time,
                hydration,
                owner_id: r.owner_id,
                is_public: r.is_public,
                favorite,
                has_video,
                has_combustion,
                shared_with_me,
                cook_count: cook.map(|c| c.cook_count).unwrap_or(0),
                last_made_at: cook.map(|c| c.last_made_at),
                avg_rating: cook.and_then(|c| c.avg_rating),
                ingredients: r.ingredients,
                nutrition: r.nutrition,
                desired_cook_temp_c: r.desired_cook_temp_c,
                pull_temp_c: r.pull_temp_c,
            }
        })
        .collect();

    let mut resp = Json(RecipeListResponse {
        recipes: summaries,
        total,
    })
    .into_response();
    if let Ok(val) = axum::http::HeaderValue::from_str(&etag_raw) {
        resp.headers_mut().insert(header::ETAG, val);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("private, no-cache"),
    );
    Ok(resp)
}

#[derive(Deserialize)]
struct GetRecipeQuery {
    unit: Option<String>,
    temp: Option<String>,
    scale: Option<f64>,
    bakers: Option<bool>,
}

async fn get_recipe(
    MaybeUser(user): MaybeUser,
    Path(id): Path<String>,
    Query(query): Query<GetRecipeQuery>,
) -> ApiResult<impl IntoResponse> {
    if let Some(scale) = query.scale
        && (!scale.is_finite() || scale <= 0.0 || scale > MAX_SCALE)
    {
        return Err(bad_request(format!(
            "'scale' must be greater than 0 and at most {MAX_SCALE}"
        )));
    }

    let user_id = user.as_ref().map(|u| u.id.clone());
    let user_label = user_id
        .as_deref()
        .map(user_log_label)
        .unwrap_or_else(|| "anonymous".to_string());
    info!("API get_recipe: id='{}', user='{}'", id, user_label);
    let recipe = blocking(move || storage::read_recipe_for_user(&id, user_id.as_deref()))
        .await?
        .ok_or(ApiError::NotFound)?;

    if !can_view(user.as_ref(), &recipe) {
        return Err(ApiError::Forbidden);
    }

    let mut converted = crate::conversions::convert_recipe(
        recipe,
        query.unit.as_deref(),
        query.temp.as_deref(),
        query.scale,
        query.bakers.unwrap_or(false),
    );
    if user.is_some() && !converted.owner_id.is_empty() && converted.owner_email.is_none() {
        let oid = converted.owner_id.clone();
        converted.owner_email =
            blocking(move || storage::find_user_by_id(&oid).map(|u| u.email)).await?;
    }
    Ok(Json(converted))
}

/// Client-supplied recipe fields. Server-controlled fields (`id`, `owner_id`,
/// `favorite`, `owner_email`, `html`) are deliberately absent: they are
/// ignored if a client sends them, so they can't be overwritten through the API.
#[derive(Deserialize)]
struct RecipeInput {
    title: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    image: Option<String>,
    #[serde(default)]
    source_url: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    servings: Option<u32>,
    #[serde(default)]
    prep_time: Option<String>,
    #[serde(default)]
    cook_time: Option<String>,
    #[serde(default)]
    ingredients: Vec<String>,
    #[serde(default)]
    markdown: String,
    #[serde(default)]
    combustion_csv: Option<String>,
    #[serde(default)]
    video_url: Option<String>,
    #[serde(default)]
    is_public: Option<bool>,
    #[serde(default)]
    nutrition: Option<crate::models::NutritionInfo>,
    #[serde(default)]
    desired_cook_temp_c: Option<f64>,
    #[serde(default)]
    pull_temp_c: Option<f64>,
}

fn validate_opt_temp_c(field: &str, val: Option<f64>) -> ApiResult<()> {
    if let Some(t) = val
        && (!t.is_finite() || !(0.0..=300.0).contains(&t))
    {
        return Err(bad_request(format!(
            "'{field}' must be between 0 and 300 °C"
        )));
    }
    Ok(())
}

impl RecipeInput {
    fn validate(&self) -> ApiResult<()> {
        if self.title.trim().is_empty() {
            return Err(bad_request("'title' must not be empty"));
        }
        check_len("title", &self.title, MAX_TITLE_LEN)?;
        check_opt_len("description", &self.description, MAX_SHORT_TEXT_LEN)?;
        check_opt_len("image", &self.image, MAX_URL_LEN)?;
        check_opt_len("source_url", &self.source_url, MAX_URL_LEN)?;
        check_opt_len("video_url", &self.video_url, MAX_URL_LEN)?;
        check_opt_len("prep_time", &self.prep_time, MAX_TAG_LEN)?;
        check_opt_len("cook_time", &self.cook_time, MAX_TAG_LEN)?;
        check_list("tags", &self.tags, MAX_TAGS, MAX_TAG_LEN)?;
        check_list(
            "ingredients",
            &self.ingredients,
            MAX_LIST_ITEMS,
            MAX_ITEM_LEN,
        )?;
        check_len("markdown", &self.markdown, MAX_MARKDOWN_LEN)?;
        if let Some(ref csv_path) = self.combustion_csv {
            if csv_path.len() > MAX_CSV_LEN {
                return Err(bad_request("'combustion_csv' is too large"));
            }
            if !is_safe_upload_csv_path(csv_path) {
                return Err(bad_request(
                    "'combustion_csv' must be a valid same-origin /uploads/*.csv path",
                ));
            }
        }
        if self.servings.is_some_and(|s| s == 0 || s > MAX_SERVINGS) {
            return Err(bad_request(format!(
                "'servings' must be between 1 and {MAX_SERVINGS}"
            )));
        }
        validate_opt_temp_c("desired_cook_temp_c", self.desired_cook_temp_c)?;
        validate_opt_temp_c("pull_temp_c", self.pull_temp_c)?;
        Ok(())
    }

    fn into_recipe(
        self,
        id: String,
        owner_id: String,
        favorite: bool,
        default_public: bool,
    ) -> Recipe {
        Recipe {
            id,
            title: self.title.trim().to_string(),
            description: self.description,
            image: self.image,
            source_url: self.source_url,
            tags: self.tags,
            servings: self.servings,
            prep_time: self.prep_time,
            cook_time: self.cook_time,
            ingredients: self.ingredients,
            markdown: self.markdown,
            html: None,
            combustion_csv: self.combustion_csv,
            video_url: self.video_url,
            favorite,
            owner_id,
            is_public: self.is_public.unwrap_or(default_public),
            owner_email: None,
            nutrition: self.nutrition,
            desired_cook_temp_c: self.desired_cook_temp_c,
            pull_temp_c: self.pull_temp_c,
            ..Default::default()
        }
    }
}

/// Generates a slug ID from the title that does not collide with an existing
/// recipe, so creating a recipe can never overwrite another one.
fn unique_recipe_id(title: &str) -> String {
    let base = slug::slugify(title);
    if base.is_empty() {
        return uuid::Uuid::new_v4().to_string();
    }
    if storage::read_recipe(&base).is_none() {
        return base;
    }
    loop {
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let candidate = format!("{}-{}", base, &suffix[..8]);
        if storage::read_recipe(&candidate).is_none() {
            return candidate;
        }
    }
}

async fn create_recipe(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(input): Json<RecipeInput>,
) -> ApiResult<Response> {
    input.validate()?;
    info!(
        "API create_recipe: user='{}', title='{}'",
        user.id, input.title
    );

    let recipe = blocking(move || -> Result<Recipe, std::io::Error> {
        let id = unique_recipe_id(&input.title);
        let default_public = storage::get_user_preferences(&user.id).default_recipe_public;
        let recipe = input.into_recipe(id, user.id, false, default_public);
        storage::save_recipe(&recipe)?;
        Ok(recipe)
    })
    .await?
    .map_err(|e| ApiError::Internal(format!("failed to create recipe: {e}")))?;

    let location = format!("{}/api/v1/recipes/{}", state.app_base, recipe.id);
    Ok((
        StatusCode::CREATED,
        [(header::LOCATION, location)],
        Json(recipe),
    )
        .into_response())
}

async fn update_recipe(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(input): Json<RecipeInput>,
) -> ApiResult<Json<Recipe>> {
    input.validate()?;
    info!(
        "API update_recipe: user='{}', id='{}'",
        user_log_label(&user.id),
        id
    );

    let lookup_id = id.clone();
    let existing = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&existing) {
        return Err(ApiError::Forbidden);
    }

    // Identity, ownership and favourite state are preserved from the stored recipe.
    let recipe = input.into_recipe(
        existing.id,
        existing.owner_id,
        existing.favorite,
        existing.is_public,
    );
    let to_save = recipe.clone();
    blocking(move || storage::save_recipe(&to_save))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to update recipe {id}: {e}")))?;

    Ok(Json(recipe))
}

pub const MAX_BULK_UPDATE_ITEMS: usize = 100;

#[derive(Debug, Clone, Deserialize)]
pub struct BulkRecipePatch {
    pub id: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub image: Option<String>,
    pub source_url: Option<String>,
    pub tags: Option<Vec<String>>,
    pub add_tags: Option<Vec<String>>,
    pub remove_tags: Option<Vec<String>>,
    pub servings: Option<u32>,
    pub prep_time: Option<String>,
    pub cook_time: Option<String>,
    pub desired_cook_temp_c: Option<f64>,
    pub pull_temp_c: Option<f64>,
    pub ingredients: Option<Vec<String>>,
    pub markdown: Option<String>,
    pub is_public: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct BulkUpdateRequest {
    pub recipes: Vec<BulkRecipePatch>,
}

#[derive(Debug, Serialize)]
pub struct BulkUpdateItemResult {
    pub id: String,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct BulkUpdateResponse {
    pub updated_count: usize,
    pub failed_count: usize,
    pub results: Vec<BulkUpdateItemResult>,
}

pub fn apply_bulk_recipe_updates(
    user_id: &str,
    is_admin: bool,
    patches: &[BulkRecipePatch],
) -> BulkUpdateResponse {
    let mut updated_count = 0;
    let mut failed_count = 0;
    let mut results = Vec::with_capacity(patches.len());

    for patch in patches {
        let id = patch.id.trim().to_string();
        if id.is_empty() {
            failed_count += 1;
            results.push(BulkUpdateItemResult {
                id,
                status: "error",
                error: Some("Missing recipe id".to_string()),
            });
            continue;
        }
        let Some(mut recipe) = storage::read_recipe(&id) else {
            failed_count += 1;
            results.push(BulkUpdateItemResult {
                id,
                status: "error",
                error: Some("Recipe not found".to_string()),
            });
            continue;
        };
        if recipe.owner_id != user_id && !is_admin {
            failed_count += 1;
            results.push(BulkUpdateItemResult {
                id,
                status: "error",
                error: Some("Forbidden: you do not own this recipe".to_string()),
            });
            continue;
        }

        if let Some(ref title) = patch.title {
            let trimmed = title.trim();
            if trimmed.is_empty() {
                failed_count += 1;
                results.push(BulkUpdateItemResult {
                    id,
                    status: "error",
                    error: Some("Title cannot be empty".to_string()),
                });
                continue;
            }
            recipe.title = trimmed.to_string();
        }
        if let Some(ref description) = patch.description {
            recipe.description = Some(description.clone());
        }
        if let Some(ref image) = patch.image {
            recipe.image = Some(image.clone());
        }
        if let Some(ref source_url) = patch.source_url {
            recipe.source_url = Some(source_url.clone());
        }
        if let Some(ref tags) = patch.tags {
            recipe.tags = tags
                .iter()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .collect();
        }
        if let Some(ref add_tags) = patch.add_tags {
            for t in add_tags {
                let trimmed = t.trim();
                if !trimmed.is_empty()
                    && !recipe.tags.iter().any(|e| e.eq_ignore_ascii_case(trimmed))
                {
                    recipe.tags.push(trimmed.to_string());
                }
            }
        }
        if let Some(ref remove_tags) = patch.remove_tags {
            let remove_lower: Vec<String> = remove_tags
                .iter()
                .map(|t| t.trim().to_lowercase())
                .filter(|t| !t.is_empty())
                .collect();
            recipe
                .tags
                .retain(|t| !remove_lower.contains(&t.trim().to_lowercase()));
        }
        if let Some(servings) = patch.servings {
            recipe.servings = Some(servings);
        }
        if let Some(ref prep_time) = patch.prep_time {
            recipe.prep_time = Some(prep_time.clone());
        }
        if let Some(ref cook_time) = patch.cook_time {
            recipe.cook_time = Some(cook_time.clone());
        }
        if let Some(t) = patch.desired_cook_temp_c {
            if !t.is_finite() || !(0.0..=300.0).contains(&t) {
                failed_count += 1;
                results.push(BulkUpdateItemResult {
                    id,
                    status: "error",
                    error: Some("'desired_cook_temp_c' must be between 0 and 300 °C".to_string()),
                });
                continue;
            }
            recipe.desired_cook_temp_c = Some(t);
        }
        if let Some(t) = patch.pull_temp_c {
            if !t.is_finite() || !(0.0..=300.0).contains(&t) {
                failed_count += 1;
                results.push(BulkUpdateItemResult {
                    id,
                    status: "error",
                    error: Some("'pull_temp_c' must be between 0 and 300 °C".to_string()),
                });
                continue;
            }
            recipe.pull_temp_c = Some(t);
        }
        if let Some(ref ingredients) = patch.ingredients {
            recipe.ingredients = ingredients.clone();
        }
        if let Some(ref markdown) = patch.markdown {
            recipe.markdown = markdown.clone();
        }
        if let Some(is_public) = patch.is_public {
            recipe.is_public = is_public;
        }

        match storage::save_recipe(&recipe) {
            Ok(_) => {
                updated_count += 1;
                results.push(BulkUpdateItemResult {
                    id,
                    status: "updated",
                    error: None,
                });
            }
            Err(e) => {
                failed_count += 1;
                results.push(BulkUpdateItemResult {
                    id,
                    status: "error",
                    error: Some(format!("Failed to save recipe: {e}")),
                });
            }
        }
    }

    BulkUpdateResponse {
        updated_count,
        failed_count,
        results,
    }
}

async fn bulk_update_recipes(
    user: CurrentUser,
    Json(input): Json<BulkUpdateRequest>,
) -> ApiResult<Json<BulkUpdateResponse>> {
    if input.recipes.is_empty() {
        return Err(ApiError::BadRequest(
            "recipes array must not be empty".to_string(),
        ));
    }
    if input.recipes.len() > MAX_BULK_UPDATE_ITEMS {
        return Err(ApiError::BadRequest(format!(
            "bulk update is limited to {MAX_BULK_UPDATE_ITEMS} recipes per request"
        )));
    }
    info!(
        "API bulk_update_recipes: user='{}', count={}",
        user.id,
        input.recipes.len()
    );
    let uid = user.id.clone();
    let is_admin = user.is_admin;
    let patches = input.recipes;
    let resp = blocking(move || apply_bulk_recipe_updates(&uid, is_admin, &patches)).await?;
    Ok(Json(resp))
}

async fn delete_recipe(user: CurrentUser, Path(id): Path<String>) -> ApiResult<StatusCode> {
    info!(
        "API delete_recipe: user='{}', id='{}'",
        user_log_label(&user.id),
        id
    );
    let lookup_id = id.clone();
    let existing = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&existing) {
        return Err(ApiError::Forbidden);
    }

    let delete_id = id.clone();
    blocking(move || storage::delete_recipe(&delete_id))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to delete recipe {id}: {e}")))?;

    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Recipe notes
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct SaveNotesRequest {
    notes: String,
}

#[derive(Serialize)]
struct NotesResponse {
    notes: String,
}

/// Loads a recipe and ensures the user may view it.
async fn load_viewable_recipe(user: &CurrentUser, id: &str) -> ApiResult<Recipe> {
    let (rid, uid) = (id.to_string(), user.id.clone());
    let recipe = blocking(move || storage::read_recipe_for_user(&rid, Some(&uid)))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !can_view(Some(user), &recipe) {
        return Err(ApiError::Forbidden);
    }
    Ok(recipe)
}

async fn get_recipe_notes_api(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<NotesResponse>> {
    load_viewable_recipe(&user, &id).await?;
    let notes = blocking(move || storage::get_recipe_notes(&user.id, &id))
        .await?
        .unwrap_or_default();
    Ok(Json(NotesResponse { notes }))
}

async fn save_recipe_notes_api(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(payload): Json<SaveNotesRequest>,
) -> ApiResult<Json<NotesResponse>> {
    check_len("notes", &payload.notes, MAX_NOTES_LEN)?;
    info!(
        "API save_recipe_notes: user='{}', id='{}'",
        user_log_label(&user.id),
        id
    );
    load_viewable_recipe(&user, &id).await?;

    let notes = payload.notes;
    let to_save = notes.clone();
    blocking(move || storage::save_recipe_notes(&user.id, &id, &to_save))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to save recipe notes: {e:?}")))?;

    Ok(Json(NotesResponse { notes }))
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct ImportRequest {
    url: String,
}

async fn import_recipe(
    user: CurrentUser,
    Json(req): Json<ImportRequest>,
) -> ApiResult<impl IntoResponse> {
    if req.url.trim().is_empty() {
        return Err(bad_request("'url' must not be empty"));
    }
    info!(
        "API import_recipe: user='{}', url='{}'",
        user_log_label(&user.id),
        req.url
    );
    check_len("url", &req.url, MAX_URL_LEN)?;

    match crate::importer::import_recipe_from_url(&req.url).await {
        Ok(mut recipe) => {
            // Don't save it automatically, just return the parsed recipe
            // so the client can edit and then POST it.
            recipe.id.clear();
            recipe.is_public = storage::get_user_preferences(&user.id).default_recipe_public;
            Ok(Json(recipe))
        }
        Err(e) => Err(bad_request(format!("Failed to import: {}", e))),
    }
}

// ---------------------------------------------------------------------------
// Shopping list
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct ShoppingListRequest {
    recipe_ids: Vec<String>,
    #[serde(default)]
    portions: Option<u32>,
    #[serde(default = "default_unit_system")]
    unit_system: String,
    #[serde(default)]
    append: bool,
}

fn default_unit_system() -> String {
    "metric".to_string()
}

#[derive(Serialize)]
struct ShoppingListResponse {
    ingredients: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    items: Vec<crate::models::ShoppingItem>,
}

async fn generate_shopping_list(
    MaybeUser(user): MaybeUser,
    Json(payload): Json<ShoppingListRequest>,
) -> ApiResult<Json<ShoppingListResponse>> {
    check_ids("recipe_ids", &payload.recipe_ids)?;
    info!(
        "API generate_shopping_list: recipes={:?}, portions={:?}, append={}",
        payload.recipe_ids, payload.portions, payload.append
    );
    if let Some(p) = payload.portions {
        if p == 0 || p > MAX_PORTIONS {
            return Err(bad_request(format!(
                "'portions' must be between 1 and {MAX_PORTIONS}"
            )));
        }
    }
    if !matches!(payload.unit_system.as_str(), "metric" | "imperial") {
        return Err(bad_request("'unit_system' must be 'metric' or 'imperial'"));
    }

    let ids = payload.recipe_ids;
    let viewer = user.clone();
    let recipes = blocking(move || {
        let uid = viewer.as_ref().map(|u| u.id.as_str());
        ids.iter()
            .filter_map(|id| storage::read_recipe_for_user(id, uid))
            .filter(|r| can_view(viewer.as_ref(), r))
            .collect::<Vec<_>>()
    })
    .await?;

    if recipes.is_empty() {
        return Err(bad_request("No valid recipes found"));
    }

    let scope_opt = user
        .as_ref()
        .map(|u| storage::resolve_household_scope(&u.id));
    let append = payload.append;
    let portions = payload.portions;
    let unit_system = payload.unit_system.clone();

    let final_items = blocking(move || {
        let existing = if append && let Some(ref sid) = scope_opt {
            storage::read_shopping_list(sid).unwrap_or_default()
        } else {
            Vec::new()
        };

        crate::conversions::combine_shopping_items_with_recipes(
            existing,
            recipes,
            portions,
            &unit_system,
        )
    })
    .await?;

    let ingredients: Vec<String> = final_items.iter().map(|ing| ing.name.clone()).collect();

    // Save generated list automatically if user is logged in (shared household scope if joined)
    if let Some(user) = user {
        let items_to_save = final_items.clone();
        let scope_id = storage::resolve_household_scope(&user.id);
        if let Err(e) =
            blocking(move || storage::save_shopping_list(&scope_id, &items_to_save)).await?
        {
            // The generated list is still returned; only persistence failed.
            warn!("Failed to persist generated shopping list: {}", e);
        }
    }

    Ok(Json(ShoppingListResponse {
        ingredients,
        items: final_items,
    }))
}

async fn get_shopping_list(user: CurrentUser) -> ApiResult<impl IntoResponse> {
    info!("API get_shopping_list: user='{}'", user_log_label(&user.id));
    // An empty list is a valid state, so return `[]` rather than 404.
    let scope_id = storage::resolve_household_scope(&user.id);
    let items = blocking(move || storage::read_shopping_list(&scope_id))
        .await?
        .unwrap_or_default();
    Ok(Json(items))
}

async fn update_shopping_list(
    user: CurrentUser,
    Json(payload): Json<Vec<crate::models::ShoppingItem>>,
) -> ApiResult<StatusCode> {
    info!(
        "API update_shopping_list: user='{}', count={}",
        user.id,
        payload.len()
    );
    if payload.len() > MAX_LIST_ITEMS {
        return Err(bad_request(format!(
            "Shopping list must contain at most {MAX_LIST_ITEMS} items"
        )));
    }
    for item in &payload {
        check_len("name", &item.name, MAX_ITEM_LEN)?;
    }

    let scope_id = storage::resolve_household_scope(&user.id);
    blocking(move || storage::save_shopping_list(&scope_id, &payload))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to save shopping list: {e}")))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn clear_shopping_list(user: CurrentUser) -> ApiResult<StatusCode> {
    info!(
        "API clear_shopping_list: user='{}'",
        user_log_label(&user.id)
    );
    let scope_id = storage::resolve_household_scope(&user.id);
    blocking(move || storage::delete_shopping_list(&scope_id))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to clear shopping list: {e}")))?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Calculators & reference data
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct CookingTemp {
    label: String,
    temp_c: f64,
    temp_c_max: Option<f64>,
}

#[derive(Serialize)]
struct CookingTempGroup {
    category: String,
    items: Vec<CookingTemp>,
}

#[derive(Serialize)]
struct Log7Response {
    temp_c: f64,
    seconds: f64,
    display_time: String,
}

#[derive(Deserialize)]
struct Log7Query {
    temp: f64,
}

#[derive(Deserialize)]
struct FermentQuery {
    #[serde(rename = "type")]
    leaven_type: String,
    amount: f64,
    temp: f64,
}

#[derive(Serialize)]
struct FermentResult {
    estimated_hours: f64,
}

async fn calculate_fermentation(
    Query(query): Query<FermentQuery>,
) -> ApiResult<Json<FermentResult>> {
    info!(
        "API calculate_fermentation: type='{}', amount={}, temp={}",
        query.leaven_type, query.amount, query.temp
    );
    if !query.amount.is_finite() || query.amount <= 0.0 || query.amount > 1_000.0 {
        return Err(bad_request(
            "'amount' must be greater than 0 and at most 1000",
        ));
    }
    if !query.temp.is_finite() || !(-20.0..=60.0).contains(&query.temp) {
        return Err(bad_request("'temp' must be between -20 and 60 °C"));
    }

    let (base_time, temp_factor, amount_factor) = if query.leaven_type == "yeast" {
        (
            2.0,
            f64::powf(2.0, (24.0 - query.temp) / 7.0),
            1.0 / query.amount,
        )
    } else {
        (
            5.0,
            f64::powf(2.0, (24.0 - query.temp) / 6.0),
            20.0 / query.amount,
        )
    };

    let mut estimated_hours = base_time * temp_factor * amount_factor;
    if estimated_hours > 48.0 {
        estimated_hours = 48.0;
    }

    Ok(Json(FermentResult { estimated_hours }))
}

pub(crate) async fn get_cooking_temps() -> impl IntoResponse {
    info!("API get_cooking_temps");
    let temps = vec![
        CookingTempGroup {
            category: "Beef".to_string(),
            items: vec![
                CookingTemp {
                    label: "Rare".to_string(),
                    temp_c: 51.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium Rare".to_string(),
                    temp_c: 54.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium".to_string(),
                    temp_c: 60.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium Well".to_string(),
                    temp_c: 65.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Well Done".to_string(),
                    temp_c: 70.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Ground Beef".to_string(),
                    temp_c: 71.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Brisket (BBQ)".to_string(),
                    temp_c: 93.0,
                    temp_c_max: Some(96.0),
                },
            ],
        },
        CookingTempGroup {
            category: "Pork".to_string(),
            items: vec![
                CookingTemp {
                    label: "Medium Rare".to_string(),
                    temp_c: 57.0,
                    temp_c_max: Some(60.0),
                },
                CookingTemp {
                    label: "Medium".to_string(),
                    temp_c: 63.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium Well".to_string(),
                    temp_c: 66.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Well Done".to_string(),
                    temp_c: 71.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Ground Pork / Sausage".to_string(),
                    temp_c: 71.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Pulled Pork (Shoulder)".to_string(),
                    temp_c: 95.0,
                    temp_c_max: Some(98.0),
                },
            ],
        },
        CookingTempGroup {
            category: "Poultry".to_string(),
            items: vec![
                CookingTemp {
                    label: "Breast / White Meat (Sous Vide)".to_string(),
                    temp_c: 63.0,
                    temp_c_max: Some(66.0),
                },
                CookingTemp {
                    label: "Breast / White Meat (Traditional)".to_string(),
                    temp_c: 74.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Dark Meat (Thighs / Legs)".to_string(),
                    temp_c: 79.0,
                    temp_c_max: Some(85.0),
                },
                CookingTemp {
                    label: "Ground Poultry".to_string(),
                    temp_c: 74.0,
                    temp_c_max: None,
                },
            ],
        },
        CookingTempGroup {
            category: "Lamb".to_string(),
            items: vec![
                CookingTemp {
                    label: "Rare".to_string(),
                    temp_c: 51.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium Rare".to_string(),
                    temp_c: 54.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium".to_string(),
                    temp_c: 60.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium Well".to_string(),
                    temp_c: 65.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Well Done".to_string(),
                    temp_c: 70.0,
                    temp_c_max: None,
                },
            ],
        },
        CookingTempGroup {
            category: "Fish & Seafood".to_string(),
            items: vec![
                CookingTemp {
                    label: "Rare (Tuna / Salmon)".to_string(),
                    temp_c: 43.0,
                    temp_c_max: Some(49.0),
                },
                CookingTemp {
                    label: "Medium Rare".to_string(),
                    temp_c: 52.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Medium".to_string(),
                    temp_c: 57.0,
                    temp_c_max: None,
                },
                CookingTemp {
                    label: "Well Done (USDA)".to_string(),
                    temp_c: 63.0,
                    temp_c_max: None,
                },
            ],
        },
    ];

    // Static reference data: safe to cache.
    (
        [(header::CACHE_CONTROL, "public, max-age=86400")],
        Json(temps),
    )
}

async fn get_spices() -> ApiResult<impl IntoResponse> {
    Ok(Json(blocking(crate::storage::list_spices).await?))
}

async fn calculate_log7(Query(query): Query<Log7Query>) -> ApiResult<Json<Log7Response>> {
    let temp_c = query.temp;
    if !temp_c.is_finite() {
        return Err(bad_request("'temp' must be a finite number"));
    }
    let log7_table = [
        (57.8, 4104.0),
        (60.0, 1650.0),
        (62.8, 552.0),
        (65.6, 162.0),
        (68.3, 48.0),
        (71.1, 14.0),
        (73.9, 0.0),
    ];

    let mut seconds = 0.0;
    if temp_c >= 73.9 {
        seconds = 0.0;
    } else if temp_c < 57.8 {
        seconds = 9999.0;
    } else {
        for i in 0..log7_table.len() - 1 {
            let (t1, s1) = log7_table[i];
            let (t2, s2) = log7_table[i + 1];
            if temp_c >= t1 && temp_c <= t2 {
                let ratio = (temp_c - t1) / (t2 - t1);
                seconds = s1 + ratio * (s2 - s1);
                break;
            }
        }
    }

    let display_time = if seconds == 0.0 {
        "Instant".to_string()
    } else if seconds > 3600.0 {
        "> 1 Hour".to_string()
    } else if seconds >= 60.0 {
        format!("{:.1} Min", seconds / 60.0)
    } else {
        format!("{:.0} Sec", seconds)
    };

    Ok(Json(Log7Response {
        temp_c,
        seconds,
        display_time,
    }))
}

// ---------------------------------------------------------------------------
// Meal plan
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct MealPlanResponse {
    meals: Vec<PlannedMealItem>,
}

#[derive(Serialize)]
struct PlannedMealItem {
    recipe_id: String,
    title: String,
    checked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
    has_recipe: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    day_of_week: Option<String>,
}

#[derive(Deserialize)]
struct AddMealPlanRequest {
    recipe_ids: Vec<String>,
}

#[derive(Deserialize)]
struct ToggleMealRequest {
    recipe_id: String,
}

#[derive(Deserialize)]
struct AssignMealDayRequest {
    recipe_id: String,
    day_of_week: Option<String>,
}

const VALID_DAYS_OF_WEEK: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

fn normalize_day_of_week(day: Option<&str>) -> ApiResult<Option<String>> {
    let Some(raw) = day else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("unassigned") {
        return Ok(None);
    }
    for valid in VALID_DAYS_OF_WEEK {
        if trimmed.eq_ignore_ascii_case(valid) {
            return Ok(Some(valid.to_string()));
        }
    }
    Err(bad_request(format!(
        "Invalid day_of_week '{trimmed}'. Expected Monday-Sunday or Unassigned."
    )))
}

async fn get_meal_plan(user: CurrentUser) -> ApiResult<impl IntoResponse> {
    info!("API get_meal_plan: user='{}'", user_log_label(&user.id));
    let viewer = user.clone();
    let items = blocking(move || {
        let scope_id = storage::resolve_household_scope(&viewer.id);
        storage::read_meal_plan(&scope_id)
            .into_iter()
            .map(|meal| {
                let (title, image, has_recipe) = if meal.recipe_id.starts_with("manual:") {
                    (
                        meal.recipe_id.trim_start_matches("manual:").to_string(),
                        None,
                        false,
                    )
                } else {
                    match storage::read_recipe(&meal.recipe_id) {
                        // Only reveal titles of recipes the user is allowed to see.
                        Some(recipe) if can_view(Some(&viewer), &recipe) => {
                            (recipe.title, recipe.image, true)
                        }
                        Some(_) => ("Unavailable recipe".to_string(), None, false),
                        None => (meal.recipe_id.clone(), None, false),
                    }
                };
                PlannedMealItem {
                    recipe_id: meal.recipe_id,
                    title,
                    checked: meal.checked,
                    image,
                    has_recipe,
                    day_of_week: meal.day_of_week,
                }
            })
            .collect::<Vec<_>>()
    })
    .await?;
    debug!(
        "Returning {} meal plan items for user_id={}",
        items.len(),
        user.id
    );

    Ok((
        [
            (
                header::CACHE_CONTROL,
                "no-store, no-cache, must-revalidate, private",
            ),
            (header::VARY, "Cookie"),
        ],
        Json(MealPlanResponse { meals: items }),
    ))
}

async fn save_meals(user_id: String, meals: Vec<crate::models::PlannedMeal>) -> ApiResult<()> {
    let scope_id = storage::resolve_household_scope(&user_id);
    blocking(move || storage::save_meal_plan(&scope_id, &meals))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to save meal plan: {e:?}")))
}

async fn add_to_meal_plan(
    user: CurrentUser,
    Json(payload): Json<AddMealPlanRequest>,
) -> ApiResult<StatusCode> {
    check_ids("recipe_ids", &payload.recipe_ids)?;
    info!(
        "API add_to_meal_plan: user='{}', recipe_ids={:?}",
        user.id, payload.recipe_ids
    );

    let scope_id = storage::resolve_household_scope(&user.id);
    let ids = payload.recipe_ids;
    blocking(move || storage::add_meal_plan_items(&scope_id, &ids))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to add to meal plan: {e:?}")))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn assign_meal_plan_day(
    user: CurrentUser,
    Json(payload): Json<AssignMealDayRequest>,
) -> ApiResult<StatusCode> {
    let normalized_day = normalize_day_of_week(payload.day_of_week.as_deref())?;
    info!(
        "API assign_meal_plan_day: user='{}', recipe_id='{}', day={:?}",
        user.id, payload.recipe_id, normalized_day
    );
    let scope_id = storage::resolve_household_scope(&user.id);
    let rid = payload.recipe_id;
    let updated =
        blocking(move || storage::assign_meal_plan_day(&scope_id, &rid, normalized_day.as_deref()))
            .await?
            .map_err(|e| ApiError::Internal(format!("failed to assign meal plan day: {e:?}")))?;
    if updated == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn toggle_meal_plan(
    user: CurrentUser,
    Json(payload): Json<ToggleMealRequest>,
) -> ApiResult<StatusCode> {
    info!(
        "API toggle_meal_plan: user='{}', recipe_id='{}'",
        user.id, payload.recipe_id
    );
    let scope_id = storage::resolve_household_scope(&user.id);
    let rid = payload.recipe_id;
    let uid = user.id.clone();
    let updated = blocking(move || {
        let count = storage::toggle_meal_plan_item(&scope_id, &rid)?;
        if count > 0 && !rid.starts_with("manual:") {
            match storage::is_meal_plan_item_checked(&scope_id, &rid) {
                Some(true)
                    if storage::read_recipe(&rid).is_some()
                        && !storage::has_recent_auto_cook_log(&rid, &uid, 12 * 3600) =>
                {
                    let _ =
                        storage::add_cook_log(&rid, &uid, None, "Marked as made from meal plan");
                }
                Some(false) => {
                    let _ = storage::remove_recent_auto_cook_log(&rid, &uid, 12 * 3600);
                }
                _ => {}
            }
        }
        Ok::<usize, std::io::Error>(count)
    })
    .await?
    .map_err(|e| ApiError::Internal(format!("failed to toggle meal plan: {e:?}")))?;
    if updated == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn clear_meal_plan(user: CurrentUser) -> ApiResult<StatusCode> {
    save_meals(user.id, Vec::new()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_meal_plan_item(
    user: CurrentUser,
    Path(recipe_id): Path<String>,
) -> ApiResult<StatusCode> {
    info!(
        "API delete_meal_plan_item: user='{}', recipe_id='{}'",
        user.id, recipe_id
    );
    let scope_id = storage::resolve_household_scope(&user.id);
    let deleted = blocking(move || storage::delete_meal_plan_item(&scope_id, &recipe_id))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to delete meal plan item: {e:?}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct LoginPayload {
    pub email: String,
    pub password: String,
    pub totp_code: Option<String>,
}

pub async fn api_login(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    jar: PrivateCookieJar,
    Json(payload): Json<LoginPayload>,
) -> ApiResult<(PrivateCookieJar, Json<serde_json::Value>)> {
    if storage::get_setting("sso_only_mode").as_deref() == Some("true")
        && (state.effective_oidc().is_some() || state.effective_google_oauth().is_some())
    {
        return Err(bad_request(
            "Password login is disabled. Please sign in with SSO.",
        ));
    }

    let admin_email = std::env::var("ADMIN_EMAIL").unwrap_or_default();
    let email_lookup = if payload.email.trim().to_lowercase() == "admin" && !admin_email.is_empty()
    {
        admin_email
    } else {
        payload.email.trim().to_string()
    };

    let user = storage::find_user_by_email(&email_lookup).ok_or(ApiError::Unauthorized)?;
    info!("API login attempt for email: {}", email_lookup);
    if !bcrypt::verify(&payload.password, &user.password_hash).unwrap_or(false) {
        return Err(ApiError::Unauthorized);
    }

    if let Some(mfa_rec) = storage::get_user_mfa(&user.id)
        && mfa_rec.enabled
    {
        let code = payload.totp_code.as_deref().unwrap_or("").trim();
        if code.is_empty() {
            return Ok((
                jar,
                Json(serde_json::json!({
                    "success": false,
                    "mfa_required": true,
                })),
            ));
        }
        let valid_step = crate::mfa::verify_totp_code_with_step(
            &mfa_rec.totp_secret,
            &user.email,
            code,
            mfa_rec.last_totp_step,
        );
        if let Some(step) = valid_step {
            storage::update_user_mfa_last_step(&user.id, step);
        }
        let valid_recovery = valid_step.is_none() && storage::consume_recovery_code(&user.id, code);
        if valid_step.is_none() && !valid_recovery {
            return Err(ApiError::Unauthorized);
        }
    }

    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };

    let ua = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .unwrap_or("");
    let session_token = format!("sess_{}", uuid::Uuid::new_v4());
    storage::create_user_session(&session_token, &user.id, "local", ua, ip);

    let cookie = Cookie::build(("admin_session", session_token))
        .path(cookie_path)
        .http_only(true)
        .secure(crate::is_cookie_secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(30))
        .build();
    let updated_jar = jar.add(cookie);

    let is_admin = user.is_admin || admin_user_id().as_deref() == Some(&user.id);

    Ok((
        updated_jar,
        Json(serde_json::json!({
            "success": true,
            "user": {
                "id": user.id,
                "email": user.email,
                "is_admin": is_admin
            }
        })),
    ))
}

/// Exchanges a valid Bearer user API token (e.g. from Android Biometric Sign-In)
/// for a fresh web session cookie that survives prior logouts.
pub async fn api_token_login(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    jar: PrivateCookieJar,
) -> ApiResult<(PrivateCookieJar, Json<serde_json::Value>)> {
    let raw_token = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| {
            s.strip_prefix("Bearer ")
                .or_else(|| s.strip_prefix("bearer "))
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or(ApiError::Unauthorized)?;

    let user = storage::find_user_by_api_token(raw_token).ok_or(ApiError::Unauthorized)?;
    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };
    let ua = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .unwrap_or("");

    let session_token = format!("sess_{}", uuid::Uuid::new_v4());
    storage::create_user_session(&session_token, &user.id, "biometric", ua, ip);

    let cookie = Cookie::build(("admin_session", session_token))
        .path(cookie_path)
        .http_only(true)
        .secure(crate::is_cookie_secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(30))
        .build();
    let updated_jar = jar.add(cookie);
    let is_admin = user.is_admin || admin_user_id().as_deref() == Some(&user.id);

    Ok((
        updated_jar,
        Json(serde_json::json!({
            "success": true,
            "user": {
                "id": user.id,
                "email": user.email,
                "is_admin": is_admin
            }
        })),
    ))
}

#[derive(Deserialize)]
pub struct MfaVerifyPayload {
    pub totp_code: String,
}

pub async fn api_mfa_verify(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    jar: PrivateCookieJar,
    Json(payload): Json<MfaVerifyPayload>,
) -> ApiResult<(PrivateCookieJar, Json<serde_json::Value>)> {
    let challenge_id = jar
        .get(crate::MFA_PENDING_COOKIE)
        .map(|c| c.value().to_string())
        .ok_or(ApiError::Unauthorized)?;
    let pending = crate::peek_mfa_challenge(&challenge_id).ok_or(ApiError::Unauthorized)?;

    let user = storage::find_user_by_id(&pending.user_id).ok_or(ApiError::Unauthorized)?;
    let mfa_rec = storage::get_user_mfa(&user.id)
        .filter(|r| r.enabled)
        .ok_or(ApiError::Unauthorized)?;

    let code = payload.totp_code.trim();
    if code.is_empty() {
        return Err(bad_request(
            "Please enter your authenticator or recovery code.",
        ));
    }
    let valid_step = crate::mfa::verify_totp_code_with_step(
        &mfa_rec.totp_secret,
        &user.email,
        code,
        mfa_rec.last_totp_step,
    );
    if let Some(step) = valid_step {
        storage::update_user_mfa_last_step(&user.id, step);
    }
    let valid_recovery = valid_step.is_none() && storage::consume_recovery_code(&user.id, code);
    if valid_step.is_none() && !valid_recovery {
        crate::record_mfa_challenge_failure(&challenge_id);
        return Err(ApiError::Unauthorized);
    }
    crate::consume_mfa_challenge(&challenge_id);

    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };

    let session_value = if pending.provider == "oidc" {
        storage::create_oidc_session(
            &user.id,
            pending.oidc_sub.as_deref().or(Some(user.email.as_str())),
            pending.oidc_sid.as_deref(),
        )
    } else {
        format!("sess_{}", uuid::Uuid::new_v4())
    };
    let ua = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .unwrap_or("");
    storage::create_user_session(&session_value, &user.id, &pending.provider, ua, ip);

    let jar = jar.remove(
        Cookie::build(crate::MFA_PENDING_COOKIE)
            .path(cookie_path)
            .build(),
    );
    let session_cookie = Cookie::build(("admin_session", session_value))
        .path(cookie_path)
        .http_only(true)
        .secure(crate::is_cookie_secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(30))
        .build();
    let updated_jar = jar.add(session_cookie);
    let (updated_jar, oauth_next) = crate::mcp_oauth::take_oauth_next(updated_jar, state.app_base);

    let is_admin = user.is_admin || admin_user_id().as_deref() == Some(&user.id);
    info!("SSO MFA verification successful for user: {}", user.email);

    Ok((
        updated_jar,
        Json(serde_json::json!({
            "success": true,
            "redirect_to": oauth_next,
            "user": {
                "id": user.id,
                "email": user.email,
                "is_admin": is_admin
            }
        })),
    ))
}

pub async fn api_logout(
    State(state): State<AppState>,
    jar: PrivateCookieJar,
) -> (PrivateCookieJar, Json<serde_json::Value>) {
    info!("API logout called");
    if let Some(c) = jar.get("admin_session") {
        storage::revoke_oidc_session_by_token(c.value());
    }
    let cookie_path = if state.app_base.is_empty() {
        "/"
    } else {
        state.app_base
    };
    let updated_jar = jar
        .remove(Cookie::build("admin_session").path(cookie_path).build())
        .remove(
            Cookie::build(crate::MFA_PENDING_COOKIE)
                .path(cookie_path)
                .build(),
        );
    (updated_jar, Json(serde_json::json!({ "success": true })))
}

pub async fn get_current_user_api(
    State(state): State<AppState>,
    MaybeUser(user): MaybeUser,
) -> impl IntoResponse {
    let user_info = if let Some(u) = user {
        let email = storage::find_user_by_id(&u.id).map(|user| user.email);
        let avatar_url = storage::get_user_avatar_url(&u.id);
        Some(serde_json::json!({
            "id": u.id,
            "email": email,
            "is_admin": u.is_admin,
            "avatar_url": avatar_url,
        }))
    } else {
        None
    };

    let eff_oidc = state.effective_oidc();
    let eff_google = state.effective_google_oauth();
    let site_title = storage::get_setting("site_title")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "RustRecipes".to_string());
    let site_logo_url = storage::get_setting("site_logo_url")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_default();
    let site_accent_color = storage::get_setting("site_accent_color")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "amber".to_string());
    let maintenance_banner = storage::get_setting("maintenance_banner")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_default();
    let config = serde_json::json!({
        "app_base": state.app_base,
        "google_auth_enabled": eff_google.is_some(),
        "oidc_auth_enabled": eff_oidc.is_some(),
        "oidc_provider_name": eff_oidc.as_ref().map(|o| o.provider_name.clone()).unwrap_or_default(),
        "site_title": site_title,
        "site_logo_url": site_logo_url,
        "site_accent_color": site_accent_color,
        "sso_only_mode": storage::get_setting("sso_only_mode").as_deref() == Some("true"),
        "allow_registration": storage::get_setting("allow_registration").as_deref() != Some("false"),
        "require_login": storage::get_setting("require_login").as_deref() == Some("true"),
        "maintenance_banner": maintenance_banner,
    });

    Json(serde_json::json!({
        "user": user_info,
        "config": config,
    }))
}

pub async fn export_user_data_api(user: CurrentUser) -> ApiResult<Response> {
    info!("API export_user_data: user='{}'", user_log_label(&user.id));
    let data = blocking(move || storage::export_user_data(&user.id))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to export user data: {e}")))?;

    let json_bytes = serde_json::to_vec_pretty(&data)
        .map_err(|e| ApiError::Internal(format!("failed to serialize export data: {e}")))?;

    let filename = format!("recipe-manager-export-{}.json", data.user_id);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{filename}\""),
        )
        .body(axum::body::Body::from(json_bytes))
        .map_err(|e| ApiError::Internal(format!("failed to build response: {e}")))
}

#[derive(Deserialize)]
pub struct CreateApiTokenPayload {
    pub name: String,
}

#[derive(Serialize)]
pub struct CreatedApiTokenResponse {
    pub id: String,
    pub name: String,
    pub token: String,
    pub token_prefix: String,
    pub created_at: String,
}

pub async fn list_user_api_tokens(
    user: CurrentUser,
) -> ApiResult<Json<Vec<crate::models::UserApiToken>>> {
    let uid = user.id;
    let tokens = blocking(move || storage::list_user_api_tokens(&uid)).await?;
    Ok(Json(tokens))
}

pub async fn create_user_api_token(
    user: CurrentUser,
    Json(payload): Json<CreateApiTokenPayload>,
) -> ApiResult<(StatusCode, Json<CreatedApiTokenResponse>)> {
    let name = payload.name.trim().to_string();
    if name.is_empty() {
        return Err(bad_request("Token name cannot be empty"));
    }
    check_len("name", &name, MAX_TITLE_LEN)?;
    let uid = user.id;
    let (record, raw_token) = blocking(move || storage::create_user_api_token(&uid, &name))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to create API token: {e}")))?;

    crate::email::send_security_alert_to_user_bg(
        &record.user_id,
        "API token created",
        &format!(
            "A new personal API token (\"{}\", prefix {}) was created.",
            record.name, record.token_prefix
        ),
    );

    Ok((
        StatusCode::CREATED,
        Json(CreatedApiTokenResponse {
            id: record.id,
            name: record.name,
            token: raw_token,
            token_prefix: record.token_prefix,
            created_at: record.created_at,
        }),
    ))
}

pub async fn delete_user_api_token(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    let uid_del = uid.clone();
    let deleted = blocking(move || storage::delete_user_api_token(&id, &uid_del))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to delete API token: {e}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    crate::email::send_security_alert_to_user_bg(
        &uid,
        "API token revoked",
        "A personal API token was revoked from your account.",
    );
    Ok(Json(serde_json::json!({ "success": true })))
}

#[derive(Serialize, Deserialize, Debug)]
pub struct AdminUserDto {
    pub id: String,
    pub email: String,
    pub created_at: String,
    pub is_admin: bool,
    pub has_password: bool,
    pub passkey_count: usize,
    #[serde(flatten)]
    pub data_summary: storage::UserDataSummary,
}

#[derive(Deserialize)]
pub struct ResetPasswordPayload {
    pub password: String,
}

pub async fn admin_list_users(user: CurrentUser) -> ApiResult<Json<Vec<AdminUserDto>>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let users = blocking(storage::list_users).await?;
    let admin_id = blocking(admin_user_id).await?;
    let mut dtos = Vec::with_capacity(users.len());
    for u in users {
        let uid = u.id.clone();
        let uid2 = u.id.clone();
        let passkey_count = blocking(move || storage::find_passkeys_by_user_id(&uid).len()).await?;
        let data_summary = blocking(move || storage::get_user_data_summary(&uid2)).await?;
        let is_admin = u.is_admin || admin_id.as_deref() == Some(&u.id);
        dtos.push(AdminUserDto {
            id: u.id,
            email: u.email,
            created_at: u.created_at,
            is_admin,
            has_password: !u.password_hash.is_empty(),
            passkey_count,
            data_summary,
        });
    }
    Ok(Json(dtos))
}

pub async fn admin_delete_user(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    if user.id == id {
        return Err(ApiError::BadRequest(
            "Cannot delete your own administrator account.".into(),
        ));
    }
    let target_id = id.clone();
    blocking(move || {
        storage::revoke_all_user_sessions(&target_id);
        storage::delete_user(&target_id)
    })
    .await?
    .map_err(|e| ApiError::Internal(format!("Failed to delete user: {e}")))?;
    record_audit(&user, "user.delete", format!("Deleted user {id}")).await;
    Ok(Json(serde_json::json!({ "success": true })))
}

pub async fn admin_reset_password(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(payload): Json<ResetPasswordPayload>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    if payload.password.trim().len() < 8 {
        return Err(ApiError::BadRequest(
            "Password must be at least 8 characters long.".into(),
        ));
    }
    let target_id = id.clone();
    let target_user = blocking(move || storage::find_user_by_id(&target_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if target_user.password_hash.is_empty() {
        return Err(ApiError::BadRequest(
            "Cannot reset password for users who registered via external authentication (OAuth/OIDC).".into()
        ));
    }
    let hashed = bcrypt::hash(&payload.password, bcrypt::DEFAULT_COST)
        .map_err(|e| ApiError::Internal(format!("Failed to hash password: {e}")))?;
    let target_id2 = id.clone();
    blocking(move || {
        storage::update_user_password(&target_id2, &hashed)?;
        storage::revoke_all_user_sessions(&target_id2);
        Ok::<(), std::io::Error>(())
    })
    .await?
    .map_err(|e| ApiError::Internal(format!("Failed to update password: {e}")))?;
    record_audit(
        &user,
        "user.password_reset",
        format!("Reset password for user {} ({})", target_user.email, id),
    )
    .await;
    Ok(Json(serde_json::json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// REST favorite toggle
// ---------------------------------------------------------------------------

pub async fn get_image_thumbnail(Path(filename): Path<String>) -> ApiResult<Response> {
    let fname = filename.clone();
    let bytes = blocking(move || storage::generate_or_get_thumbnail(&fname))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidInput => ApiError::BadRequest(e.to_string()),
            std::io::ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Internal(format!("Failed to generate thumbnail: {e}")),
        })?;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/webp")
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .body(axum::body::Body::from(bytes))
        .map_err(|e| ApiError::Internal(format!("Failed to build thumbnail response: {e}")))
}

pub async fn toggle_recipe_favorite_api(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if id.trim().is_empty() || id.len() > MAX_ID_LEN {
        return Err(ApiError::BadRequest("Invalid recipe ID.".into()));
    }
    let _ = load_viewable_recipe(&user, &id).await?;
    let uid = user.id.clone();
    let rid = id.clone();
    let is_fav = blocking(move || storage::toggle_recipe_favorite(&uid, &rid))
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to toggle favorite: {e}")))?;
    Ok(Json(serde_json::json!({ "id": id, "favorite": is_fav })))
}

// ---------------------------------------------------------------------------
// Extended Admin APIs (Users, Logs, OIDC Settings, System Info, Backups/Export)
// ---------------------------------------------------------------------------

async fn record_audit(user: &CurrentUser, action: &str, details: String) {
    let actor_id = user.id.clone();
    let action = action.to_string();
    let _ = blocking(move || {
        let actor_email = storage::find_user_by_id(&actor_id).map(|u| u.email);
        let _ = storage::append_audit_log(
            Some(&actor_id),
            actor_email.as_deref(),
            &action,
            Some(&details),
        );
    })
    .await;
}

#[derive(Deserialize)]
pub struct UpdateJobPayload {
    pub enabled: Option<bool>,
    pub interval_hours: Option<u64>,
}

pub async fn admin_list_jobs(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let jobs = blocking(crate::jobs::list_jobs).await?;
    Ok(Json(serde_json::json!({ "jobs": jobs })))
}

pub async fn admin_update_job(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(payload): Json<UpdateJobPayload>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let job_id = id.clone();
    let updated =
        blocking(move || crate::jobs::update_job(&job_id, payload.enabled, payload.interval_hours))
            .await?
            .map_err(ApiError::BadRequest)?;
    record_audit(
        &user,
        "job.update",
        format!(
            "Updated scheduled job {}: enabled={}, interval_hours={}",
            updated.id, updated.enabled, updated.interval_hours
        ),
    )
    .await;
    Ok(Json(serde_json::json!(updated)))
}

#[derive(Deserialize, Default)]
pub struct RunJobQuery {
    pub force: Option<bool>,
}

pub async fn admin_run_job(
    user: CurrentUser,
    Path(id): Path<String>,
    Query(query): Query<RunJobQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let job_id = id.clone();
    let user_id = user.id.clone();
    let force = query.force.unwrap_or(false);
    let updated = blocking(move || {
        let actor = storage::find_user_by_id(&user_id)
            .map(|u| u.email)
            .unwrap_or(user_id);
        crate::jobs::run_job_now_with_options(&job_id, &actor, force)
    })
    .await?
    .map_err(ApiError::BadRequest)?;
    Ok(Json(serde_json::json!(updated)))
}

#[derive(Deserialize)]
pub struct JobLogsQuery {
    pub limit: Option<usize>,
}

pub async fn admin_get_job_logs(
    user: CurrentUser,
    Path(id): Path<String>,
    Query(query): Query<JobLogsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let job_id = id.clone();
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let logs = blocking(move || crate::jobs::list_job_logs(&job_id, limit))
        .await?
        .map_err(ApiError::BadRequest)?;
    Ok(Json(serde_json::json!({ "job_id": id, "logs": logs })))
}

pub async fn admin_clear_job_logs(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let job_id = id.clone();
    let removed = blocking(move || crate::jobs::clear_job_logs(&job_id))
        .await?
        .map_err(ApiError::BadRequest)?;
    record_audit(
        &user,
        "job.logs.clear",
        format!("Cleared {removed} log entries for scheduled job {id}"),
    )
    .await;
    Ok(Json(
        serde_json::json!({ "job_id": id, "removed": removed }),
    ))
}

pub async fn admin_reset_job_processed(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let job_id = id.clone();
    let cleared = blocking(move || crate::jobs::reset_job_processed(&job_id))
        .await?
        .map_err(ApiError::BadRequest)?;
    record_audit(
        &user,
        "job.queue.reset",
        format!("Reset {cleared} processed recipe entries for scheduled job {id}"),
    )
    .await;
    Ok(Json(
        serde_json::json!({ "job_id": id, "cleared": cleared }),
    ))
}

#[derive(Deserialize)]
pub struct AdminCreateUserPayload {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub is_admin: bool,
}

pub async fn admin_create_user(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<AdminCreateUserPayload>,
) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let email = payload.email.trim().to_lowercase();
    if email.is_empty() || !email.contains('@') {
        return Err(ApiError::BadRequest(
            "A valid email address is required.".into(),
        ));
    }
    if payload.password.trim().len() < 8 {
        return Err(ApiError::BadRequest(
            "Password must be at least 8 characters long.".into(),
        ));
    }
    let check_email = email.clone();
    if blocking(move || storage::find_user_by_email(&check_email))
        .await?
        .is_some()
    {
        return Err(ApiError::BadRequest(
            "A user with that email already exists.".into(),
        ));
    }
    let password_hash = bcrypt::hash(&payload.password, bcrypt::DEFAULT_COST)
        .map_err(|e| ApiError::Internal(format!("Failed to hash password: {e}")))?;
    let new_user = crate::models::User {
        id: uuid::Uuid::new_v4().to_string(),
        email: email.clone(),
        password_hash,
        created_at: String::new(),
        is_admin: payload.is_admin,
    };
    let created = new_user.clone();
    blocking(move || storage::save_user(&created))
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to create user: {e}")))?;
    crate::email::send_welcome_email_bg(&new_user.email, state.app_base);
    info!(
        "Admin {} created user {} (is_admin={})",
        user.id, new_user.email, new_user.is_admin
    );
    record_audit(
        &user,
        "user.create",
        format!(
            "Created user {} (id={}, is_admin={})",
            new_user.email, new_user.id, new_user.is_admin
        ),
    )
    .await;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "id": new_user.id,
            "email": new_user.email,
            "is_admin": new_user.is_admin,
        })),
    ))
}

#[derive(Deserialize)]
pub struct AdminUpdateRolePayload {
    pub is_admin: bool,
}

pub async fn admin_update_user_role(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(payload): Json<AdminUpdateRolePayload>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    if user.id == id && !payload.is_admin {
        return Err(ApiError::BadRequest(
            "Cannot remove administrator privileges from your own account.".into(),
        ));
    }
    let target_id = id.clone();
    let updated = blocking(move || storage::update_user_admin(&target_id, payload.is_admin))
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to update user role: {e}")))?;
    if updated == 0 {
        return Err(ApiError::NotFound);
    }
    info!(
        "Admin {} updated role for user {} -> is_admin={}",
        user.id, id, payload.is_admin
    );
    record_audit(
        &user,
        "user.role_change",
        format!(
            "Updated role for user {id} to is_admin={}",
            payload.is_admin
        ),
    )
    .await;
    Ok(Json(serde_json::json!({
        "success": true,
        "id": id,
        "is_admin": payload.is_admin,
    })))
}

#[derive(Deserialize)]
pub struct AdminLogsQuery {
    pub limit: Option<usize>,
    pub level: Option<String>,
    pub target: Option<String>,
    pub search: Option<String>,
}

pub async fn admin_get_logs(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<AdminLogsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let limit = query.limit.unwrap_or(200).clamp(1, 2000);
    let entries = state.log_buffer.get_entries(
        limit,
        query.level.as_deref(),
        query.target.as_deref(),
        query.search.as_deref(),
    );
    let total = state.log_buffer.count();
    let targets = state.log_buffer.targets();
    Ok(Json(serde_json::json!({
        "entries": entries,
        "total": total,
        "targets": targets,
    })))
}

pub async fn admin_clear_logs(
    State(state): State<AppState>,
    user: CurrentUser,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    state.log_buffer.clear();
    state.log_buffer.push(
        "INFO",
        "recipemanager::logs",
        "Application logs cleared by administrator",
    );
    record_audit(
        &user,
        "logs.clear",
        "Cleared in-memory application logs".into(),
    )
    .await;
    Ok(Json(serde_json::json!({ "success": true })))
}

#[derive(Deserialize)]
pub struct AdminAuditLogsQuery {
    pub limit: Option<usize>,
}

pub async fn admin_get_audit_logs(
    user: CurrentUser,
    Query(query): Query<AdminAuditLogsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let limit = query.limit.unwrap_or(100).clamp(1, 1000);
    let entries = blocking(move || storage::list_audit_logs(limit)).await?;
    Ok(Json(serde_json::json!({ "entries": entries })))
}

fn mask_secret(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= 8 {
        "••••••••".to_string()
    } else {
        let prefix: String = chars[..4].iter().collect();
        let suffix: String = chars[chars.len() - 4..].iter().collect();
        format!("{prefix}••••{suffix}")
    }
}

pub async fn admin_get_settings(
    State(state): State<AppState>,
    user: CurrentUser,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let eff = state.effective_oidc();
    let env_fallback = state.oidc.as_ref();
    let db_enabled = storage::get_setting("oidc_enabled");
    let enabled = match db_enabled.as_deref() {
        Some("true") | Some("1") => true,
        Some("false") | Some("0") => false,
        _ => eff.is_some(),
    };
    let secret = storage::get_setting("oidc_client_secret")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            env_fallback
                .map(|e| e.client_secret.clone())
                .filter(|s| !s.is_empty())
        });
    let oidc_secret_configured = secret.is_some();
    let oidc_secret_masked = secret.as_deref().map(mask_secret);

    let get_val = |key: &str, fallback: Option<&str>| -> String {
        storage::get_setting(key)
            .filter(|s| !s.is_empty())
            .or_else(|| fallback.map(|s| s.to_string()))
            .unwrap_or_default()
    };

    let gemini_env = std::env::var("GEMINI_API_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let gemini_key = storage::get_setting("gemini_api_key")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| gemini_env.clone());

    let smtp_env_host = std::env::var("SMTP_HOST")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let smtp_env_port = std::env::var("SMTP_PORT")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let smtp_env_user = std::env::var("SMTP_USER")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let smtp_env_password = std::env::var("SMTP_PASSWORD")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let smtp_env_from_email = std::env::var("SMTP_FROM_EMAIL")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let smtp_env_from_name = std::env::var("SMTP_FROM_NAME")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let smtp_password = storage::get_setting("smtp_password")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| smtp_env_password.clone());
    let smtp_db_enabled = storage::get_setting("smtp_enabled");
    let smtp_enabled = match smtp_db_enabled.as_deref() {
        Some("true") | Some("1") => true,
        Some("false") | Some("0") => false,
        _ => smtp_env_host.is_some(),
    };

    Ok(Json(serde_json::json!({
        "oidc_enabled": enabled,
        "oidc_provider_name": get_val("oidc_provider_name", env_fallback.map(|e| e.provider_name.as_str())),
        "oidc_issuer_url": get_val("oidc_issuer_url", env_fallback.and_then(|e| e.issuer_url.as_deref())),
        "oidc_client_id": get_val("oidc_client_id", env_fallback.map(|e| e.client_id.as_str())),
        "oidc_client_secret_configured": oidc_secret_configured,
        "oidc_client_secret_masked": oidc_secret_masked,
        "oidc_redirect_uri": get_val("oidc_redirect_uri", env_fallback.map(|e| e.redirect_uri.as_str())),
        "oidc_scopes": get_val("oidc_scopes", env_fallback.map(|e| e.scopes.as_str()).or(Some("openid email profile"))),
        "oidc_admin_group": get_val("oidc_admin_group", env_fallback.map(|e| e.admin_group.as_str()).or(Some("admins"))),
        "oidc_auth_url": get_val("oidc_auth_url", env_fallback.and_then(|e| e.auth_url.as_deref())),
        "oidc_token_url": get_val("oidc_token_url", env_fallback.and_then(|e| e.token_url.as_deref())),
        "oidc_userinfo_url": get_val("oidc_userinfo_url", env_fallback.and_then(|e| e.userinfo_url.as_deref())),
        "oidc_env_configured": env_fallback.is_some(),
        "google_auth_enabled": state.google_oauth.is_some(),
        "mcp_endpoint": format!("{}/mcp", state.app_base.trim_end_matches('/')),
        "gemini_api_key_configured": gemini_key.is_some(),
        "gemini_api_key_masked": gemini_key.as_deref().map(mask_secret),
        "gemini_env_configured": gemini_env.is_some(),
        "smtp_enabled": smtp_enabled,
        "smtp_host": get_val("smtp_host", smtp_env_host.as_deref()),
        "smtp_port": get_val("smtp_port", smtp_env_port.as_deref().or(Some("587"))),
        "smtp_user": get_val("smtp_user", smtp_env_user.as_deref()),
        "smtp_password_configured": smtp_password.is_some(),
        "smtp_password_masked": smtp_password.as_deref().map(mask_secret),
        "smtp_from_email": get_val("smtp_from_email", smtp_env_from_email.as_deref()),
        "smtp_from_name": get_val("smtp_from_name", smtp_env_from_name.as_deref().or(Some("RustRecipes"))),
        "smtp_tls": get_val("smtp_tls", Some("starttls")),
        "smtp_env_configured": smtp_env_host.is_some(),
        "gemini_model": get_val("gemini_model", Some("gemini-flash-latest")),
        "gemini_nutrition_model": get_val("gemini_nutrition_model", Some("gemini-flash-lite-latest")),
        "allow_registration": storage::get_setting("allow_registration").as_deref() != Some("false"),
        "allowed_signup_domains": get_val("allowed_signup_domains", None),
        "require_login": storage::get_setting("require_login").as_deref() == Some("true"),
        "share_default_expiry_days": storage::get_setting("share_default_expiry_days").and_then(|v| v.parse::<u64>().ok()).unwrap_or(7),
        "session_lifetime_days": storage::get_setting("session_lifetime_days").and_then(|v| v.parse::<u64>().ok()).unwrap_or(30),
        "rate_limit_auth_per_min": storage::get_setting("rate_limit_auth_per_min").and_then(|v| v.parse::<u64>().ok()).unwrap_or(30),
        "rate_limit_api_per_min": storage::get_setting("rate_limit_api_per_min").and_then(|v| v.parse::<u64>().ok()).unwrap_or(120),
        "rate_limit_mcp_per_min": storage::get_setting("rate_limit_mcp_per_min").and_then(|v| v.parse::<u64>().ok()).unwrap_or(60),
        "site_title": get_val("site_title", Some("RustRecipes")),
        "site_logo_url": get_val("site_logo_url", None),
        "site_accent_color": get_val("site_accent_color", Some("amber")),
        "job_sqlite_backup_retention": storage::get_setting("job_sqlite_backup_retention").and_then(|v| v.parse::<u64>().ok()).unwrap_or(7),
        "runtime_log_level": get_val("runtime_log_level", Some("INFO")),
        "google_client_id": get_val("google_client_id", state.google_oauth.as_ref().map(|g| g.client_id.as_str())),
        "google_client_secret_configured": storage::get_setting("google_client_secret").filter(|s| !s.trim().is_empty()).is_some() || state.google_oauth.as_ref().is_some_and(|g| !g.client_secret.is_empty()),
        "google_client_secret_masked": storage::get_setting("google_client_secret").filter(|s| !s.trim().is_empty()).or_else(|| state.google_oauth.as_ref().map(|g| g.client_secret.clone()).filter(|s| !s.is_empty())).as_deref().map(mask_secret),
        "google_redirect_uri": get_val("google_redirect_uri", state.google_oauth.as_ref().map(|g| g.redirect_uri.as_str())),
        "google_env_configured": state.google_oauth.is_some(),
        "sso_only_mode": storage::get_setting("sso_only_mode").as_deref() == Some("true"),
        "welcome_email_enabled": storage::get_setting("welcome_email_enabled").as_deref() != Some("false"),
        "max_upload_size_mb": storage::get_setting("max_upload_size_mb").and_then(|v| v.parse::<u64>().ok()).unwrap_or(20),
        "thumbnail_width_px": storage::get_setting("thumbnail_width_px").and_then(|v| v.parse::<u64>().ok()).unwrap_or(480),
        "thumbnail_quality": storage::get_setting("thumbnail_quality").and_then(|v| v.parse::<u64>().ok()).unwrap_or(80),
        "maintenance_banner": get_val("maintenance_banner", None),
        "cors_allowed_origins": get_val("cors_allowed_origins", None),
    })))
}

#[derive(Deserialize)]
pub struct AdminUpdateSettingsPayload {
    pub oidc_enabled: Option<bool>,
    pub oidc_provider_name: Option<String>,
    pub oidc_issuer_url: Option<String>,
    pub oidc_client_id: Option<String>,
    pub oidc_client_secret: Option<String>,
    pub oidc_redirect_uri: Option<String>,
    pub oidc_scopes: Option<String>,
    pub oidc_admin_group: Option<String>,
    pub oidc_auth_url: Option<String>,
    pub oidc_token_url: Option<String>,
    pub oidc_userinfo_url: Option<String>,
    pub gemini_api_key: Option<String>,
    pub gemini_model: Option<String>,
    pub gemini_nutrition_model: Option<String>,
    pub smtp_enabled: Option<bool>,
    pub smtp_host: Option<String>,
    pub smtp_port: Option<String>,
    pub smtp_user: Option<String>,
    pub smtp_password: Option<String>,
    pub smtp_from_email: Option<String>,
    pub smtp_from_name: Option<String>,
    pub smtp_tls: Option<String>,
    pub allow_registration: Option<bool>,
    pub allowed_signup_domains: Option<String>,
    pub require_login: Option<bool>,
    pub share_default_expiry_days: Option<u64>,
    pub session_lifetime_days: Option<u64>,
    pub rate_limit_auth_per_min: Option<u64>,
    pub rate_limit_api_per_min: Option<u64>,
    pub rate_limit_mcp_per_min: Option<u64>,
    pub site_title: Option<String>,
    pub site_logo_url: Option<String>,
    pub site_accent_color: Option<String>,
    pub job_sqlite_backup_retention: Option<u64>,
    pub runtime_log_level: Option<String>,
    pub google_client_id: Option<String>,
    pub google_client_secret: Option<String>,
    pub google_redirect_uri: Option<String>,
    pub sso_only_mode: Option<bool>,
    pub welcome_email_enabled: Option<bool>,
    pub max_upload_size_mb: Option<u64>,
    pub thumbnail_width_px: Option<u64>,
    pub thumbnail_quality: Option<u64>,
    pub maintenance_banner: Option<String>,
    pub cors_allowed_origins: Option<String>,
}

pub async fn admin_update_settings(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<AdminUpdateSettingsPayload>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }

    let save_opt = |key: &str, val: Option<String>| -> ApiResult<()> {
        if let Some(v) = val {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                storage::delete_setting(key).map_err(|e| {
                    ApiError::Internal(format!("Failed to clear setting {key}: {e}"))
                })?;
            } else {
                storage::set_setting(key, trimmed).map_err(|e| {
                    ApiError::Internal(format!("Failed to save setting {key}: {e}"))
                })?;
            }
        }
        Ok(())
    };

    if let Some(enabled) = payload.oidc_enabled {
        storage::set_setting("oidc_enabled", if enabled { "true" } else { "false" })
            .map_err(|e| ApiError::Internal(format!("Failed to save oidc_enabled: {e}")))?;
    }
    save_opt("oidc_provider_name", payload.oidc_provider_name)?;
    save_opt("oidc_issuer_url", payload.oidc_issuer_url)?;
    save_opt("oidc_client_id", payload.oidc_client_id)?;
    // Only overwrite secret if non-empty (so blank leaves existing secret intact)
    if let Some(secret) = payload.oidc_client_secret {
        let trimmed = secret.trim();
        if !trimmed.is_empty() && !trimmed.contains("••••") {
            storage::set_setting("oidc_client_secret", trimmed).map_err(|e| {
                ApiError::Internal(format!("Failed to save oidc_client_secret: {e}"))
            })?;
        }
    }
    save_opt("oidc_redirect_uri", payload.oidc_redirect_uri)?;
    save_opt("oidc_scopes", payload.oidc_scopes)?;
    save_opt("oidc_admin_group", payload.oidc_admin_group)?;
    save_opt("oidc_auth_url", payload.oidc_auth_url)?;
    save_opt("oidc_token_url", payload.oidc_token_url)?;
    save_opt("oidc_userinfo_url", payload.oidc_userinfo_url)?;

    if let Some(key) = payload.gemini_api_key {
        let trimmed = key.trim();
        if !trimmed.is_empty() && !trimmed.contains("••••") {
            storage::set_setting("gemini_api_key", trimmed)
                .map_err(|e| ApiError::Internal(format!("Failed to save gemini_api_key: {e}")))?;
        }
    }

    if let Some(enabled) = payload.smtp_enabled {
        storage::set_setting("smtp_enabled", if enabled { "true" } else { "false" })
            .map_err(|e| ApiError::Internal(format!("Failed to save smtp_enabled: {e}")))?;
    }
    save_opt("smtp_host", payload.smtp_host)?;
    save_opt("smtp_port", payload.smtp_port)?;
    save_opt("smtp_user", payload.smtp_user)?;
    if let Some(pw) = payload.smtp_password {
        let trimmed = pw.trim();
        if !trimmed.is_empty() && !trimmed.contains("••••") {
            storage::set_setting("smtp_password", trimmed)
                .map_err(|e| ApiError::Internal(format!("Failed to save smtp_password: {e}")))?;
        }
    }
    save_opt("smtp_from_email", payload.smtp_from_email)?;
    save_opt("smtp_from_name", payload.smtp_from_name)?;
    if let Some(tls) = payload.smtp_tls {
        let norm = match tls.trim().to_lowercase().as_str() {
            "tls" | "ssl" => "tls",
            "none" | "plain" => "none",
            _ => "starttls",
        };
        storage::set_setting("smtp_tls", norm)
            .map_err(|e| ApiError::Internal(format!("Failed to save smtp_tls: {e}")))?;
    }

    save_opt("gemini_model", payload.gemini_model)?;
    save_opt("gemini_nutrition_model", payload.gemini_nutrition_model)?;
    if let Some(v) = payload.allow_registration {
        let _ = storage::set_setting("allow_registration", if v { "true" } else { "false" });
    }
    save_opt("allowed_signup_domains", payload.allowed_signup_domains)?;
    if let Some(v) = payload.require_login {
        let _ = storage::set_setting("require_login", if v { "true" } else { "false" });
    }
    if let Some(v) = payload.share_default_expiry_days {
        let _ = storage::set_setting("share_default_expiry_days", &v.clamp(1, 365).to_string());
    }
    if let Some(v) = payload.session_lifetime_days {
        let _ = storage::set_setting("session_lifetime_days", &v.clamp(1, 365).to_string());
    }
    if let Some(v) = payload.rate_limit_auth_per_min {
        let _ = storage::set_setting("rate_limit_auth_per_min", &v.clamp(5, 1000).to_string());
    }
    if let Some(v) = payload.rate_limit_api_per_min {
        let _ = storage::set_setting("rate_limit_api_per_min", &v.clamp(10, 5000).to_string());
    }
    if let Some(v) = payload.rate_limit_mcp_per_min {
        let _ = storage::set_setting("rate_limit_mcp_per_min", &v.clamp(5, 2000).to_string());
    }
    save_opt("site_title", payload.site_title)?;
    save_opt("site_logo_url", payload.site_logo_url)?;
    save_opt("site_accent_color", payload.site_accent_color)?;
    if let Some(v) = payload.job_sqlite_backup_retention {
        let _ = storage::set_setting("job_sqlite_backup_retention", &v.clamp(1, 100).to_string());
    }
    if let Some(lvl) = payload.runtime_log_level {
        let norm = match lvl.trim().to_uppercase().as_str() {
            "ERROR" => "ERROR",
            "WARN" => "WARN",
            "DEBUG" => "DEBUG",
            "TRACE" => "TRACE",
            _ => "INFO",
        };
        let _ = storage::set_setting("runtime_log_level", norm);
        crate::set_runtime_log_level(norm);
    }
    if let Some(v) = payload.sso_only_mode {
        let _ = storage::set_setting("sso_only_mode", if v { "true" } else { "false" });
    }
    if let Some(v) = payload.welcome_email_enabled {
        let _ = storage::set_setting("welcome_email_enabled", if v { "true" } else { "false" });
    }
    if let Some(v) = payload.max_upload_size_mb {
        let _ = storage::set_setting("max_upload_size_mb", &v.clamp(1, 200).to_string());
    }
    if let Some(v) = payload.thumbnail_width_px {
        let _ = storage::set_setting("thumbnail_width_px", &v.clamp(160, 1600).to_string());
    }
    if let Some(v) = payload.thumbnail_quality {
        let _ = storage::set_setting("thumbnail_quality", &v.clamp(30, 100).to_string());
    }
    save_opt("maintenance_banner", payload.maintenance_banner)?;
    save_opt("cors_allowed_origins", payload.cors_allowed_origins)?;
    save_opt("google_client_id", payload.google_client_id)?;
    if let Some(secret) = payload.google_client_secret {
        let trimmed = secret.trim();
        if !trimmed.is_empty() && !trimmed.contains("••••") {
            storage::set_setting("google_client_secret", trimmed).map_err(|e| {
                ApiError::Internal(format!("Failed to save google_client_secret: {e}"))
            })?;
        }
    }
    save_opt("google_redirect_uri", payload.google_redirect_uri)?;

    info!(
        "Admin {} updated OIDC/system settings",
        user_log_label(&user.id)
    );
    record_audit(
        &user,
        "settings.oidc_update",
        "Updated OIDC/system settings".into(),
    )
    .await;
    admin_get_settings(State(state), user).await
}

#[derive(Deserialize, Default)]
pub struct TestSmtpPayload {
    pub to_email: Option<String>,
}

pub async fn admin_test_smtp(
    user: CurrentUser,
    payload: Option<Json<TestSmtpPayload>>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let to_email = match payload
        .and_then(|p| p.0.to_email)
        .filter(|s| !s.trim().is_empty())
    {
        Some(e) => e,
        None => {
            let uid = user.id.clone();
            blocking(move || storage::find_user_by_id(&uid).map(|u| u.email))
                .await?
                .unwrap_or_default()
        }
    };
    match crate::email::send_test_email(&to_email).await {
        Ok(()) => {
            record_audit(
                &user,
                "settings.smtp_test",
                format!("Sent test email to {to_email}"),
            )
            .await;
            Ok(Json(serde_json::json!({
                "ok": true,
                "message": format!("Test email sent to {to_email}"),
            })))
        }
        Err(msg) => Ok(Json(serde_json::json!({
            "ok": false,
            "error": msg,
        }))),
    }
}

pub async fn admin_list_gemini_models(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    match crate::importer::list_gemini_models().await {
        Ok(models) => Ok(Json(serde_json::json!({
            "ok": true,
            "models": models,
        }))),
        Err(err) => Ok(Json(serde_json::json!({
            "ok": false,
            "error": err,
            "models": [],
        }))),
    }
}

#[derive(Deserialize, Default)]
pub struct TestGeminiPayload {
    pub model: Option<String>,
}

pub async fn admin_test_gemini(
    user: CurrentUser,
    payload: Option<Json<TestGeminiPayload>>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let model = payload.and_then(|p| p.0.model);
    match crate::importer::test_gemini_api_key(model.as_deref()).await {
        Ok(msg) => Ok(Json(serde_json::json!({
            "ok": true,
            "message": msg,
        }))),
        Err(err) => Ok(Json(serde_json::json!({
            "ok": false,
            "error": err,
        }))),
    }
}

#[derive(Deserialize)]
pub struct TestOidcPayload {
    pub issuer_url: String,
}

pub async fn admin_test_oidc_discovery(
    user: CurrentUser,
    Json(payload): Json<TestOidcPayload>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let issuer = payload.issuer_url.trim();
    if issuer.is_empty() {
        return Err(ApiError::BadRequest("Issuer URL is required.".into()));
    }
    let doc = crate::fetch_oidc_discovery(issuer)
        .await
        .map_err(ApiError::BadRequest)?;
    Ok(Json(serde_json::json!({
        "success": true,
        "authorization_endpoint": doc.authorization_endpoint,
        "token_endpoint": doc.token_endpoint,
        "userinfo_endpoint": doc.userinfo_endpoint,
    })))
}

pub async fn get_about_info(State(state): State<AppState>) -> ApiResult<Json<serde_json::Value>> {
    let stats = blocking(storage::get_system_stats).await?;
    let eff_oidc = state.effective_oidc();
    let components = serde_json::json!([
        { "name": "Axum", "version": option_env!("COMP_AXUM").unwrap_or("0.8.9"), "category": "Backend", "description": "Async HTTP web framework & REST routing" },
        { "name": "Tokio", "version": option_env!("COMP_TOKIO").unwrap_or("1.53+"), "category": "Backend", "description": "Asynchronous Rust runtime" },
        { "name": "rusqlite", "version": option_env!("COMP_RUSQLITE").unwrap_or("0.44.0"), "category": "Database", "description": "Bundled SQLite driver" },
        { "name": "SQLite", "version": stats.sqlite_version, "category": "Database", "description": "Embedded relational database engine" },
        { "name": "Askama", "version": option_env!("COMP_ASKAMA").unwrap_or("0.16.1"), "category": "Backend", "description": "Compile-time HTML template engine" },
        { "name": "reqwest", "version": option_env!("COMP_REQWEST").unwrap_or("0.13.5"), "category": "Backend", "description": "HTTP client for imports & OIDC discovery" },
        { "name": "webauthn-rs", "version": option_env!("COMP_WEBAUTHN").unwrap_or("0.5.5"), "category": "Security", "description": "WebAuthn / Passkey authentication" },
        { "name": "ammonia", "version": option_env!("COMP_AMMONIA").unwrap_or("4.2.0"), "category": "Security", "description": "HTML XSS sanitizer" },
        { "name": "zip", "version": option_env!("COMP_ZIP").unwrap_or("9.0.0"), "category": "Storage", "description": "Paprika import & recipe ZIP export" },
        { "name": "MCP Server", "version": "2025-11-25", "category": "Integration", "description": "Streamable HTTP JSON-RPC 2.0 endpoint (/mcp)" },
        { "name": "React", "version": option_env!("COMP_REACT").unwrap_or("19.3.1"), "category": "Frontend", "description": "Component-based SPA UI library" },
        { "name": "Vite", "version": option_env!("COMP_VITE").unwrap_or("8.4.4"), "category": "Frontend", "description": "Frontend build tool & bundler" },
        { "name": "TypeScript", "version": option_env!("COMP_TYPESCRIPT").unwrap_or("7.0.2"), "category": "Frontend", "description": "Typed JavaScript superset" },
        { "name": "Chart.js", "version": option_env!("COMP_CHARTJS").unwrap_or("4.6.1"), "category": "Frontend", "description": "Combustion probe temperature charts" },
        { "name": "Lucide Icons", "version": option_env!("COMP_LUCIDE").unwrap_or("1.63.0"), "category": "Frontend", "description": "UI icon library" }
    ]);

    Ok(Json(serde_json::json!({
        "app_name": "Recipe Manager",
        "app_version": crate::APP_VERSION,
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "sqlite_version": stats.sqlite_version,
        "oidc_enabled": eff_oidc.is_some(),
        "oidc_provider_name": eff_oidc.as_ref().map(|o| o.provider_name.clone()),
        "google_auth_enabled": state.google_oauth.is_some(),
        "mcp_enabled": true,
        "mcp_endpoint": format!("{}/mcp", state.app_base.trim_end_matches('/')),
        "components": components,
    })))
}

pub async fn admin_system_info(
    State(state): State<AppState>,
    user: CurrentUser,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let stats = blocking(storage::get_system_stats).await?;
    let eff_oidc = state.effective_oidc();
    Ok(Json(serde_json::json!({
        "app_version": crate::APP_VERSION,
        "app_base": state.app_base,
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "log_entries": state.log_buffer.count(),
        "oidc_enabled": eff_oidc.is_some(),
        "oidc_provider_name": eff_oidc.as_ref().map(|o| o.provider_name.clone()),
        "google_auth_enabled": state.google_oauth.is_some(),
        "api_token_env_enabled": state.api_token.is_some(),
        "mcp_enabled": true,
        "mcp_endpoint": format!("{}/mcp", state.app_base.trim_end_matches('/')),
        "stats": stats,
    })))
}

pub async fn admin_list_backups(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let backups = blocking(storage::list_db_backups).await?;
    Ok(Json(serde_json::json!({ "backups": backups })))
}

pub async fn admin_create_backup(
    user: CurrentUser,
) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let info = blocking(storage::create_db_backup)
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to create backup: {e}")))?;
    info!(
        "Admin {} created database backup {}",
        user.id, info.filename
    );
    record_audit(
        &user,
        "backup.create",
        format!(
            "Created backup {} ({} bytes)",
            info.filename, info.size_bytes
        ),
    )
    .await;
    Ok((StatusCode::CREATED, Json(serde_json::json!(info))))
}

pub async fn admin_download_backup(
    user: CurrentUser,
    Path(filename): Path<String>,
) -> ApiResult<Response> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let fname = filename.clone();
    let path = blocking(move || storage::resolve_db_backup_path(&fname))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidInput => ApiError::BadRequest(e.to_string()),
            std::io::ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Internal(e.to_string()),
        })?;
    let bytes = std::fs::read(&path)
        .map_err(|e| ApiError::Internal(format!("Failed to read backup file: {e}")))?;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{filename}\""),
        )
        .body(axum::body::Body::from(bytes))
        .map_err(|e| ApiError::Internal(format!("Failed to build response: {e}")))
}

pub async fn admin_delete_backup(
    user: CurrentUser,
    Path(filename): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let fname = filename.clone();
    let deleted = blocking(move || storage::delete_db_backup(&fname))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidInput => ApiError::BadRequest(e.to_string()),
            _ => ApiError::Internal(e.to_string()),
        })?;
    if !deleted {
        return Err(ApiError::NotFound);
    }
    info!(
        "Admin {} deleted backup {}",
        user_log_label(&user.id),
        filename
    );
    record_audit(&user, "backup.delete", format!("Deleted backup {filename}")).await;
    Ok(Json(serde_json::json!({ "success": true })))
}

pub async fn admin_restore_backup(
    user: CurrentUser,
    Path(filename): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let fname = filename.clone();
    let safety_snapshot = blocking(move || storage::restore_db_backup(&fname))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidInput | std::io::ErrorKind::InvalidData => {
                ApiError::BadRequest(e.to_string())
            }
            std::io::ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Internal(format!("Failed to restore backup: {e}")),
        })?;
    info!(
        "Admin {} restored database from {} (safety snapshot: {})",
        user.id, filename, safety_snapshot.filename
    );
    record_audit(
        &user,
        "backup.restore",
        format!(
            "Restored database from {filename} (safety snapshot: {})",
            safety_snapshot.filename
        ),
    )
    .await;
    Ok(Json(serde_json::json!({
        "success": true,
        "restored_from": filename,
        "safety_snapshot": safety_snapshot.filename,
    })))
}

pub async fn admin_export_all_recipes(user: CurrentUser) -> ApiResult<Response> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let zip_bytes = blocking(storage::export_all_recipes_zip)
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to export recipes ZIP: {e}")))?;
    info!(
        "Admin {} exported all recipes archive ({} bytes)",
        user.id,
        zip_bytes.len()
    );
    record_audit(
        &user,
        "recipes.export_zip",
        format!("Exported all recipes ZIP ({} bytes)", zip_bytes.len()),
    )
    .await;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"recipemanager-all-recipes.zip\"",
        )
        .body(axum::body::Body::from(zip_bytes))
        .map_err(|e| ApiError::Internal(format!("Failed to build response: {e}")))
}

pub async fn admin_import_all_recipes(
    user: CurrentUser,
    mut multipart: Multipart,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let mut zip_bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::BadRequest(format!("Invalid multipart upload: {e}")))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "file" || zip_bytes.is_none() {
            let bytes = field
                .bytes()
                .await
                .map_err(|e| ApiError::BadRequest(format!("Failed to read uploaded file: {e}")))?;
            if !bytes.is_empty() {
                zip_bytes = Some(bytes.to_vec());
                if name == "file" {
                    break;
                }
            }
        }
    }
    let data = zip_bytes.ok_or_else(|| {
        ApiError::BadRequest("No ZIP file uploaded (expected field 'file').".into())
    })?;
    let owner_id = user.id.clone();
    let summary = blocking(move || storage::import_all_recipes_zip(&data, &owner_id))
        .await?
        .map_err(|e| ApiError::BadRequest(format!("Failed to import recipes ZIP: {e}")))?;
    info!(
        "Admin {} imported recipes ZIP (imported={}, updated={}, failed={})",
        user.id, summary.imported, summary.updated, summary.failed
    );
    record_audit(
        &user,
        "recipes.import_zip",
        format!(
            "Imported recipes ZIP (imported={}, updated={}, failed={})",
            summary.imported, summary.updated, summary.failed
        ),
    )
    .await;
    Ok(Json(serde_json::json!({
        "success": true,
        "imported": summary.imported,
        "updated": summary.updated,
        "failed": summary.failed,
        "errors": summary.errors,
    })))
}

// ---------------------------------------------------------------------------
// #1 Connected OAuth Apps Manager
// ---------------------------------------------------------------------------

async fn admin_list_oauth_clients(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let clients = blocking(storage::list_oauth_clients_with_counts).await?;
    Ok(Json(serde_json::json!({ "clients": clients })))
}

async fn admin_revoke_oauth_client(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let cid = id.clone();
    let deleted = blocking(move || storage::revoke_oauth_client(&cid))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to revoke oauth client: {e}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    let _ = storage::append_audit_log(
        Some(&user.id),
        None,
        "oauth.client.revoke",
        Some(&format!("Revoked OAuth client {id}")),
    );
    Ok(StatusCode::NO_CONTENT)
}

async fn list_my_oauth_grants(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let grants = blocking(move || storage::list_oauth_grants_for_user(&uid)).await?;
    Ok(Json(serde_json::json!({ "grants": grants })))
}

async fn revoke_my_oauth_grant(user: CurrentUser, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let uid = user.id.clone();
    let is_admin = user.is_admin;
    let deleted = blocking(move || storage::revoke_oauth_grant(&id, &uid, is_admin))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to revoke oauth grant: {e}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    crate::email::send_security_alert_to_user_bg(
        &user.id,
        "OAuth app access revoked",
        "Access for a connected OAuth / MCP application was revoked.",
    );
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// #9 Persistent MCP Activity Feed
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct McpActivityQuery {
    limit: Option<usize>,
    event_type: Option<String>,
    q: Option<String>,
}

async fn admin_get_mcp_activity(
    user: CurrentUser,
    Query(query): Query<McpActivityQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if !user.is_admin {
        return Err(ApiError::Forbidden);
    }
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let event_type = query.event_type;
    let search = query.q;
    let entries = blocking(move || {
        storage::list_mcp_activity(limit, event_type.as_deref(), search.as_deref())
    })
    .await?;
    Ok(Json(serde_json::json!({
        "entries": entries,
        "count": entries.len()
    })))
}

// ---------------------------------------------------------------------------
// #3 Recipe Sharing Links (Private Read-Only Share Tokens)
// ---------------------------------------------------------------------------

#[derive(Deserialize, Default)]
struct CreateShareRequest {
    ttl_days: Option<i64>,
}

async fn create_recipe_share_api(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<String>,
    payload: Option<Json<CreateShareRequest>>,
) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    let lookup_id = id.clone();
    let recipe = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&recipe) {
        return Err(ApiError::Forbidden);
    }
    let default_ttl = storage::get_setting("share_default_expiry_days")
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|&d| d > 0)
        .unwrap_or(7);
    let ttl_days = payload.and_then(|p| p.0.ttl_days).or(Some(default_ttl));
    let rid = id.clone();
    let uid = user.id.clone();
    let (info, token) = blocking(move || storage::create_recipe_share(&rid, &uid, ttl_days))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to create share link: {e}")))?;
    let share_path = format!("{}/share/{}", state.app_base.trim_end_matches('/'), token);
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "share": info,
            "token": token,
            "url": share_path
        })),
    ))
}

async fn list_recipe_shares_api(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let lookup_id = id.clone();
    let recipe = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&recipe) {
        return Err(ApiError::Forbidden);
    }
    let shares = blocking(move || storage::list_recipe_shares(&id)).await?;
    Ok(Json(serde_json::json!({ "shares": shares })))
}

async fn delete_recipe_share_api(
    user: CurrentUser,
    Path((id, share_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let lookup_id = id.clone();
    let recipe = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&recipe) {
        return Err(ApiError::Forbidden);
    }
    let deleted = blocking(move || storage::delete_recipe_share(&share_id, &id))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to delete share: {e}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn get_shared_recipe_api(Path(token): Path<String>) -> ApiResult<Json<Recipe>> {
    let recipe_id = blocking(move || storage::resolve_recipe_share_token(&token))
        .await?
        .ok_or(ApiError::NotFound)?;
    let recipe = blocking(move || storage::read_recipe(&recipe_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    Ok(Json(recipe))
}

// ---------------------------------------------------------------------------
// Direct Recipe Sharing Between Registered Users
// ---------------------------------------------------------------------------

async fn list_user_directory_api(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    let me = user.id;
    let users = blocking(move || {
        storage::list_users()
            .into_iter()
            .filter(|u| u.id != me)
            .map(|u| serde_json::json!({ "id": u.id, "email": u.email }))
            .collect::<Vec<_>>()
    })
    .await?;
    Ok(Json(serde_json::json!({ "users": users })))
}

async fn list_recipe_user_shares_api(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let lookup_id = id.clone();
    let recipe = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&recipe) {
        return Err(ApiError::Forbidden);
    }
    let shares = blocking(move || storage::list_recipe_user_shares(&id)).await?;
    Ok(Json(serde_json::json!({ "shares": shares })))
}

#[derive(Deserialize, Default)]
struct CreateUserShareRequest {
    user_id: Option<String>,
    email: Option<String>,
    share_with_household: Option<bool>,
}

async fn create_recipe_user_share_api(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(payload): Json<CreateUserShareRequest>,
) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    let lookup_id = id.clone();
    let recipe = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&recipe) {
        return Err(ApiError::Forbidden);
    }

    let actor_id = user.id.clone();
    let rid = id.clone();
    let updated_shares = blocking(
        move || -> Result<Vec<storage::RecipeUserShareInfo>, ApiError> {
            let mut target_ids: Vec<String> = Vec::new();
            if payload.share_with_household == Some(true)
                && let Some(hh) = storage::get_user_household(&actor_id)
            {
                for m in hh.members {
                    if m.user_id != actor_id {
                        target_ids.push(m.user_id);
                    }
                }
            }
            if let Some(uid) = payload.user_id.filter(|s| !s.trim().is_empty()) {
                let trimmed = uid.trim();
                if storage::find_user_by_id(trimmed).is_some() && trimmed != actor_id {
                    target_ids.push(trimmed.to_string());
                } else {
                    return Err(ApiError::NotFound);
                }
            }
            if let Some(email) = payload.email.filter(|s| !s.trim().is_empty()) {
                let trimmed = email.trim();
                if let Some(target) = storage::find_user_by_email(trimmed) {
                    if target.id != actor_id {
                        target_ids.push(target.id);
                    }
                } else {
                    return Err(ApiError::NotFound);
                }
            }
            if target_ids.is_empty() {
                return Err(bad_request(
                    "Provide a user_id, email, or household member to share with",
                ));
            }
            target_ids.sort();
            target_ids.dedup();
            for tid in target_ids {
                storage::share_recipe_with_user(&rid, &tid, &actor_id)
                    .map_err(|e| ApiError::Internal(format!("failed to share recipe: {e}")))?;
            }
            Ok(storage::list_recipe_user_shares(&rid))
        },
    )
    .await??;

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({ "shares": updated_shares })),
    ))
}

async fn delete_recipe_user_share_api(
    user: CurrentUser,
    Path((id, target_user_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let lookup_id = id.clone();
    let recipe = blocking(move || storage::read_recipe(&lookup_id))
        .await?
        .ok_or(ApiError::NotFound)?;
    if !user.can_modify(&recipe) && user.id != target_user_id {
        return Err(ApiError::Forbidden);
    }
    let deleted = blocking(move || storage::unshare_recipe_with_user(&id, &target_user_id))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to unshare recipe: {e}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// #4 Cooking History & Personal Ratings ("Made It" Log)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct AddCookLogRequest {
    rating: Option<i32>,
    note: Option<String>,
    #[serde(default)]
    combustion_csv: Option<String>,
    #[serde(default)]
    cook_duration_sec: Option<i64>,
    #[serde(default)]
    rest_duration_sec: Option<i64>,
    #[serde(default)]
    pull_temp_c: Option<f64>,
    #[serde(default)]
    peak_temp_c: Option<f64>,
    #[serde(default)]
    carryover_c: Option<f64>,
    #[serde(default)]
    cook_source: Option<String>,
    #[serde(default)]
    cook_temp_c: Option<f64>,
    #[serde(default)]
    outcome: Option<String>,
    #[serde(default)]
    cut_weight: Option<String>,
    #[serde(default)]
    fuel_setup: Option<String>,
    #[serde(default)]
    cook_photo: Option<String>,
}

#[derive(Deserialize)]
struct RecentCookLogQuery {
    limit: Option<usize>,
}

async fn list_recent_cook_logs_api(
    user: CurrentUser,
    Query(query): Query<RecentCookLogQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let limit = query.limit.unwrap_or(30).clamp(1, 100);
    let entries = blocking(move || storage::list_recent_cook_logs(&uid, limit)).await?;
    Ok(Json(serde_json::json!({ "entries": entries })))
}

async fn get_cook_stats_api(user: CurrentUser) -> ApiResult<Json<storage::UserCookStats>> {
    let uid = user.id.clone();
    let stats = blocking(move || storage::get_user_cook_stats(&uid)).await?;
    Ok(Json(stats))
}

async fn list_cook_log_api(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let _ = load_viewable_recipe(&user, &id).await?;
    let uid = user.id.clone();
    let entries = blocking(move || storage::list_cook_logs(&id, &uid)).await?;
    Ok(Json(serde_json::json!({ "entries": entries })))
}

#[derive(Deserialize)]
struct CombustionLiveQuery {
    since: Option<u64>,
    wait: Option<u64>,
    probe_id: Option<String>,
    after_ts: Option<f64>,
}

async fn get_combustion_live_api(
    user: CurrentUser,
    Query(query): Query<CombustionLiveQuery>,
) -> ApiResult<Json<crate::live_probe::LiveProbeStateResponse>> {
    let scope = storage::resolve_household_scope(&user.id);
    let hub = crate::live_probe::LiveProbeHub::global();
    if let (Some(since), Some(wait)) = (query.since, query.wait)
        && wait > 0
    {
        return Ok(Json(
            hub.wait_for_update(
                &scope,
                since,
                wait,
                query.probe_id.as_deref(),
                query.after_ts,
            )
            .await,
        ));
    }
    Ok(Json(hub.snapshot_since(
        &scope,
        query.probe_id.as_deref(),
        query.after_ts,
    )))
}

async fn ingest_combustion_live_api(
    user: CurrentUser,
    Json(payload): Json<crate::live_probe::LiveProbeIngestRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let scope = storage::resolve_household_scope(&user.id);
    let hub = crate::live_probe::LiveProbeHub::global();
    let probe_id = payload
        .probe_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default")
        .to_string();

    if let Some(action) = payload.action.as_deref().map(str::trim) {
        if action.eq_ignore_ascii_case("clear") {
            let seq = hub.clear(&scope, &probe_id);
            return Ok(Json(
                serde_json::json!({ "ok": true, "seq": seq, "action": "clear" }),
            ));
        }
        if action.eq_ignore_ascii_case("archive") {
            let recipe_id = payload
                .recipe_id
                .clone()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "unassigned".to_string());
            if recipe_id != "unassigned" {
                let _ = load_viewable_recipe(&user, &recipe_id).await?;
            }
            let snap = hub
                .take_for_archive(&scope, &probe_id)
                .ok_or(ApiError::NotFound)?;
            let csv = crate::live_probe::readings_to_csv(&snap.readings);
            let filename = format!("combustion-live-{}.csv", uuid::Uuid::new_v4());
            let uploads_dir = std::path::Path::new("data/uploads");
            let _ = std::fs::create_dir_all(uploads_dir);
            let dest = uploads_dir.join(&filename);
            std::fs::write(&dest, csv.as_bytes())
                .map_err(|e| ApiError::Internal(format!("failed to write CSV: {e}")))?;
            let csv_url = format!("/uploads/{filename}");
            let peak = snap
                .readings
                .iter()
                .map(|r| r.core_c)
                .fold(f64::NEG_INFINITY, f64::max);
            let peak_temp_c = if peak.is_finite() { Some(peak) } else { None };
            let cook_duration_sec =
                snap.readings
                    .last()
                    .zip(snap.readings.first())
                    .map(|(last, first)| {
                        (last.timestamp_sec - first.timestamp_sec).max(0.0).round() as i64
                    });
            let meta = storage::CookLogMeta {
                combustion_csv: Some(csv_url.clone()),
                cook_duration_sec,
                peak_temp_c,
                ..Default::default()
            };
            let uid = user.id.clone();
            let entry = blocking(move || {
                storage::add_cook_log_with_meta(&recipe_id, &uid, None, "Live probe session", &meta)
            })
            .await?
            .map_err(|e| ApiError::Internal(format!("failed to save cook log: {e}")))?;
            return Ok(Json(serde_json::json!({
                "ok": true,
                "action": "archive",
                "csv_url": csv_url,
                "cook_log": entry,
            })));
        }
    }

    if let Some(batch) = payload.readings {
        if batch.len() > 3600 {
            return Err(ApiError::BadRequest(
                "readings batch exceeds max of 3600".into(),
            ));
        }
        let cleaned: Vec<crate::live_probe::LiveProbeReading> = batch
            .into_iter()
            .filter(|r| r.core_c.is_finite() && (-40.0..=350.0).contains(&r.core_c))
            .map(|mut r| {
                r.probe_id = probe_id.clone();
                if r.recipe_id.is_none() {
                    r.recipe_id = payload.recipe_id.clone();
                }
                r.surface_c = r.surface_c.filter(|v| v.is_finite());
                r.ambient_c = r.ambient_c.filter(|v| v.is_finite());
                r.target_c = r.target_c.filter(|v| v.is_finite());
                r.prediction_setpoint_c = r.prediction_setpoint_c.filter(|v| v.is_finite());
                r
            })
            .collect();
        let count = cleaned.len();
        let seq = hub
            .push_batch(&scope, &probe_id, cleaned)
            .map_err(ApiError::BadRequest)?;
        return Ok(Json(serde_json::json!({
            "ok": true,
            "seq": seq,
            "ingested": count,
        })));
    }

    let core_c = payload
        .core_c
        .ok_or_else(|| ApiError::BadRequest("core_c is required".into()))?;
    if !core_c.is_finite() || !(-40.0..=350.0).contains(&core_c) {
        return Err(ApiError::BadRequest("core_c out of valid range".into()));
    }
    let reading = crate::live_probe::LiveProbeReading {
        probe_id,
        recipe_id: payload.recipe_id,
        core_c,
        surface_c: payload.surface_c.filter(|v| v.is_finite()),
        ambient_c: payload.ambient_c.filter(|v| v.is_finite()),
        target_c: payload.target_c.filter(|v| v.is_finite()),
        battery_ok: payload.battery_ok,
        prediction_seconds: payload.prediction_seconds,
        prediction_state: payload.prediction_state,
        prediction_setpoint_c: payload.prediction_setpoint_c.filter(|v| v.is_finite()),
        timestamp_sec: payload.timestamp_sec.unwrap_or(0.0).max(0.0),
    };
    let seq = hub.push(&scope, reading).map_err(ApiError::BadRequest)?;
    Ok(Json(serde_json::json!({ "ok": true, "seq": seq })))
}

async fn add_cook_log_api(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(payload): Json<AddCookLogRequest>,
) -> ApiResult<(StatusCode, Json<storage::CookLogEntry>)> {
    if id != "unassigned" {
        let _ = load_viewable_recipe(&user, &id).await?;
    }
    if let Some(ref csv_path) = payload.combustion_csv
        && !is_safe_upload_csv_path(csv_path)
    {
        return Err(bad_request(
            "'combustion_csv' must be a valid same-origin /uploads/*.csv path",
        ));
    }
    if let Some(t) = payload.cook_temp_c
        && (!t.is_finite() || !(0.0..=600.0).contains(&t))
    {
        return Err(bad_request("'cook_temp_c' must be between 0 and 600 °C"));
    }
    if let Some(d) = payload.cook_duration_sec
        && !(0..=604_800).contains(&d)
    {
        return Err(bad_request(
            "'cook_duration_sec' must be between 0 and 604800 seconds",
        ));
    }
    if let Some(ref s) = payload.cook_source
        && s.trim().chars().count() > 64
    {
        return Err(bad_request("'cook_source' must be 64 characters or fewer"));
    }
    if let Some(ref s) = payload.outcome
        && s.trim().chars().count() > 40
    {
        return Err(bad_request("'outcome' must be 40 characters or fewer"));
    }
    if let Some(ref s) = payload.cut_weight
        && s.trim().chars().count() > 48
    {
        return Err(bad_request("'cut_weight' must be 48 characters or fewer"));
    }
    if let Some(ref s) = payload.fuel_setup
        && s.trim().chars().count() > 80
    {
        return Err(bad_request("'fuel_setup' must be 80 characters or fewer"));
    }
    if let Some(ref photo_path) = payload.cook_photo
        && !is_safe_upload_image_path(photo_path)
    {
        return Err(bad_request(
            "'cook_photo' must be a valid same-origin /uploads/*.{jpg,jpeg,png,webp,gif} path",
        ));
    }
    let uid = user.id.clone();
    let note = payload.note.unwrap_or_default();
    let rating = payload.rating;
    let meta = storage::CookLogMeta {
        combustion_csv: payload.combustion_csv,
        cook_duration_sec: payload.cook_duration_sec,
        rest_duration_sec: payload.rest_duration_sec,
        pull_temp_c: payload.pull_temp_c,
        peak_temp_c: payload.peak_temp_c,
        carryover_c: payload.carryover_c,
        cook_source: payload.cook_source,
        cook_temp_c: payload.cook_temp_c,
        outcome: payload.outcome,
        cut_weight: payload.cut_weight,
        fuel_setup: payload.fuel_setup,
        cook_photo: payload.cook_photo,
    };
    let entry = blocking(move || storage::add_cook_log_with_meta(&id, &uid, rating, &note, &meta))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to add cook log: {e}")))?;
    Ok((StatusCode::CREATED, Json(entry)))
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: serde::Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    serde::Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
struct UpdateCookLogRequest {
    rating: Option<i32>,
    note: Option<String>,
    made_at: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    cook_duration_sec: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pull_temp_c: Option<Option<f64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    cook_source: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    cook_temp_c: Option<Option<f64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    outcome: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    cut_weight: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    fuel_setup: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    cook_photo: Option<Option<String>>,
}

async fn update_cook_log_api(
    user: CurrentUser,
    Path((_id, log_id)): Path<(String, String)>,
    Json(payload): Json<UpdateCookLogRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    if let Some(ts) = payload.made_at
        && ts <= 0
    {
        return Err(bad_request("'made_at' must be a positive unix timestamp"));
    }
    if let Some(Some(d)) = payload.cook_duration_sec
        && !(0..=604_800).contains(&d)
    {
        return Err(bad_request(
            "'cook_duration_sec' must be between 0 and 604800 seconds",
        ));
    }
    if let Some(Some(t)) = payload.pull_temp_c
        && (!t.is_finite() || !(0.0..=300.0).contains(&t))
    {
        return Err(bad_request("'pull_temp_c' must be between 0 and 300 °C"));
    }
    if let Some(Some(t)) = payload.cook_temp_c
        && (!t.is_finite() || !(0.0..=600.0).contains(&t))
    {
        return Err(bad_request("'cook_temp_c' must be between 0 and 600 °C"));
    }
    if let Some(Some(ref s)) = payload.cook_source
        && s.trim().chars().count() > 64
    {
        return Err(bad_request("'cook_source' must be 64 characters or fewer"));
    }
    if let Some(Some(ref s)) = payload.outcome
        && s.trim().chars().count() > 40
    {
        return Err(bad_request("'outcome' must be 40 characters or fewer"));
    }
    if let Some(Some(ref s)) = payload.cut_weight
        && s.trim().chars().count() > 48
    {
        return Err(bad_request("'cut_weight' must be 48 characters or fewer"));
    }
    if let Some(Some(ref s)) = payload.fuel_setup
        && s.trim().chars().count() > 80
    {
        return Err(bad_request("'fuel_setup' must be 80 characters or fewer"));
    }
    if let Some(Some(ref photo_path)) = payload.cook_photo
        && !is_safe_upload_image_path(photo_path)
    {
        return Err(bad_request(
            "'cook_photo' must be a valid same-origin /uploads/*.{jpg,jpeg,png,webp,gif} path",
        ));
    }
    let uid = user.id.clone();
    let patch = storage::CookLogUpdate {
        rating: payload.rating,
        note: payload.note.unwrap_or_default(),
        made_at: payload.made_at,
        cook_duration_sec: payload.cook_duration_sec,
        pull_temp_c: payload.pull_temp_c,
        cook_source: payload.cook_source,
        cook_temp_c: payload.cook_temp_c,
        outcome: payload.outcome,
        cut_weight: payload.cut_weight,
        fuel_setup: payload.fuel_setup,
        cook_photo: payload.cook_photo,
    };
    let updated = blocking(move || storage::update_cook_log(&log_id, &uid, &patch))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to update cook log: {e}")))?;
    if updated == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn delete_cook_log_api(
    user: CurrentUser,
    Path((_id, log_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let uid = user.id.clone();
    let deleted = blocking(move || storage::delete_cook_log(&log_id, &uid))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to delete cook log: {e}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// #6 Shared Household API
// ---------------------------------------------------------------------------

#[derive(Deserialize, Default)]
struct CreateHouseholdRequest {
    name: Option<String>,
}

#[derive(Deserialize)]
struct JoinHouseholdRequest {
    invite_code: String,
}

async fn get_household_api(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let (household, pending_invites) = blocking(move || {
        (
            storage::get_user_household(&uid),
            storage::list_pending_household_invites(&uid),
        )
    })
    .await?;
    Ok(Json(serde_json::json!({
        "household": household,
        "pending_invites": pending_invites,
    })))
}

async fn create_household_api(
    user: CurrentUser,
    payload: Option<Json<CreateHouseholdRequest>>,
) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    let uid = user.id.clone();
    let name = payload
        .and_then(|p| p.0.name)
        .unwrap_or_else(|| "My Household".to_string());
    let hh = blocking(move || storage::create_household(&uid, &name))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to create household: {e}")))?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({ "household": hh })),
    ))
}

async fn join_household_api(
    user: CurrentUser,
    Json(payload): Json<JoinHouseholdRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let code = payload.invite_code;
    let hh = blocking(move || storage::join_household_by_code(&uid, &code))
        .await?
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ApiError::NotFound
            } else {
                ApiError::Internal(format!("failed to join household: {e}"))
            }
        })?;
    Ok(Json(serde_json::json!({ "household": hh })))
}

async fn leave_household_api(user: CurrentUser) -> ApiResult<StatusCode> {
    let uid = user.id.clone();
    blocking(move || storage::leave_household(&uid))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to leave household: {e}")))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct AddHouseholdMemberRequest {
    email: String,
}

async fn add_household_member_api(
    user: CurrentUser,
    Json(payload): Json<AddHouseholdMemberRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let email = payload.email;
    let (hh, invite_id) = blocking(move || storage::create_household_invite_by_email(&uid, &email))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidInput => bad_request(e.to_string()),
            std::io::ErrorKind::PermissionDenied => ApiError::Forbidden,
            std::io::ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Internal(format!("failed to invite household member: {e}")),
        })?;
    Ok(Json(serde_json::json!({
        "household": hh,
        "invited": true,
        "pending_invite_id": invite_id,
    })))
}

async fn accept_household_invite_api(
    user: CurrentUser,
    Path(invite_id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let hh = blocking(move || storage::accept_household_invite(&uid, &invite_id))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Internal(format!("failed to accept household invite: {e}")),
        })?;
    Ok(Json(serde_json::json!({ "household": hh })))
}

async fn decline_household_invite_api(
    user: CurrentUser,
    Path(invite_id): Path<String>,
) -> ApiResult<StatusCode> {
    let uid = user.id.clone();
    blocking(move || storage::decline_household_invite(&uid, &invite_id))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Internal(format!("failed to decline household invite: {e}")),
        })?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_household_member_api(
    user: CurrentUser,
    Path(target_user_id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let hh = blocking(move || storage::remove_household_member(&uid, &target_user_id))
        .await?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::PermissionDenied => ApiError::Forbidden,
            std::io::ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Internal(format!("failed to remove household member: {e}")),
        })?;
    Ok(Json(serde_json::json!({ "household": hh })))
}

async fn get_user_preferences_api(user: CurrentUser) -> ApiResult<Json<storage::UserPreferences>> {
    let uid = user.id.clone();
    let prefs = blocking(move || storage::get_user_preferences(&uid)).await?;
    Ok(Json(prefs))
}

async fn save_user_preferences_api(
    user: CurrentUser,
    Json(payload): Json<storage::UserPreferences>,
) -> ApiResult<Json<storage::UserPreferences>> {
    let uid = user.id.clone();
    let prefs = blocking(move || storage::save_user_preferences(&uid, &payload))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to save preferences: {e}")))?;
    Ok(Json(prefs))
}

async fn list_linked_accounts_api(
    State(state): State<AppState>,
    user: CurrentUser,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let (accounts, has_password) = blocking(move || {
        let accounts = storage::list_linked_accounts(&uid);
        let has_pw =
            storage::find_user_by_id(&uid).is_some_and(|u| !u.password_hash.trim().is_empty());
        (accounts, has_pw)
    })
    .await?;
    let eff_oidc = state.effective_oidc();
    Ok(Json(serde_json::json!({
        "accounts": accounts,
        "has_password": has_password,
        "oidc_enabled": eff_oidc.is_some(),
        "oidc_provider_name": eff_oidc.map(|o| o.provider_name).unwrap_or_else(|| "OIDC".to_string()),
        "google_enabled": state.google_oauth.is_some(),
    })))
}

#[derive(Deserialize)]
struct ChangePasswordPayload {
    current_password: Option<String>,
    new_password: String,
}

async fn change_user_password_api(
    user: CurrentUser,
    jar: PrivateCookieJar,
    Json(payload): Json<ChangePasswordPayload>,
) -> ApiResult<Json<serde_json::Value>> {
    let new_pw = payload.new_password.trim().to_string();
    if new_pw.len() < 8 {
        return Err(bad_request(
            "New password must be at least 8 characters long.",
        ));
    }
    let uid = user.id.clone();
    let mut u = blocking(move || storage::find_user_by_id(&uid))
        .await?
        .ok_or(ApiError::NotFound)?;

    let had_password = !u.password_hash.trim().is_empty();
    if had_password {
        let cur = payload.current_password.unwrap_or_default();
        let existing_hash = u.password_hash.clone();
        let matches =
            blocking(move || bcrypt::verify(&cur, &existing_hash).unwrap_or(false)).await?;
        if !matches {
            return Err(bad_request("Current password is incorrect."));
        }
    }

    let new_hash = blocking(move || bcrypt::hash(&new_pw, bcrypt::DEFAULT_COST))
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to hash password: {e}")))?;
    u.password_hash = new_hash;
    let email = u.email.clone();
    let revoke_uid = user.id.clone();
    let keep_tok = jar.get("admin_session").map(|c| c.value().to_string());
    blocking(move || {
        storage::save_user(&u)?;
        let _ = storage::delete_other_user_sessions(&revoke_uid, keep_tok.as_deref());
        Ok::<(), std::io::Error>(())
    })
    .await?
    .map_err(|e| ApiError::Internal(format!("Failed to update password: {e}")))?;
    info!(
        "User {} {} their password",
        email,
        if had_password { "changed" } else { "set" }
    );
    record_audit(
        &user,
        "user.password_change",
        format!(
            "User {} {} local password",
            email,
            if had_password { "changed" } else { "set" }
        ),
    )
    .await;
    crate::email::send_security_alert_email_bg(
        &email,
        if had_password {
            "Password changed"
        } else {
            "Password set"
        },
        if had_password {
            "Your local account password was changed."
        } else {
            "A local password was added to your account."
        },
    );
    Ok(Json(serde_json::json!({
        "success": true,
        "has_password": true,
    })))
}

#[derive(Deserialize)]
struct MfaCodePayload {
    code: String,
}

async fn mfa_status_api(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let (enabled, remaining) = blocking(move || match storage::get_user_mfa(&uid) {
        Some(rec) => (rec.enabled, rec.recovery_codes.len()),
        None => (false, 0),
    })
    .await?;
    Ok(Json(serde_json::json!({
        "enabled": enabled,
        "recovery_codes_remaining": remaining,
    })))
}

async fn mfa_setup_api(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let email = blocking({
        let uid = uid.clone();
        move || {
            storage::find_user_by_id(&uid)
                .map(|u| u.email)
                .unwrap_or(uid)
        }
    })
    .await?;
    let issuer = storage::get_setting("site_title")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "RustRecipes".to_string());
    let secret = crate::mfa::generate_secret_base32();
    let totp = crate::mfa::build_totp(&secret, &email, &issuer).map_err(ApiError::Internal)?;
    let otpauth_url = totp.get_url();
    let qr_data_url = crate::mfa::qr_data_url(&totp).map_err(ApiError::Internal)?;
    let secret_save = secret.clone();
    blocking(move || storage::save_user_mfa_pending(&uid, &secret_save))
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to save pending MFA secret: {e}")))?;
    Ok(Json(serde_json::json!({
        "secret": secret,
        "otpauth_url": otpauth_url,
        "qr_data_url": qr_data_url,
    })))
}

async fn mfa_enable_api(
    user: CurrentUser,
    Json(payload): Json<MfaCodePayload>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let (rec, email) = blocking({
        let uid = uid.clone();
        move || {
            let rec = storage::get_user_mfa(&uid);
            let email = storage::find_user_by_id(&uid)
                .map(|u| u.email)
                .unwrap_or(uid);
            (rec, email)
        }
    })
    .await?;
    let Some(rec) = rec else {
        return Err(bad_request("Start MFA setup first."));
    };
    let Some(step) = crate::mfa::verify_totp_code_with_step(
        &rec.totp_secret,
        &email,
        &payload.code,
        rec.last_totp_step,
    ) else {
        return Err(bad_request("Invalid 6-digit authenticator code."));
    };
    let (plain, hashed) = crate::mfa::generate_recovery_codes();
    blocking(move || {
        storage::enable_user_mfa(&uid, &hashed)?;
        storage::update_user_mfa_last_step(&uid, step);
        Ok::<(), std::io::Error>(())
    })
    .await?
    .map_err(|e| ApiError::Internal(format!("Failed to enable MFA: {e}")))?;
    info!("User {} enabled TOTP MFA", email);
    crate::email::send_security_alert_email_bg(
        &email,
        "Two-factor authentication enabled",
        "TOTP multi-factor authentication (MFA) was enabled on your account.",
    );
    Ok(Json(serde_json::json!({
        "enabled": true,
        "recovery_codes": plain,
    })))
}

async fn mfa_disable_api(
    user: CurrentUser,
    Json(payload): Json<MfaCodePayload>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let (rec, email) = blocking({
        let uid = uid.clone();
        move || {
            let rec = storage::get_user_mfa(&uid);
            let email = storage::find_user_by_id(&uid)
                .map(|u| u.email)
                .unwrap_or(uid);
            (rec, email)
        }
    })
    .await?;
    let Some(rec) = rec else {
        return Ok(Json(serde_json::json!({ "enabled": false })));
    };
    let code = payload.code.trim().to_string();
    let valid_step =
        crate::mfa::verify_totp_code_with_step(&rec.totp_secret, &email, &code, rec.last_totp_step);
    let uid_consume = uid.clone();
    let valid_recovery = if let Some(step) = valid_step {
        storage::update_user_mfa_last_step(&uid, step);
        false
    } else {
        blocking(move || storage::consume_recovery_code(&uid_consume, &code)).await?
    };
    if valid_step.is_none() && !valid_recovery {
        return Err(bad_request("Invalid authenticator or recovery code."));
    }
    blocking(move || storage::disable_user_mfa(&uid))
        .await?
        .map_err(|e| ApiError::Internal(format!("Failed to disable MFA: {e}")))?;
    info!("User {} disabled TOTP MFA", email);
    crate::email::send_security_alert_email_bg(
        &email,
        "Two-factor authentication disabled",
        "TOTP multi-factor authentication (MFA) was disabled on your account.",
    );
    Ok(Json(serde_json::json!({ "enabled": false })))
}

async fn unlink_account_api(
    user: CurrentUser,
    Path(account_id): Path<String>,
) -> ApiResult<StatusCode> {
    let uid = user.id.clone();
    let accounts = blocking({
        let uid = uid.clone();
        move || storage::list_linked_accounts(&uid)
    })
    .await?;
    if !accounts.iter().any(|a| a.id == account_id) {
        return Err(ApiError::NotFound);
    }
    let unlinked_provider = accounts
        .iter()
        .find(|a| a.id == account_id)
        .map(|a| a.provider.clone())
        .unwrap_or_else(|| "external".to_string());
    let has_other_login = blocking({
        let uid = uid.clone();
        move || {
            let has_pw =
                storage::find_user_by_id(&uid).is_some_and(|u| !u.password_hash.trim().is_empty());
            let has_passkeys = !storage::find_passkeys_by_user_id(&uid).is_empty();
            has_pw || has_passkeys || accounts.len() > 1
        }
    })
    .await?;
    if !has_other_login {
        return Err(bad_request(
            "Cannot unlink your only sign-in method. Set a password or add a passkey first.",
        ));
    }
    let uid_alert = uid.clone();
    let deleted = blocking(move || storage::unlink_account(&uid, &account_id))
        .await?
        .map_err(|e| ApiError::Internal(format!("failed to unlink account: {e}")))?;
    if deleted == 0 {
        return Err(ApiError::NotFound);
    }
    crate::email::send_security_alert_to_user_bg(
        &uid_alert,
        "Linked account removed",
        &format!("Unlinked {unlinked_provider} sign-in provider from your account."),
    );
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// #5 Tag Management REST API (List, Rename / Merge)
// ---------------------------------------------------------------------------

async fn list_tags_api(MaybeUser(user): MaybeUser) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.map(|u| u.id);
    let tags = blocking(move || {
        let mut counts: std::collections::BTreeMap<String, usize> =
            std::collections::BTreeMap::new();
        for r in storage::list_recipes_for_user(uid.as_deref()) {
            for t in r.tags {
                let trimmed = t.trim();
                if !trimmed.is_empty() {
                    *counts.entry(trimmed.to_string()).or_insert(0) += 1;
                }
            }
        }
        counts
            .into_iter()
            .map(|(name, count)| serde_json::json!({ "name": name, "count": count }))
            .collect::<Vec<_>>()
    })
    .await?;
    Ok(Json(
        serde_json::json!({ "tags": tags, "count": tags.len() }),
    ))
}

#[derive(Deserialize)]
struct RenameTagRequest {
    from_tag: String,
    to_tag: String,
}

#[derive(Deserialize)]
struct DeleteTagRequest {
    tag: String,
}

async fn delete_tag_api(
    user: CurrentUser,
    Json(payload): Json<DeleteTagRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let target_tag = payload.tag.trim().to_string();
    if target_tag.is_empty() {
        return Err(bad_request("tag is required"));
    }
    let uid = user.id.clone();
    let is_admin = user.is_admin;
    let tag_c = target_tag.clone();
    let updated = blocking(move || {
        let mut count = 0usize;
        for r in storage::list_recipes_for_user(Some(&uid)) {
            if r.owner_id != uid && !is_admin {
                continue;
            }
            if !r.tags.iter().any(|t| t.eq_ignore_ascii_case(&tag_c)) {
                continue;
            }
            if let Some(mut full) = storage::read_recipe(&r.id) {
                let before = full.tags.len();
                full.tags.retain(|t| !t.eq_ignore_ascii_case(&tag_c));
                if full.tags.len() != before && storage::save_recipe(&full).is_ok() {
                    count += 1;
                }
            }
        }
        count
    })
    .await?;
    Ok(Json(serde_json::json!({
        "tag": target_tag,
        "updated_recipes": updated
    })))
}

async fn rename_tag_api(
    user: CurrentUser,
    Json(payload): Json<RenameTagRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let from_tag = payload.from_tag.trim().to_string();
    let to_tag = payload.to_tag.trim().to_string();
    if from_tag.is_empty() || to_tag.is_empty() {
        return Err(bad_request("from_tag and to_tag are required"));
    }
    let uid = user.id.clone();
    let is_admin = user.is_admin;
    let from_c = from_tag.clone();
    let to_c = to_tag.clone();
    let updated = blocking(move || {
        let mut count = 0usize;
        for r in storage::list_recipes_for_user(Some(&uid)) {
            if r.owner_id != uid && !is_admin {
                continue;
            }
            if !r.tags.iter().any(|t| t.eq_ignore_ascii_case(&from_c)) {
                continue;
            }
            if let Some(mut full) = storage::read_recipe(&r.id) {
                let mut new_tags: Vec<String> = Vec::new();
                for t in full.tags {
                    let target = if t.eq_ignore_ascii_case(&from_c) {
                        to_c.clone()
                    } else {
                        t
                    };
                    if !new_tags.iter().any(|e| e.eq_ignore_ascii_case(&target)) {
                        new_tags.push(target);
                    }
                }
                full.tags = new_tags;
                if storage::save_recipe(&full).is_ok() {
                    count += 1;
                }
            }
        }
        count
    })
    .await?;
    Ok(Json(serde_json::json!({
        "from_tag": from_tag,
        "to_tag": to_tag,
        "updated_recipes": updated
    })))
}

// ---------------------------------------------------------------------------
// #4 Nutrition estimation (Gemini)
// ---------------------------------------------------------------------------
#[derive(Deserialize)]
struct EstimateNutritionPayload {
    title: String,
    servings: Option<u32>,
    ingredients: Vec<String>,
}

async fn estimate_nutrition_api(
    _user: CurrentUser,
    Json(payload): Json<EstimateNutritionPayload>,
) -> ApiResult<Json<crate::models::NutritionInfo>> {
    if payload.ingredients.is_empty() {
        return Err(bad_request("Add at least one ingredient first."));
    }
    let info = crate::importer::estimate_nutrition_with_gemini(
        &payload.title,
        payload.servings,
        &payload.ingredients,
    )
    .await
    .map_err(ApiError::Internal)?;
    Ok(Json(info))
}

// ---------------------------------------------------------------------------
// #12 Recipe version history
// ---------------------------------------------------------------------------
async fn list_recipe_versions_api(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id.clone();
    let rid = id.clone();
    let versions = blocking(move || {
        let r = storage::read_recipe(&rid)?;
        if !r.is_public && r.owner_id != uid && !user.is_admin {
            return None;
        }
        Some(storage::list_recipe_versions(&rid))
    })
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(serde_json::json!({ "versions": versions })))
}

async fn restore_recipe_version_api(
    user: CurrentUser,
    Path((id, version_id)): Path<(String, i64)>,
) -> ApiResult<Json<Recipe>> {
    let uid = user.id.clone();
    let rid = id.clone();
    let allowed = blocking(move || {
        let Some(r) = storage::read_recipe(&rid) else {
            return Err(ApiError::NotFound);
        };
        if r.owner_id != uid && !user.is_admin {
            return Err(ApiError::Forbidden);
        }
        Ok(())
    })
    .await?;
    allowed?;
    let restored = blocking(move || storage::restore_recipe_version(&id, version_id))
        .await?
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(restored))
}

// ---------------------------------------------------------------------------
// #6 Smart recipe collections / cookbooks
// ---------------------------------------------------------------------------
#[derive(Deserialize)]
struct CreateCollectionPayload {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    share_with_household: bool,
}

#[derive(Deserialize)]
struct CollectionRecipePayload {
    recipe_id: String,
}

async fn list_collections_api(user: CurrentUser) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    let collections = blocking(move || storage::list_collections_for_user(&uid)).await?;
    Ok(Json(serde_json::json!({ "collections": collections })))
}

async fn create_collection_api(
    user: CurrentUser,
    Json(payload): Json<CreateCollectionPayload>,
) -> ApiResult<Json<storage::RecipeCollection>> {
    let name = payload.name.trim().to_string();
    if name.is_empty() {
        return Err(bad_request("Collection name is required."));
    }
    let uid = user.id;
    let col = blocking(move || {
        storage::create_collection(
            &uid,
            &name,
            &payload.description,
            payload.share_with_household,
        )
    })
    .await?
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(col))
}

async fn delete_collection_api(
    user: CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    let deleted = blocking(move || storage::delete_collection(&uid, &id))
        .await?
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    if !deleted {
        return Err(ApiError::NotFound);
    }
    Ok(Json(serde_json::json!({ "success": true })))
}

async fn add_recipe_to_collection_api(
    user: CurrentUser,
    Path(id): Path<String>,
    Json(payload): Json<CollectionRecipePayload>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    let ok = blocking(move || storage::add_recipe_to_collection(&uid, &id, &payload.recipe_id))
        .await?
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    if !ok {
        return Err(ApiError::NotFound);
    }
    Ok(Json(serde_json::json!({ "success": true })))
}

async fn remove_recipe_from_collection_api(
    user: CurrentUser,
    Path((id, recipe_id)): Path<(String, String)>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    blocking(move || storage::remove_recipe_from_collection(&uid, &id, &recipe_id))
        .await?
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(serde_json::json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// #7 Custom supermarket aisle ordering & ingredient->aisle overrides
// ---------------------------------------------------------------------------
async fn get_aisle_prefs_api(user: CurrentUser) -> ApiResult<Json<storage::UserAislePrefs>> {
    let uid = user.id;
    let prefs = blocking(move || storage::get_user_aisle_prefs(&uid)).await?;
    Ok(Json(prefs))
}

async fn save_aisle_prefs_api(
    user: CurrentUser,
    Json(payload): Json<storage::UserAislePrefs>,
) -> ApiResult<Json<storage::UserAislePrefs>> {
    let uid = user.id;
    let saved = payload.clone();
    blocking(move || storage::save_user_aisle_prefs(&uid, &payload))
        .await?
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(saved))
}

// ---------------------------------------------------------------------------
// #8 Active user session management
// ---------------------------------------------------------------------------
async fn list_user_sessions_api(
    user: CurrentUser,
    jar: PrivateCookieJar,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    let current_tok = jar.get("admin_session").map(|c| c.value().to_string());
    let sessions =
        blocking(move || storage::list_user_sessions(&uid, current_tok.as_deref())).await?;
    Ok(Json(serde_json::json!({ "sessions": sessions })))
}

async fn revoke_user_session_api(
    user: CurrentUser,
    Path(session_id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    let ok = blocking(move || storage::delete_user_session_by_id(&uid, &session_id))
        .await?
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    if !ok {
        return Err(ApiError::NotFound);
    }
    Ok(Json(serde_json::json!({ "success": true })))
}

async fn revoke_other_sessions_api(
    user: CurrentUser,
    jar: PrivateCookieJar,
) -> ApiResult<Json<serde_json::Value>> {
    let uid = user.id;
    let current_tok = jar.get("admin_session").map(|c| c.value().to_string());
    let removed =
        blocking(move || storage::delete_other_user_sessions(&uid, current_tok.as_deref()))
            .await?
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(
        serde_json::json!({ "success": true, "removed": removed }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Recipe;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    const TEST_TOKEN: &str = "test-token";

    fn test_state() -> AppState {
        let _ = std::fs::create_dir_all("data");
        unsafe {
            std::env::set_var("ADMIN_EMAIL", "admin@example.com");
        }
        let _ = storage::db_init("", "admin@example.com");

        let rp_id = "localhost".to_string();
        let rp_origin = url::Url::parse("http://localhost:3000").unwrap();
        let webauthn_builder = webauthn_rs::WebauthnBuilder::new(&rp_id, &rp_origin).unwrap();
        let webauthn = std::sync::Arc::new(webauthn_builder.build().unwrap());
        let reg_states =
            std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
        let auth_states =
            std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));

        AppState {
            key: axum_extra::extract::cookie::Key::generate(),
            password_hash: "".to_string(),
            app_base: "",
            google_oauth: None,
            oidc: None,
            webauthn,
            reg_states,
            auth_states,
            api_token: Some(TEST_TOKEN.to_string()),
            log_buffer: crate::logs::LogBuffer::new(200),
        }
    }

    fn session_cookie(state: &AppState, user_id: &str) -> String {
        let token = format!("sess_{}", uuid::Uuid::new_v4());
        storage::create_user_session(&token, user_id, "test", "", "");
        let cookie = axum_extra::extract::cookie::Cookie::new("admin_session", token);
        let jar = axum_extra::extract::cookie::PrivateCookieJar::new(state.key.clone()).add(cookie);
        let response = axum::response::IntoResponse::into_response(jar);
        response
            .headers()
            .get(axum::http::header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string()
    }

    fn save_test_user(id: &str, email: &str) {
        storage::save_user(&crate::models::User {
            id: id.to_string(),
            email: email.to_string(),
            password_hash: "hash".to_string(),
            created_at: "".to_string(),
            is_admin: false,
        })
        .unwrap();
    }

    fn sample_recipe(id: &str, owner_id: &str, is_public: bool) -> Recipe {
        Recipe {
            id: id.to_string(),
            title: format!("Recipe {id}"),
            description: None,
            image: None,
            source_url: None,
            tags: vec![],
            servings: Some(4),
            prep_time: None,
            cook_time: None,
            ingredients: vec!["Secret Ingredient".to_string()],
            markdown: "Secret instructions".to_string(),
            html: None,
            combustion_csv: None,
            video_url: None,
            favorite: false,
            owner_id: owner_id.to_string(),
            is_public,
            owner_email: None,
            ..Default::default()
        }
    }

    async fn json_body(response: Response) -> serde_json::Value {
        let body = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn test_api_unauthorized() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        let req = Request::builder()
            .method("POST")
            .uri("/import")
            .header("Content-Type", "application/json")
            .body(Body::from("{\"url\": \"test\"}"))
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let body = json_body(response).await;
        assert_eq!(body["error"]["code"], "unauthorized");
    }

    #[tokio::test]
    async fn test_invalid_bearer_token_rejected() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        let req = Request::builder()
            .method("GET")
            .uri("/recipes")
            .header("Authorization", "Bearer wrong-token")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn test_list_recipes() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        // Create a recipe with a distinctive source URL
        let payload = serde_json::json!({
            "title": "Secret Broth",
            "source_url": "https://cooking.nytimes.com/recipes/secret-broth",
            "tags": ["soup"],
            "ingredients": ["1L water"],
            "markdown": "Simmer water",
        });
        let create_req = Request::builder()
            .method("POST")
            .uri("/recipes")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(payload.to_string()))
            .unwrap();
        let create_res = app.clone().oneshot(create_req).await.unwrap();
        assert_eq!(create_res.status(), StatusCode::CREATED);

        let req = Request::builder()
            .method("GET")
            .uri("/recipes")
            .body(Body::empty())
            .unwrap();

        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let list = json_body(response).await;
        assert!(list.get("recipes").is_some());
        assert!(list.get("total").is_some());

        // Search by source URL term ("nytimes")
        let search_req = Request::builder()
            .method("GET")
            .uri("/recipes?q=nytimes")
            .body(Body::empty())
            .unwrap();
        let search_res = app.clone().oneshot(search_req).await.unwrap();
        assert_eq!(search_res.status(), StatusCode::OK);
        let search_body = json_body(search_res).await;
        let matches = search_body["recipes"].as_array().unwrap();
        assert!(
            matches
                .iter()
                .any(|r| r["title"].as_str().unwrap() == "Secret Broth"),
            "Search query should match recipe source_url"
        );

        // Search by non-matching query
        let nomatch_req = Request::builder()
            .method("GET")
            .uri("/recipes?q=nonexistentdomainxyz")
            .body(Body::empty())
            .unwrap();
        let nomatch_res = app.oneshot(nomatch_req).await.unwrap();
        let nomatch_body = json_body(nomatch_res).await;
        assert_eq!(nomatch_body["total"], 0);
    }

    #[tokio::test]
    async fn test_list_recipes_rejects_invalid_limit() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        let req = Request::builder()
            .method("GET")
            .uri("/recipes?limit=0")
            .body(Body::empty())
            .unwrap();

        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_recipe_lifecycle() {
        // Ensure data/recipes exists
        let _ = std::fs::create_dir_all("data/recipes");

        let state = test_state();
        let app = router(state.clone()).with_state(state);

        let payload = serde_json::json!({
            "title": "API Lifecycle Test",
            "tags": ["test"],
            "servings": 4,
            "ingredients": ["100g flour"],
            "markdown": "Test",
        });

        // 1. Create (server assigns the ID)
        let req = Request::builder()
            .method("POST")
            .uri("/recipes")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(payload.to_string()))
            .unwrap();

        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let location = response
            .headers()
            .get(header::LOCATION)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let created = json_body(response).await;
        let test_id = created["id"].as_str().unwrap().to_string();
        assert!(test_id.starts_with("api-lifecycle-test"));
        assert_eq!(location, format!("/api/v1/recipes/{test_id}"));

        // 2. Get with conversions
        let req = Request::builder()
            .method("GET")
            .uri(format!("/recipes/{}?unit=imperial&scale=2", test_id))
            .body(Body::empty())
            .unwrap();

        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let converted = json_body(response).await;
        assert_eq!(converted["title"], "API Lifecycle Test");
        // 100g * 2 = 200g. 200g in imperial is ~7.1 oz
        assert!(converted["ingredients"][0].as_str().unwrap().contains("oz"));

        // 3. Update
        let mut updated = payload.clone();
        updated["title"] = "Updated Title".into();
        let req = Request::builder()
            .method("PUT")
            .uri(format!("/recipes/{}", test_id))
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(updated.to_string()))
            .unwrap();

        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        assert_eq!(body["id"], test_id.as_str());
        assert_eq!(body["title"], "Updated Title");

        // 4. Delete
        let req = Request::builder()
            .method("DELETE")
            .uri(format!("/recipes/{}", test_id))
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();

        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);

        // 5. Deleting again yields 404
        let req = Request::builder()
            .method("DELETE")
            .uri(format!("/recipes/{}", test_id))
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        // 6. PUT /recipes/ (empty ID from imported draft on cached client) creates recipe
        let req = Request::builder()
            .method("PUT")
            .uri("/recipes/")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(payload.to_string()))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let created_via_put = json_body(response).await;
        let put_id = created_via_put["id"].as_str().unwrap().to_string();
        assert!(!put_id.is_empty());
        let _ = storage::delete_recipe(&put_id);
    }

    #[tokio::test]
    async fn test_create_cannot_overwrite_or_spoof_owner() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());

        let victim_id = "api-victim-user";
        let attacker_id = "api-attacker-user";
        save_test_user(victim_id, "victim@example.com");
        save_test_user(attacker_id, "attacker@example.com");

        let existing_id = "api-overwrite-target";
        storage::save_recipe(&sample_recipe(existing_id, victim_id, true)).unwrap();

        // Attacker tries to POST with the victim's recipe id and owner id
        let payload = serde_json::json!({
            "id": existing_id,
            "owner_id": victim_id,
            "title": format!("Recipe {existing_id}"),
            "markdown": "pwned",
        });
        let req = Request::builder()
            .method("POST")
            .uri("/recipes")
            .header("Content-Type", "application/json")
            .header("Cookie", session_cookie(&state, attacker_id))
            .body(Body::from(payload.to_string()))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let created = json_body(response).await;
        let new_id = created["id"].as_str().unwrap().to_string();

        assert_ne!(new_id, existing_id, "must not reuse an existing id");
        assert_eq!(created["owner_id"], attacker_id, "owner must be the caller");
        let original = storage::read_recipe(existing_id).unwrap();
        assert_eq!(original.markdown, "Secret instructions");
        assert_eq!(original.owner_id, victim_id);

        let _ = storage::delete_recipe(existing_id);
        let _ = storage::delete_recipe(&new_id);
        let _ = storage::delete_user(victim_id);
        let _ = storage::delete_user(attacker_id);
    }

    #[tokio::test]
    async fn test_non_owner_cannot_update_or_delete() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());

        let owner_id = "api-owner-user";
        let other_id = "api-other-user";
        save_test_user(owner_id, "owner@example.com");
        save_test_user(other_id, "other@example.com");

        let recipe_id = "api-owned-recipe";
        storage::save_recipe(&sample_recipe(recipe_id, owner_id, true)).unwrap();
        let other_cookie = session_cookie(&state, other_id);

        let req = Request::builder()
            .method("PUT")
            .uri(format!("/recipes/{recipe_id}"))
            .header("Content-Type", "application/json")
            .header("Cookie", &other_cookie)
            .body(Body::from(
                serde_json::json!({"title": "Hijacked"}).to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        let req = Request::builder()
            .method("DELETE")
            .uri(format!("/recipes/{recipe_id}"))
            .header("Cookie", &other_cookie)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(storage::read_recipe(recipe_id).is_some());

        // The owner can update via their session; owner_id in the body is ignored.
        let req = Request::builder()
            .method("PUT")
            .uri(format!("/recipes/{recipe_id}"))
            .header("Content-Type", "application/json")
            .header("Cookie", session_cookie(&state, owner_id))
            .body(Body::from(
                serde_json::json!({"title": "Renamed", "owner_id": other_id}).to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let stored = storage::read_recipe(recipe_id).unwrap();
        assert_eq!(stored.title, "Renamed");
        assert_eq!(stored.owner_id, owner_id);

        // Updating a missing recipe is 404, not an implicit create.
        let req = Request::builder()
            .method("PUT")
            .uri("/recipes/api-does-not-exist")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(
                serde_json::json!({"title": "Ghost"}).to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert!(storage::read_recipe("api-does-not-exist").is_none());

        let _ = storage::delete_recipe(recipe_id);
        let _ = storage::delete_user(owner_id);
        let _ = storage::delete_user(other_id);
    }

    #[tokio::test]
    async fn test_recipe_validation() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        for payload in [
            serde_json::json!({"title": "   "}),
            serde_json::json!({"title": "x".repeat(MAX_TITLE_LEN + 1)}),
            serde_json::json!({"title": "ok", "servings": 0}),
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/recipes")
                .header("Content-Type", "application/json")
                .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                .body(Body::from(payload.to_string()))
                .unwrap();
            let response = app.clone().oneshot(req).await.unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            let body = json_body(response).await;
            assert_eq!(body["error"]["code"], "bad_request");
        }

        let req = Request::builder()
            .method("GET")
            .uri("/recipes/anything?scale=-1")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_temps_and_log7() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        // Test /temps
        let req = Request::builder()
            .method("GET")
            .uri("/temps")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers().get(header::CACHE_CONTROL).is_some());
        let temps = json_body(response).await;
        assert!(!temps.as_array().unwrap().is_empty());

        // Test /log7
        let req = Request::builder()
            .method("GET")
            .uri("/log7?temp=65.0")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let log7 = json_body(response).await;
        assert_eq!(log7["temp_c"], 65.0);
        assert!(log7["display_time"].as_str().unwrap().contains("Min"));

        // Invalid fermentation input is rejected instead of producing nonsense
        let req = Request::builder()
            .method("GET")
            .uri("/ferment?type=yeast&amount=0&temp=24")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_private_recipe_api_access() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        let private_recipe_id = "api-private-test-recipe";
        let owner_id = "some-user-id".to_string();
        save_test_user(&owner_id, "some-user@example.com");

        // Save directly to storage
        storage::save_recipe(&sample_recipe(private_recipe_id, &owner_id, false)).unwrap();

        // 1. Verify GET /recipes does not contain the private recipe
        let req = Request::builder()
            .method("GET")
            .uri("/recipes")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let list = json_body(response).await;
        let recipes = list["recipes"].as_array().unwrap();
        let contains_private = recipes
            .iter()
            .any(|r| r["id"].as_str() == Some(private_recipe_id));
        assert!(
            !contains_private,
            "Private recipe should not be listed for guest"
        );

        // 2. Verify GET /recipes/{id} returns FORBIDDEN
        let req = Request::builder()
            .method("GET")
            .uri(format!("/recipes/{}", private_recipe_id))
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        // 3. Verify POST /shopping-list returns BAD_REQUEST (No valid recipes found)
        let payload = serde_json::json!({
            "recipe_ids": [private_recipe_id],
            "portions": 4,
            "unit_system": "metric"
        });
        let req = Request::builder()
            .method("POST")
            .uri("/shopping-list")
            .header("Content-Type", "application/json")
            .body(Body::from(serde_json::to_string(&payload).unwrap()))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        // Clean up
        let _ = storage::delete_recipe(private_recipe_id);
        let _ = storage::delete_user("some-user-id");
    }

    #[tokio::test]
    async fn test_meal_plan_hides_private_titles() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());

        let owner_id = "api-meal-owner";
        let viewer_id = "api-meal-viewer";
        save_test_user(owner_id, "meal-owner@example.com");
        save_test_user(viewer_id, "meal-viewer@example.com");

        let private_id = "api-meal-private-recipe";
        storage::save_recipe(&sample_recipe(private_id, owner_id, false)).unwrap();
        let cookie = session_cookie(&state, viewer_id);

        let req = Request::builder()
            .method("POST")
            .uri("/meal-plan")
            .header("Content-Type", "application/json")
            .header("Cookie", &cookie)
            .body(Body::from(
                serde_json::json!({"recipe_ids": [private_id]}).to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);

        let req = Request::builder()
            .method("GET")
            .uri("/meal-plan")
            .header("Cookie", &cookie)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        assert_eq!(body["meals"][0]["title"], "Unavailable recipe");

        let _ = storage::save_meal_plan(viewer_id, &[]);
        let _ = storage::delete_recipe(private_id);
        let _ = storage::delete_user(owner_id);
        let _ = storage::delete_user(viewer_id);
    }

    #[tokio::test]
    async fn test_shopping_list_persistence() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());

        let user_id = "shopping-test-user";
        save_test_user(user_id, "shopping@example.com");

        // Construct encrypted cookie header
        let cookie_header_val = session_cookie(&state, user_id);

        // 1. GET /shopping-list initially should return an empty list
        let req = Request::builder()
            .method("GET")
            .uri("/shopping-list")
            .header("Cookie", &cookie_header_val)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let initial: Vec<crate::models::ShoppingItem> =
            serde_json::from_value(json_body(response).await).unwrap();
        assert!(initial.is_empty());

        // 2. PUT /shopping-list to save a shopping list
        let list_items = vec![
            crate::models::ShoppingItem {
                name: "2 cups flour".to_string(),
                checked: false,
            },
            crate::models::ShoppingItem {
                name: "1 tsp salt".to_string(),
                checked: true,
            },
        ];
        let req = Request::builder()
            .method("PUT")
            .uri("/shopping-list")
            .header("Cookie", &cookie_header_val)
            .header("Content-Type", "application/json")
            .body(Body::from(serde_json::to_string(&list_items).unwrap()))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);

        // 3. GET /shopping-list to verify list is saved correctly
        let req = Request::builder()
            .method("GET")
            .uri("/shopping-list")
            .header("Cookie", &cookie_header_val)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let fetched: Vec<crate::models::ShoppingItem> =
            serde_json::from_value(json_body(response).await).unwrap();
        assert_eq!(fetched.len(), 2);
        assert_eq!(fetched[0].name, "2 cups flour");
        assert!(!fetched[0].checked);
        assert_eq!(fetched[1].name, "1 tsp salt");
        assert!(fetched[1].checked);

        // 4. DELETE /shopping-list to clear the shopping list
        let req = Request::builder()
            .method("DELETE")
            .uri("/shopping-list")
            .header("Cookie", &cookie_header_val)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);

        // 5. GET /shopping-list to verify list is empty again
        let req = Request::builder()
            .method("GET")
            .uri("/shopping-list")
            .header("Cookie", &cookie_header_val)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let cleared: Vec<crate::models::ShoppingItem> =
            serde_json::from_value(json_body(response).await).unwrap();
        assert!(cleared.is_empty());

        // Clean up
        let _ = storage::delete_user(user_id);
    }

    #[tokio::test]
    async fn test_shopping_list_append_combines_quantities() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());

        let user_id = "shopping-append-user";
        save_test_user(user_id, "append@example.com");
        let cookie = session_cookie(&state, user_id);

        let mut r1 = sample_recipe("append-r1", user_id, true);
        r1.servings = Some(1);
        r1.ingredients = vec!["500 g flour".into(), "2 eggs".into()];
        storage::save_recipe(&r1).unwrap();

        let mut r2 = sample_recipe("append-r2", user_id, true);
        r2.servings = Some(1);
        r2.ingredients = vec!["1 kg flour".into(), "3 eggs".into()];
        storage::save_recipe(&r2).unwrap();

        // 1. Add r1 with append: true
        let req = Request::builder()
            .method("POST")
            .uri("/shopping-list")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "recipe_ids": ["append-r1"],
                    "append": true,
                    "unit_system": "metric"
                })
                .to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        // 2. Add r2 with append: true
        let req = Request::builder()
            .method("POST")
            .uri("/shopping-list")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "recipe_ids": ["append-r2"],
                    "append": true,
                    "unit_system": "metric"
                })
                .to_string(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        // 3. GET /shopping-list: should have 2 combined items, not 4!
        // 500g flour + 1kg flour (1000g) = 1500 g flour
        // 2 eggs + 3 eggs = 5 eggs
        let req = Request::builder()
            .method("GET")
            .uri("/shopping-list")
            .header("Cookie", &cookie)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let items: Vec<crate::models::ShoppingItem> =
            serde_json::from_value(json_body(response).await).unwrap();
        assert_eq!(
            items.len(),
            2,
            "Items should be combined without duplicates"
        );
        let names: Vec<String> = items.iter().map(|i| i.name.clone()).collect();
        assert!(names.contains(&"1500 g flour".to_string()));
        assert!(names.contains(&"5 eggs".to_string()));

        let _ = storage::delete_recipe("append-r1");
        let _ = storage::delete_recipe("append-r2");
        let _ = storage::delete_shopping_list(user_id);
        let _ = storage::delete_user(user_id);
    }

    #[tokio::test]
    async fn test_openapi_spec() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);
        let req = Request::builder()
            .method("GET")
            .uri("/openapi.json")
            .body(Body::empty())
            .unwrap();
        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let val = json_body(response).await;
        assert_eq!(val["openapi"], "3.0.3");
        assert_eq!(val["info"]["title"], "Recipe Manager API");
        assert!(val["paths"]["/recipes"].is_object());
        assert!(val["paths"]["/recipes/{id}"].is_object());
    }

    #[tokio::test]
    async fn test_auth_endpoints() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());

        // 1. Unauthenticated /auth/me
        let req = Request::builder()
            .method("GET")
            .uri("/auth/me")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let val = json_body(response).await;
        assert!(val["user"].is_null());

        // Create a test user with valid bcrypt hash
        let test_pass = "testpassword";
        let hash = bcrypt::hash(test_pass, 4).unwrap();
        storage::save_user(&crate::models::User {
            id: "auth-test-user".to_string(),
            email: "authtest@example.com".to_string(),
            password_hash: hash,
            created_at: "".to_string(),
            is_admin: false,
        })
        .unwrap();

        // 2. Successful Login
        let req = Request::builder()
            .method("POST")
            .uri("/auth/login")
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&serde_json::json!({
                    "email": "authtest@example.com",
                    "password": "testpassword"
                }))
                .unwrap(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let login_res = json_body(response).await;
        assert_eq!(login_res["success"], true);

        // 3. Bad Password Login
        let req = Request::builder()
            .method("POST")
            .uri("/auth/login")
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&serde_json::json!({
                    "email": "authtest@example.com",
                    "password": "wrongpassword"
                }))
                .unwrap(),
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

        // 4. Duplicate stale admin_session cookie (e.g. stray Path=/ alongside Path=/recipes)
        //    must NOT shadow a valid session cookie.
        let (_, raw_api_tok) =
            storage::create_user_api_token("auth-test-user", "Biometric Test").unwrap();
        let tok_login_req = Request::builder()
            .method("POST")
            .uri("/auth/token-login")
            .header("Authorization", format!("Bearer {raw_api_tok}"))
            .body(Body::empty())
            .unwrap();
        let tok_login_res = app.clone().oneshot(tok_login_req).await.unwrap();
        assert_eq!(tok_login_res.status(), StatusCode::OK);
        let valid_cookie = tok_login_res
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| s.starts_with("admin_session="))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        // Build a second encrypted cookie pointing to a non-existent/revoked session token
        let jar_stale = PrivateCookieJar::new(state.key.clone()).add(
            axum_extra::extract::cookie::Cookie::new("admin_session", "sess_revoked_deadbeef"),
        );
        let stale_resp = (jar_stale, ()).into_response();
        let stale_cookie = stale_resp
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| s.starts_with("admin_session="))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        let dup_me_req = Request::builder()
            .method("GET")
            .uri("/auth/me")
            .header("Cookie", format!("{valid_cookie}; {stale_cookie}"))
            .body(Body::empty())
            .unwrap();
        let dup_me_res = app.clone().oneshot(dup_me_req).await.unwrap();
        assert_eq!(dup_me_res.status(), StatusCode::OK);
        let dup_me_val = json_body(dup_me_res).await;
        assert_eq!(dup_me_val["user"]["id"], "auth-test-user");

        // 5. Logout
        let req = Request::builder()
            .method("POST")
            .uri("/auth/logout")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let _ = storage::delete_user("auth-test-user");
    }

    #[tokio::test]
    async fn test_recipe_structured_api() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);
        let admin_id = storage::find_user_by_email("admin@example.com").unwrap().id;
        let r = Recipe {
            id: "api-struct-test".to_string(),
            title: "Structured API Recipe".to_string(),
            description: Some("Oven 350°F".to_string()),
            image: None,
            source_url: None,
            tags: vec!["bread".to_string()],
            servings: Some(2),
            prep_time: None,
            cook_time: None,
            ingredients: vec![
                "## Starter".to_string(),
                "100g sourdough starter".to_string(),
                "## Dough".to_string(),
                "500g bread flour".to_string(),
                "350g water".to_string(),
            ],
            markdown: "1. Mix starter and water.\n2. Add flour and autolyse.".to_string(),
            owner_id: admin_id,
            is_public: true,
            ..Default::default()
        };
        storage::save_recipe(&r).unwrap();

        // Query with scaling x2 and metric unit
        let req = Request::builder()
            .method("GET")
            .uri("/recipes/api-struct-test?scale=2&unit=metric&temp=c&bakers=true")
            .body(Body::empty())
            .unwrap();
        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        assert_eq!(body["id"], "api-struct-test");
        assert_eq!(body["servings"], 4);
        assert!(body["structured_ingredients"].is_array());
        let structured = body["structured_ingredients"].as_array().unwrap();
        assert_eq!(structured.len(), 5);
        assert_eq!(structured[0]["is_header"], true);
        assert_eq!(structured[0]["name"], "Starter");
        assert_eq!(structured[2]["is_header"], true);
        assert_eq!(structured[2]["name"], "Dough");

        assert!(body["steps"].is_array());
        let steps = body["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0]["instruction"], "Mix starter and water.");

        // Cleanup
        let _ = storage::delete_recipe("api-struct-test");
    }

    #[tokio::test]
    async fn test_admin_user_management_api() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        // 1. Non-admin or unauthenticated access should be rejected
        let req = Request::builder()
            .method("GET")
            .uri("/admin/users")
            .body(Body::empty())
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // 2. Admin access with bearer token
        let req = Request::builder()
            .method("GET")
            .uri("/admin/users")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let users: Vec<AdminUserDto> = serde_json::from_slice(
            &axum::body::to_bytes(res.into_body(), 1024 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        assert!(!users.is_empty());
        let admin_entry = users
            .iter()
            .find(|u| u.email == "admin@example.com")
            .unwrap();
        assert!(admin_entry.is_admin);

        // 3. Create a secondary test user directly
        let test_user_id = "test-user-admin-mgmt-uuid";
        storage::save_user(&crate::models::User {
            id: test_user_id.to_string(),
            email: "testuser@example.com".to_string(),
            password_hash: "hashedpass".to_string(),
            created_at: String::new(),
            is_admin: false,
        })
        .unwrap();

        // 4. Reset password via admin API
        let req = Request::builder()
            .method("POST")
            .uri(format!("/admin/users/{test_user_id}/reset-password"))
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .header("Content-Type", "application/json")
            .body(Body::from(r#"{"password": "newsecretpassword123"}"#))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // 5. Delete test user via admin API
        let req = Request::builder()
            .method("DELETE")
            .uri(format!("/admin/users/{test_user_id}"))
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // 6. Attempting to delete own admin account should fail
        let admin_id = storage::find_user_by_email("admin@example.com").unwrap().id;
        let req = Request::builder()
            .method("DELETE")
            .uri(format!("/admin/users/{admin_id}"))
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_user_scoped_api_tokens() {
        let mut state = test_state();
        state.api_token = None;
        let app = router(state.clone()).with_state(state.clone());

        save_test_user("token-alice", "alice-tok@example.com");
        save_test_user("token-bob", "bob-tok@example.com");

        storage::save_recipe(&sample_recipe("alice-priv-tok", "token-alice", false)).unwrap();
        storage::save_recipe(&sample_recipe("bob-priv-tok", "token-bob", false)).unwrap();

        let alice_cookie = session_cookie(&state, "token-alice");

        // 1. Alice generates an API token via her browser session
        let req_create = Request::builder()
            .method("POST")
            .uri("/auth/tokens")
            .header("Cookie", &alice_cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(r#"{"name": "Alice CLI Token"}"#))
            .unwrap();
        let res_create = app.clone().oneshot(req_create).await.unwrap();
        assert_eq!(res_create.status(), StatusCode::CREATED);
        let created_json = json_body(res_create).await;
        let alice_token = created_json["token"].as_str().unwrap().to_string();
        let token_id = created_json["id"].as_str().unwrap().to_string();
        assert!(alice_token.starts_with("rm_"));

        // 2. Alice's token can read her own private recipe
        let req_own = Request::builder()
            .method("GET")
            .uri("/recipes/alice-priv-tok")
            .header("Authorization", format!("Bearer {alice_token}"))
            .body(Body::empty())
            .unwrap();
        let res_own = app.clone().oneshot(req_own).await.unwrap();
        assert_eq!(res_own.status(), StatusCode::OK);

        // 3. Alice's token is FORBIDDEN from reading Bob's private recipe
        let req_other = Request::builder()
            .method("GET")
            .uri("/recipes/bob-priv-tok")
            .header("Authorization", format!("Bearer {alice_token}"))
            .body(Body::empty())
            .unwrap();
        let res_other = app.clone().oneshot(req_other).await.unwrap();
        assert_eq!(res_other.status(), StatusCode::FORBIDDEN);

        // 4. Alice's token is FORBIDDEN from admin endpoints
        let req_admin = Request::builder()
            .method("GET")
            .uri("/admin/users")
            .header("Authorization", format!("Bearer {alice_token}"))
            .body(Body::empty())
            .unwrap();
        let res_admin = app.clone().oneshot(req_admin).await.unwrap();
        assert_eq!(res_admin.status(), StatusCode::FORBIDDEN);

        // 5. Alice revokes her token
        let req_del = Request::builder()
            .method("DELETE")
            .uri(format!("/auth/tokens/{token_id}"))
            .header("Cookie", &alice_cookie)
            .body(Body::empty())
            .unwrap();
        let res_del = app.clone().oneshot(req_del).await.unwrap();
        assert_eq!(res_del.status(), StatusCode::OK);

        // 6. Revoked token is now rejected with 401 Unauthorized
        let req_revoked = Request::builder()
            .method("GET")
            .uri("/recipes/alice-priv-tok")
            .header("Authorization", format!("Bearer {alice_token}"))
            .body(Body::empty())
            .unwrap();
        let res_revoked = app.oneshot(req_revoked).await.unwrap();
        assert_eq!(res_revoked.status(), StatusCode::UNAUTHORIZED);

        let _ = storage::delete_recipe("alice-priv-tok");
        let _ = storage::delete_recipe("bob-priv-tok");
    }

    #[tokio::test]
    async fn test_get_about_info_returns_build_time_components() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        let req = Request::builder()
            .method("GET")
            .uri("/about")
            .body(Body::empty())
            .unwrap();
        let res = app.oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = json_body(res).await;

        assert_eq!(body["app_name"], "Recipe Manager");
        assert_eq!(body["mcp_enabled"], true);
        let components = body["components"].as_array().expect("components array");
        let find_ver = |name: &str| -> String {
            components
                .iter()
                .find(|c| c["name"] == name)
                .and_then(|c| c["version"].as_str())
                .unwrap_or("")
                .to_string()
        };

        assert!(!find_ver("Axum").is_empty());
        assert_eq!(
            find_ver("Axum"),
            option_env!("COMP_AXUM").unwrap_or("0.8.9")
        );
        assert_eq!(
            find_ver("Tokio"),
            option_env!("COMP_TOKIO").unwrap_or("1.53+")
        );
        assert_eq!(
            find_ver("rusqlite"),
            option_env!("COMP_RUSQLITE").unwrap_or("0.44.0")
        );
        assert_eq!(
            find_ver("React"),
            option_env!("COMP_REACT").unwrap_or("19.3.1")
        );
        assert_eq!(
            find_ver("Vite"),
            option_env!("COMP_VITE").unwrap_or("8.4.4")
        );
        assert_eq!(
            find_ver("TypeScript"),
            option_env!("COMP_TYPESCRIPT").unwrap_or("7.0.2")
        );
        assert!(!find_ver("SQLite").is_empty());
    }

    #[tokio::test]
    async fn test_mcp_initialize_tools_and_auth() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        // 1. initialize (authenticated)
        let init_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": { "protocolVersion": "2025-11-25" }
                })
                .to_string(),
            ))
            .unwrap();
        let init_res = app.clone().oneshot(init_req).await.unwrap();
        assert_eq!(init_res.status(), StatusCode::OK);
        let init_body = json_body(init_res).await;
        assert_eq!(init_body["result"]["protocolVersion"], "2025-11-25");
        assert!(init_body["result"]["serverInfo"]["name"].is_string());

        // 2. tools/list (authenticated)
        let list_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/list"
                })
                .to_string(),
            ))
            .unwrap();
        let list_res = app.clone().oneshot(list_req).await.unwrap();
        assert_eq!(list_res.status(), StatusCode::OK);
        let list_body = json_body(list_res).await;
        let tools = list_body["result"]["tools"]
            .as_array()
            .expect("tools array");
        assert!(tools.iter().any(|t| t["name"] == "list_recipes"));
        assert!(tools.iter().any(|t| t["name"] == "get_system_info"));

        // 3. unauthenticated get_system_info is rejected with 401 + WWW-Authenticate
        let unauth_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": { "name": "get_system_info", "arguments": {} }
                })
                .to_string(),
            ))
            .unwrap();
        let unauth_res = app.clone().oneshot(unauth_req).await.unwrap();
        assert_eq!(unauth_res.status(), StatusCode::UNAUTHORIZED);
        let www_auth = unauth_res
            .headers()
            .get(axum::http::header::WWW_AUTHENTICATE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(www_auth.contains("Bearer resource_metadata="));

        // 4. authenticated list_recipes succeeds
        let auth_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": { "name": "list_recipes", "arguments": {} }
                })
                .to_string(),
            ))
            .unwrap();
        let auth_res = app.oneshot(auth_req).await.unwrap();
        assert_eq!(auth_res.status(), StatusCode::OK);
        let auth_body = json_body(auth_res).await;
        assert_eq!(auth_body["result"]["isError"], false);
        assert!(auth_body["result"]["content"][0]["text"].is_string());
    }

    #[tokio::test]
    async fn test_bulk_update_recipes_api_and_mcp() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        // Seed two recipes owned by admin
        for (id, title, tags) in [
            (
                "bulk-r1",
                "Bulk One",
                vec!["Dinner".to_string(), "Quick".to_string()],
            ),
            ("bulk-r2", "Bulk Two", vec!["Lunch".to_string()]),
        ] {
            let r = Recipe {
                id: id.to_string(),
                title: title.to_string(),
                tags,
                markdown: "Step 1".to_string(),
                is_public: true,
                owner_id: storage::list_users()
                    .into_iter()
                    .find(|u| u.is_admin)
                    .unwrap()
                    .id,
                ..Default::default()
            };
            storage::save_recipe(&r).unwrap();
        }

        // 1. REST POST /recipes/bulk-update (merge tags, update servings, handle missing id)
        let req = Request::builder()
            .method("POST")
            .uri("/recipes/bulk-update")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(
                serde_json::json!({
                    "recipes": [
                        {
                            "id": "bulk-r1",
                            "add_tags": ["Spicy", "dinner"],
                            "remove_tags": ["quick"],
                            "servings": 6
                        },
                        {
                            "id": "bulk-r2",
                            "title": "Bulk Two Updated",
                            "is_public": false
                        },
                        {
                            "id": "bulk-missing",
                            "title": "Nope"
                        }
                    ]
                })
                .to_string(),
            ))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = json_body(res).await;
        assert_eq!(body["updated_count"], 2);
        assert_eq!(body["failed_count"], 1);

        let r1 = storage::read_recipe("bulk-r1").unwrap();
        assert_eq!(r1.servings, Some(6));
        assert!(r1.tags.contains(&"Dinner".to_string()));
        assert!(r1.tags.contains(&"Spicy".to_string()));
        assert!(!r1.tags.iter().any(|t| t.eq_ignore_ascii_case("quick")));

        let r2 = storage::read_recipe("bulk-r2").unwrap();
        assert_eq!(r2.title, "Bulk Two Updated");
        assert!(!r2.is_public);

        // 2. Empty batch rejected with 400
        let empty_req = Request::builder()
            .method("POST")
            .uri("/recipes/bulk-update")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(serde_json::json!({ "recipes": [] }).to_string()))
            .unwrap();
        let empty_res = app.clone().oneshot(empty_req).await.unwrap();
        assert_eq!(empty_res.status(), StatusCode::BAD_REQUEST);

        // 3. MCP bulk_update_recipes tool
        let mcp_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::from(
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 99,
                    "method": "tools/call",
                    "params": {
                        "name": "bulk_update_recipes",
                        "arguments": {
                            "recipes": [
                                { "id": "bulk-r2", "add_tags": ["Tested"] }
                            ]
                        }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let mcp_res = app.oneshot(mcp_req).await.unwrap();
        assert_eq!(mcp_res.status(), StatusCode::OK);
        let mcp_body = json_body(mcp_res).await;
        assert_eq!(mcp_body["result"]["isError"], false);
        let r2_after = storage::read_recipe("bulk-r2").unwrap();
        assert!(r2_after.tags.contains(&"Tested".to_string()));
    }

    #[tokio::test]
    async fn test_shares_cook_log_household_oauth_clients_and_mcp_tools() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);
        let admin = storage::list_users()
            .into_iter()
            .find(|u| u.is_admin)
            .unwrap();

        // Seed recipe
        let r = Recipe {
            id: "feat-r1".to_string(),
            title: "Garlic Chicken".to_string(),
            tags: vec!["Dinner".to_string(), "Veggie".to_string()],
            ingredients: vec![
                "2 chicken breasts".to_string(),
                "4 cloves garlic".to_string(),
            ],
            markdown: "Cook it".to_string(),
            is_public: false,
            owner_id: admin.id.clone(),
            ..Default::default()
        };
        storage::save_recipe(&r).unwrap();

        // #3 Recipe Share Link: create -> public GET /share/{token} -> delete -> 404
        let create_share = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/recipes/feat-r1/shares")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"ttl_days":7}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_share.status(), StatusCode::CREATED);
        let share_json = json_body(create_share).await;
        let token = share_json["token"].as_str().unwrap().to_string();
        let share_id = share_json["share"]["id"].as_str().unwrap().to_string();

        let pub_get = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/share/{token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pub_get.status(), StatusCode::OK);

        let del_share = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/recipes/feat-r1/shares/{share_id}"))
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_share.status(), StatusCode::NO_CONTENT);

        // #4 Cook Log: POST -> GET -> DELETE
        let add_cook = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/recipes/feat-r1/cook-log")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"rating":5,"note":"Great!"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(add_cook.status(), StatusCode::CREATED);
        let cook_json = json_body(add_cook).await;
        let cook_id = cook_json["id"].as_str().unwrap().to_string();

        let list_cook = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/recipes/feat-r1/cook-log")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_cook.status(), StatusCode::OK);
        let list_cook_json = json_body(list_cook).await;
        assert_eq!(list_cook_json["entries"].as_array().unwrap().len(), 1);

        let _ = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/recipes/feat-r1/cook-log/{cook_id}"))
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        // #6 Household create & leave
        let hh_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/household")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"name":"Test Kitchen"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hh_res.status(), StatusCode::CREATED);
        let hh_scope = storage::resolve_household_scope(&admin.id);
        assert!(hh_scope.starts_with("hh_"));

        // Verify meal plan and shopping list saves work under household scope (no FK error)
        let hh_mp_add = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/meal-plan")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(
                        r#"{"recipe_ids":["manual:Household Test Meal"]}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hh_mp_add.status(), StatusCode::NO_CONTENT);
        let hh_sl_save = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/shopping-list")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"[{"name":"Milk","amount":1,"unit":"L","checked":false,"source_recipes":[]}]"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hh_sl_save.status(), StatusCode::NO_CONTENT);
        let _ = storage::delete_meal_plan_item(&hh_scope, "manual:Household Test Meal");
        let _ = storage::delete_shopping_list(&hh_scope);

        let hh_leave = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/household/leave")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hh_leave.status(), StatusCode::NO_CONTENT);
        assert_eq!(storage::resolve_household_scope(&admin.id), admin.id);

        // #5 MCP search_by_ingredients & rename_tag & suggest_meal_plan
        let sbi = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(
                        serde_json::json!({
                            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                            "params": { "name": "search_by_ingredients", "arguments": { "ingredients": ["chicken", "garlic"] } }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sbi.status(), StatusCode::OK);
        let sbi_json = json_body(sbi).await;
        assert_eq!(sbi_json["result"]["isError"], false);

        let rt = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(
                        serde_json::json!({
                            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                            "params": { "name": "rename_tag", "arguments": { "from_tag": "Veggie", "to_tag": "Vegetarian" } }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rt.status(), StatusCode::OK);
        assert!(
            storage::read_recipe("feat-r1")
                .unwrap()
                .tags
                .contains(&"Vegetarian".to_string())
        );

        // #1 Admin OAuth Clients list & #9 MCP Activity Feed
        let clients_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/admin/oauth/clients")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clients_res.status(), StatusCode::OK);

        let act_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/admin/mcp/activity")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(act_res.status(), StatusCode::OK);
        let act_json = json_body(act_res).await;
        assert!(act_json["count"].as_u64().unwrap() >= 2);
        assert!(
            act_json["entries"][0]["user_email"]
                .as_str()
                .is_some_and(|s| s.contains('@'))
        );

        // Checking off a meal plan item automatically creates a cook log entry
        let add_mp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/meal-plan")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"recipe_ids":["feat-r1"]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(add_mp.status(), StatusCode::NO_CONTENT);

        let toggle_mp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/meal-plan/toggle")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"recipe_id":"feat-r1"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(toggle_mp.status(), StatusCode::NO_CONTENT);

        let logs_after_toggle = storage::list_cook_logs("feat-r1", &admin.id);
        assert!(
            logs_after_toggle
                .iter()
                .any(|e| e.note == "Marked as made from meal plan")
        );

        // Unticking the meal plan item removes the auto-logged cook history entry
        let untoggle_mp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/meal-plan/toggle")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"recipe_id":"feat-r1"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(untoggle_mp.status(), StatusCode::NO_CONTENT);

        let logs_after_untoggle = storage::list_cook_logs("feat-r1", &admin.id);
        assert!(
            !logs_after_untoggle
                .iter()
                .any(|e| e.note == "Marked as made from meal plan")
        );

        // Tag delete removes tag case-insensitively from modifiable recipes
        let del_tag_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/tags/delete")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"tag":"vegetarian"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_tag_res.status(), StatusCode::OK);
        let del_tag_json = json_body(del_tag_res).await;
        assert_eq!(del_tag_json["updated_recipes"], 1);
        assert!(
            !storage::read_recipe("feat-r1")
                .unwrap()
                .tags
                .iter()
                .any(|t| t.eq_ignore_ascii_case("vegetarian"))
        );
    }

    #[tokio::test]
    async fn test_direct_user_to_user_recipe_sharing() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());
        let admin = storage::list_users()
            .into_iter()
            .find(|u| u.is_admin)
            .unwrap();
        let bob_id = "bob-share-id";
        save_test_user(bob_id, "bob-share@example.com");
        let (_, bob_token) = storage::create_user_api_token(bob_id, "bob-tok").unwrap();

        let priv_recipe = Recipe {
            id: "alice-secret-share".to_string(),
            title: "Secret Family Stew".to_string(),
            markdown: "Simmer quietly".to_string(),
            is_public: false,
            owner_id: admin.id.clone(),
            ..Default::default()
        };
        storage::save_recipe(&priv_recipe).unwrap();

        // Bob cannot view before sharing
        let before = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/recipes/alice-secret-share")
                    .header("Authorization", format!("Bearer {bob_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(before.status(), StatusCode::FORBIDDEN);

        // User directory lists Bob for Admin
        let dir_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/users/directory")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dir_res.status(), StatusCode::OK);
        let dir_json = json_body(dir_res).await;
        assert!(
            dir_json["users"]
                .as_array()
                .unwrap()
                .iter()
                .any(|u| u["email"] == "bob-share@example.com")
        );

        // Share directly with Bob
        let share_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/recipes/alice-secret-share/user-shares")
                    .header("Content-Type", "application/json")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::from(r#"{"email":"bob-share@example.com"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(share_res.status(), StatusCode::CREATED);

        // Bob sees it in list_recipes with shared_with_me: true
        let list_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/recipes")
                    .header("Authorization", format!("Bearer {bob_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_res.status(), StatusCode::OK);
        let list_json = json_body(list_res).await;
        let found = list_json["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == "alice-secret-share")
            .expect("shared recipe visible to Bob");
        assert_eq!(found["shared_with_me"], true);

        // Bob can fetch full recipe detail
        let detail_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/recipes/alice-secret-share")
                    .header("Authorization", format!("Bearer {bob_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(detail_res.status(), StatusCode::OK);

        // Revoke share
        let unshare_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/recipes/alice-secret-share/user-shares/{bob_id}"))
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unshare_res.status(), StatusCode::NO_CONTENT);

        // Bob is blocked again
        let after = app
            .oneshot(
                Request::builder()
                    .uri("/recipes/alice-secret-share")
                    .header("Authorization", format!("Bearer {bob_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(after.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn test_admin_logs_audit_settings_and_backups() {
        let state = test_state();
        state
            .log_buffer
            .push("INFO", "test::target", "Sample diagnostic log line");
        let app = router(state.clone()).with_state(state);

        // Save previous OIDC settings so we restore cleanly after testing
        let prev_secret = storage::get_setting("oidc_client_secret");
        let prev_provider = storage::get_setting("oidc_provider_name");

        // 1. GET /admin/logs returns pushed entry; DELETE /admin/logs clears and audits
        let get_logs_req = Request::builder()
            .method("GET")
            .uri("/admin/logs?limit=50")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let get_logs_res = app.clone().oneshot(get_logs_req).await.unwrap();
        assert_eq!(get_logs_res.status(), StatusCode::OK);
        let logs_body = json_body(get_logs_res).await;
        assert!(
            logs_body["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["message"] == "Sample diagnostic log line")
        );

        let del_logs_req = Request::builder()
            .method("DELETE")
            .uri("/admin/logs")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let del_logs_res = app.clone().oneshot(del_logs_req).await.unwrap();
        assert_eq!(del_logs_res.status(), StatusCode::OK);

        // 2. PUT/GET /admin/settings masks OIDC client secret
        let raw_secret = "super-secret-value-123456";
        let put_settings_req = Request::builder()
            .method("PUT")
            .uri("/admin/settings")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "oidc_provider_name": "Pocket ID Test",
                    "oidc_client_secret": raw_secret
                })
                .to_string(),
            ))
            .unwrap();
        let put_settings_res = app.clone().oneshot(put_settings_req).await.unwrap();
        assert_eq!(put_settings_res.status(), StatusCode::OK);
        let put_body = json_body(put_settings_res).await;
        assert_eq!(put_body["oidc_client_secret_configured"], true);
        let masked = put_body["oidc_client_secret_masked"].as_str().unwrap();
        assert!(masked.contains("••••"));
        assert!(!masked.contains(raw_secret));

        let get_settings_req = Request::builder()
            .method("GET")
            .uri("/admin/settings")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let get_settings_res = app.clone().oneshot(get_settings_req).await.unwrap();
        assert_eq!(get_settings_res.status(), StatusCode::OK);
        let get_settings_body = json_body(get_settings_res).await;
        assert_eq!(get_settings_body["oidc_provider_name"], "Pocket ID Test");
        assert_eq!(get_settings_body["oidc_client_secret_masked"], masked);

        // 3. POST/GET/DELETE /admin/backups
        let create_bkp_req = Request::builder()
            .method("POST")
            .uri("/admin/backups")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let create_bkp_res = app.clone().oneshot(create_bkp_req).await.unwrap();
        assert_eq!(create_bkp_res.status(), StatusCode::CREATED);
        let bkp_body = json_body(create_bkp_res).await;
        let filename = bkp_body["filename"].as_str().unwrap().to_string();
        assert!(filename.ends_with(".db"));

        let list_bkp_req = Request::builder()
            .method("GET")
            .uri("/admin/backups")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let list_bkp_res = app.clone().oneshot(list_bkp_req).await.unwrap();
        assert_eq!(list_bkp_res.status(), StatusCode::OK);
        let list_bkp_body = json_body(list_bkp_res).await;
        assert!(
            list_bkp_body["backups"]
                .as_array()
                .unwrap()
                .iter()
                .any(|b| b["filename"] == filename)
        );

        let del_bkp_req = Request::builder()
            .method("DELETE")
            .uri(format!("/admin/backups/{filename}"))
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let del_bkp_res = app.clone().oneshot(del_bkp_req).await.unwrap();
        assert_eq!(del_bkp_res.status(), StatusCode::OK);

        // 4. GET /admin/audit-logs includes the recorded admin actions
        let audit_req = Request::builder()
            .method("GET")
            .uri("/admin/audit-logs?limit=50")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let audit_res = app.oneshot(audit_req).await.unwrap();
        assert_eq!(audit_res.status(), StatusCode::OK);
        let audit_body = json_body(audit_res).await;
        let entries = audit_body["entries"].as_array().expect("entries array");
        assert!(entries.iter().any(|e| e["action"] == "logs.clear"));
        assert!(
            entries
                .iter()
                .any(|e| e["action"] == "settings.oidc_update")
        );
        assert!(entries.iter().any(|e| e["action"] == "backup.create"));
        assert!(entries.iter().any(|e| e["action"] == "backup.delete"));

        // Restore previous settings
        match prev_secret {
            Some(v) => {
                let _ = storage::set_setting("oidc_client_secret", &v);
            }
            None => {
                let _ = storage::delete_setting("oidc_client_secret");
            }
        }
        match prev_provider {
            Some(v) => {
                let _ = storage::set_setting("oidc_provider_name", &v);
            }
            None => {
                let _ = storage::delete_setting("oidc_provider_name");
            }
        }
    }

    #[tokio::test]
    async fn test_admin_scheduled_jobs_api() {
        let state = test_state();
        let app = router(state.clone()).with_state(state);

        // List jobs (should contain sqlite_backup defaulting to 24h)
        let list_req = Request::builder()
            .method("GET")
            .uri("/admin/jobs")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let list_res = app.clone().oneshot(list_req).await.unwrap();
        assert_eq!(list_res.status(), StatusCode::OK);
        let body = json_body(list_res).await;
        let jobs = body["jobs"].as_array().expect("jobs array");
        assert!(jobs.iter().any(|j| {
            j["id"] == "sqlite_backup" && j["enabled"] == true && j["interval_hours"] == 24
        }));

        // Update interval and enabled flag
        let put_req = Request::builder()
            .method("PUT")
            .uri("/admin/jobs/sqlite_backup")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .header("Content-Type", "application/json")
            .body(Body::from(r#"{"enabled":false,"interval_hours":12}"#))
            .unwrap();
        let put_res = app.clone().oneshot(put_req).await.unwrap();
        assert_eq!(put_res.status(), StatusCode::OK);
        let put_body = json_body(put_res).await;
        assert_eq!(put_body["enabled"], false);
        assert_eq!(put_body["interval_hours"], 12);

        // Trigger immediate run
        let run_req = Request::builder()
            .method("POST")
            .uri("/admin/jobs/sqlite_backup/run")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let run_res = app.clone().oneshot(run_req).await.unwrap();
        assert_eq!(run_res.status(), StatusCode::OK);
        let run_body = json_body(run_res).await;
        assert_eq!(run_body["last_status"], "ok");
        assert!(run_body["last_duration_ms"].as_i64().is_some());

        // Fetch logs for the job run
        let logs_req = Request::builder()
            .method("GET")
            .uri("/admin/jobs/sqlite_backup/logs?limit=10")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let logs_res = app.clone().oneshot(logs_req).await.unwrap();
        assert_eq!(logs_res.status(), StatusCode::OK);
        let logs_body = json_body(logs_res).await;
        assert_eq!(logs_body["job_id"], "sqlite_backup");
        let logs = logs_body["logs"].as_array().expect("logs array");
        assert!(!logs.is_empty());
        assert_eq!(logs[0]["status"], "ok");
        assert!(logs[0]["trigger"].as_str().unwrap().contains('@'));

        // Clear logs for the job
        let clear_req = Request::builder()
            .method("DELETE")
            .uri("/admin/jobs/sqlite_backup/logs")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let clear_res = app.clone().oneshot(clear_req).await.unwrap();
        assert_eq!(clear_res.status(), StatusCode::OK);

        // Reset processed queue for recipe_nutrition_backfill
        let reset_q_req = Request::builder()
            .method("POST")
            .uri("/admin/jobs/recipe_nutrition_backfill/reset")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let reset_q_res = app.clone().oneshot(reset_q_req).await.unwrap();
        assert_eq!(reset_q_res.status(), StatusCode::OK);
        assert!(
            logs[0]["summary"]
                .as_str()
                .unwrap()
                .contains("Created backup")
        );

        // Restore default 24h enabled state
        let reset_req = Request::builder()
            .method("PUT")
            .uri("/admin/jobs/sqlite_backup")
            .header("Authorization", format!("Bearer {TEST_TOKEN}"))
            .header("Content-Type", "application/json")
            .body(Body::from(r#"{"enabled":true,"interval_hours":24}"#))
            .unwrap();
        let reset_res = app.oneshot(reset_req).await.unwrap();
        assert_eq!(reset_res.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn test_combustion_live_ingest_archive_and_clear() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());
        let uid = format!("probe-api-{}", uuid::Uuid::new_v4().as_simple());
        save_test_user(&uid, &format!("{uid}@example.com"));
        let cookie = session_cookie(&state, &uid);
        let probe_id = format!("p-{}", uuid::Uuid::new_v4().as_simple());
        let base_ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64
            - 120;

        // Unauthorized rejected
        let unauth = Request::builder()
            .method("POST")
            .uri("/combustion/live")
            .header("Content-Type", "application/json")
            .body(Body::from("{}"))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(unauth).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );

        // Push batch readings
        let push_body = serde_json::json!({
            "probe_id": probe_id,
            "readings": [
                { "probe_id": probe_id, "timestamp_sec": base_ts as f64, "core_c": 45.0, "surface_c": 60.0, "ambient_c": 180.0 },
                { "probe_id": probe_id, "timestamp_sec": (base_ts + 30) as f64, "core_c": 52.5, "surface_c": 68.0, "ambient_c": 182.0 }
            ]
        });
        let push_req = Request::builder()
            .method("POST")
            .uri("/combustion/live")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(push_body.to_string()))
            .unwrap();
        let push_res = app.clone().oneshot(push_req).await.unwrap();
        assert_eq!(push_res.status(), StatusCode::OK);

        // GET with after_ts
        let get_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/combustion/live?probe_id={probe_id}&after_ts={base_ts}"
            ))
            .header("Cookie", &cookie)
            .body(Body::empty())
            .unwrap();
        let get_res = app.clone().oneshot(get_req).await.unwrap();
        assert_eq!(get_res.status(), StatusCode::OK);
        let get_json: serde_json::Value =
            serde_json::from_slice(&get_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(get_json["probes"].as_array().unwrap().len(), 1);

        // Archive to unassigned cook log
        let arch_req = Request::builder()
            .method("POST")
            .uri("/combustion/live")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({ "probe_id": probe_id, "action": "archive" }).to_string(),
            ))
            .unwrap();
        let arch_res = app.clone().oneshot(arch_req).await.unwrap();
        assert_eq!(arch_res.status(), StatusCode::OK);
        let arch_json: serde_json::Value =
            serde_json::from_slice(&arch_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let log_id = arch_json["cook_log"]["id"].as_str().unwrap().to_string();
        if let Some(csv_url) = arch_json["csv_url"].as_str() {
            let fname = csv_url.trim_start_matches("/uploads/");
            let _ = std::fs::remove_file(std::path::Path::new("data/uploads").join(fname));
        }

        // Clear
        let clear_req = Request::builder()
            .method("POST")
            .uri("/combustion/live")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({ "probe_id": probe_id, "action": "clear" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(clear_req).await.unwrap().status(),
            StatusCode::OK
        );

        let _ = storage::delete_cook_log(&log_id, &uid);
        let _ = storage::delete_user(&uid);
    }

    #[tokio::test]
    async fn test_password_mfa_unlink_and_cook_log_made_at_api() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());
        let uid = format!("sec-api-{}", uuid::Uuid::new_v4().as_simple());
        let email = format!("{uid}@example.com");
        let pw_hash = bcrypt::hash("old-password-123", 4).unwrap();
        storage::save_user(&crate::models::User {
            id: uid.clone(),
            email: email.clone(),
            password_hash: pw_hash,
            created_at: "".to_string(),
            is_admin: false,
        })
        .unwrap();
        let cookie = session_cookie(&state, &uid);

        // Short password rejected
        let short_req = Request::builder()
            .method("POST")
            .uri("/user/password")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({ "current_password": "old-password-123", "new_password": "123" })
                    .to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(short_req).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );

        // Wrong current password rejected
        let wrong_req = Request::builder()
            .method("POST")
            .uri("/user/password")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({ "current_password": "wrong-password", "new_password": "new-password-456" })
                    .to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(wrong_req).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );

        // Valid password change
        let ok_req = Request::builder()
            .method("POST")
            .uri("/user/password")
            .header("Cookie", &cookie)
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({ "current_password": "old-password-123", "new_password": "new-password-456" })
                    .to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(ok_req).await.unwrap().status(),
            StatusCode::OK
        );

        // MFA status -> setup -> invalid enable -> valid enable -> invalid disable -> recovery disable
        let st_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/user/mfa/status")
                    .header("Cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_res.status(), StatusCode::OK);

        let setup_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/user/mfa/setup")
                    .header("Cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(setup_res.status(), StatusCode::OK);
        let setup_json: serde_json::Value =
            serde_json::from_slice(&setup_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let secret = setup_json["secret"].as_str().unwrap().to_string();

        // Invalid code fails
        let bad_en = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/user/mfa/enable")
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"code":"000000"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_en.status(), StatusCode::BAD_REQUEST);

        // Valid TOTP code enables MFA
        let totp = crate::mfa::build_totp(&secret, &email, "RustRecipes").unwrap();
        let code = totp.generate_current().unwrap();
        let good_en = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/user/mfa/enable")
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(serde_json::json!({ "code": code }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(good_en.status(), StatusCode::OK);
        let en_json: serde_json::Value =
            serde_json::from_slice(&good_en.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let recovery_code = en_json["recovery_codes"][0].as_str().unwrap().to_string();

        // Invalid disable fails
        let bad_dis = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/user/mfa/disable")
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"code":"not-a-valid-code"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_dis.status(), StatusCode::BAD_REQUEST);

        // Recovery code disables MFA
        let good_dis = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/user/mfa/disable")
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "code": recovery_code }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(good_dis.status(), StatusCode::OK);

        // Linked account unlink (has password so allowed)
        storage::link_account(&uid, "oidc", &format!("sub-{uid}"), &email).unwrap();
        let acc_id = storage::list_linked_accounts(&uid)[0].id.clone();
        let unlink_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/user/linked-accounts/{acc_id}"))
                    .header("Cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unlink_res.status(), StatusCode::NO_CONTENT);

        // Cook log PATCH with made_at
        let rid = format!("cook-date-{}", uuid::Uuid::new_v4().as_simple());
        storage::save_recipe(&Recipe {
            id: rid.clone(),
            title: "Date Edit Soup".to_string(),
            owner_id: uid.clone(),
            is_public: false,
            ..Default::default()
        })
        .unwrap();
        let log = storage::add_cook_log(&rid, &uid, Some(3), "Made it").unwrap();
        let backdated = log.made_at - 5 * 86_400;

        // Invalid made_at <= 0 rejected
        let bad_date = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "rating": 4, "note": "bad", "made_at": -5 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_date.status(), StatusCode::BAD_REQUEST);

        // Valid made_at updates DB
        let ok_date = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "rating": 5, "note": "Updated date", "made_at": backdated })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_date.status(), StatusCode::OK);
        let updated_logs = storage::list_cook_logs(&rid, &uid);
        assert_eq!(updated_logs[0].made_at, backdated);
        assert_eq!(updated_logs[0].rating, Some(5));

        // Cook log PATCH with pull_temp_c (recalculates carryover_c, preserves when omitted, clears on null)
        let probe_log = storage::add_cook_log_with_meta(
            &rid,
            &uid,
            Some(5),
            "Lamb test",
            &storage::CookLogMeta {
                combustion_csv: None,
                cook_duration_sec: Some(3809),
                rest_duration_sec: Some(490),
                pull_temp_c: Some(59.9),
                peak_temp_c: Some(65.4),
                carryover_c: Some(5.5),
                cook_source: Some("Air Fryer".to_string()),
                cook_temp_c: Some(190.0),
                ..Default::default()
            },
        )
        .unwrap();

        let bad_pull = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", probe_log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "rating": 5, "note": "bad pull", "pull_temp_c": 500.0 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_pull.status(), StatusCode::BAD_REQUEST);

        let set_pull = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", probe_log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "rating": 5,
                            "note": "fixed pull",
                            "pull_temp_c": 51.0,
                            "cook_source": "Convection Oven",
                            "cook_temp_c": 200.0,
                            "cook_duration_sec": 4500,
                            "outcome": "Best Yet",
                            "cut_weight": "1.8 kg",
                            "fuel_setup": "Oak + Hickory",
                            "cook_photo": "/uploads/test-cook.png"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(set_pull.status(), StatusCode::OK);
        let after_set = storage::list_cook_logs(&rid, &uid)
            .into_iter()
            .find(|e| e.id == probe_log.id)
            .unwrap();
        assert_eq!(after_set.pull_temp_c, Some(51.0));
        assert_eq!(after_set.carryover_c, Some(14.4));
        assert_eq!(after_set.cook_source.as_deref(), Some("Convection Oven"));
        assert_eq!(after_set.cook_temp_c, Some(200.0));
        assert_eq!(after_set.cook_duration_sec, Some(4500));
        assert_eq!(after_set.outcome.as_deref(), Some("Best Yet"));
        assert_eq!(after_set.cut_weight.as_deref(), Some("1.8 kg"));
        assert_eq!(after_set.fuel_setup.as_deref(), Some("Oak + Hickory"));
        assert_eq!(
            after_set.cook_photo.as_deref(),
            Some("/uploads/test-cook.png")
        );

        // Reject unsafe SVG cook_photo and path traversal
        for bad_photo in [
            "/uploads/xss.svg",
            "/uploads/../secret.png",
            "https://evil.example/a.png",
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("PATCH")
                        .uri(format!("/recipes/{rid}/cook-log/{}", probe_log.id))
                        .header("Cookie", &cookie)
                        .header("Content-Type", "application/json")
                        .body(Body::from(
                            serde_json::json!({ "rating": 5, "note": "bad photo", "cook_photo": bad_photo })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for {bad_photo}"
            );
        }

        let bad_dur = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", probe_log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "rating": 5, "note": "too long", "cook_duration_sec": 999999 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_dur.status(), StatusCode::BAD_REQUEST);

        let bad_cook_temp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", probe_log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "rating": 5, "note": "too hot", "cook_temp_c": 999.0 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_cook_temp.status(), StatusCode::BAD_REQUEST);

        // Omitting pull_temp_c/cook_source/cook_temp_c preserves existing values
        let omit_pull = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", probe_log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "rating": 4, "note": "keep pull" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(omit_pull.status(), StatusCode::OK);
        let after_omit = storage::list_cook_logs(&rid, &uid)
            .into_iter()
            .find(|e| e.id == probe_log.id)
            .unwrap();
        assert_eq!(after_omit.pull_temp_c, Some(51.0));
        assert_eq!(after_omit.carryover_c, Some(14.4));
        assert_eq!(after_omit.cook_source.as_deref(), Some("Convection Oven"));
        assert_eq!(after_omit.cook_temp_c, Some(200.0));

        // Passing null clears pull_temp_c, carryover_c, cook_source, and cook_temp_c
        let clear_pull = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/recipes/{rid}/cook-log/{}", probe_log.id))
                    .header("Cookie", &cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "rating": 4,
                            "note": "clear pull",
                            "pull_temp_c": null,
                            "cook_source": null,
                            "cook_temp_c": null
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clear_pull.status(), StatusCode::OK);
        let after_clear = storage::list_cook_logs(&rid, &uid)
            .into_iter()
            .find(|e| e.id == probe_log.id)
            .unwrap();
        assert_eq!(after_clear.pull_temp_c, None);
        assert_eq!(after_clear.carryover_c, None);
        assert_eq!(after_clear.cook_source, None);
        assert_eq!(after_clear.cook_temp_c, None);

        let _ = storage::delete_recipe(&rid);
        let _ = storage::delete_user(&uid);
    }

    #[tokio::test]
    async fn test_admin_users_tags_export_import_backups_and_smtp() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());
        let non_admin_id = format!("nonadmin-{}", uuid::Uuid::new_v4().as_simple());
        save_test_user(&non_admin_id, &format!("{non_admin_id}@example.com"));
        let non_admin_cookie = session_cookie(&state, &non_admin_id);

        // Non-admin forbidden
        let forbid = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/admin/users")
                    .header("Cookie", &non_admin_cookie)
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "email": "x@example.com", "password": "password123" })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(forbid.status(), StatusCode::FORBIDDEN);

        // Admin create user + duplicate check + role update
        let new_email = format!("adm-new-{}@example.com", uuid::Uuid::new_v4().as_simple());
        let create_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/admin/users")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "email": new_email, "password": "password123", "is_admin": false })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_res.status(), StatusCode::CREATED);
        let created_json: serde_json::Value =
            serde_json::from_slice(&create_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let created_id = created_json["id"].as_str().unwrap().to_string();

        let dup_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/admin/users")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "email": new_email, "password": "password123" })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_ne!(dup_res.status(), StatusCode::CREATED);

        let role_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/admin/users/{created_id}/role"))
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"is_admin":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(role_res.status(), StatusCode::OK);

        // Rename tag API (validation + success)
        let bad_tag = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/tags/rename")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"from_tag":"","to_tag":"new"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_tag.status(), StatusCode::BAD_REQUEST);

        let tag_a = format!("oldtag-{}", uuid::Uuid::new_v4().as_simple());
        let tag_b = format!("newtag-{}", uuid::Uuid::new_v4().as_simple());
        let rid = format!("tag-ren-{}", uuid::Uuid::new_v4().as_simple());
        let admin = storage::find_user_by_email("admin@example.com").unwrap();
        storage::save_recipe(&Recipe {
            id: rid.clone(),
            title: "Tag Rename Test".to_string(),
            owner_id: admin.id.clone(),
            tags: vec![tag_a.clone()],
            is_public: true,
            ..Default::default()
        })
        .unwrap();
        let ren_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/tags/rename")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "from_tag": tag_a, "to_tag": tag_b }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ren_res.status(), StatusCode::OK);
        assert!(storage::read_recipe(&rid).unwrap().tags.contains(&tag_b));

        // Admin export ZIP
        let exp_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/admin/export/recipes")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exp_res.status(), StatusCode::OK);
        let zip_bytes = exp_res.into_body().collect().await.unwrap().to_bytes();
        assert!(zip_bytes.starts_with(b"PK"));

        // Admin import ZIP: malformed rejected + valid round-trip accepted
        let mp = |boundary: &str, data: &[u8]| {
            let mut body = Vec::new();
            body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
            body.extend_from_slice(
                b"Content-Disposition: form-data; name=\"file\"; filename=\"recipes.zip\"\r\n",
            );
            body.extend_from_slice(b"Content-Type: application/zip\r\n\r\n");
            body.extend_from_slice(data);
            body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
            body
        };
        let bad_imp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/admin/import/recipes")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header(
                        "Content-Type",
                        "multipart/form-data; boundary=----zipbound1",
                    )
                    .body(Body::from(mp("----zipbound1", b"not-a-zip")))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_imp.status(), StatusCode::BAD_REQUEST);

        let good_imp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/admin/import/recipes")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header(
                        "Content-Type",
                        "multipart/form-data; boundary=----zipbound2",
                    )
                    .body(Body::from(mp("----zipbound2", &zip_bytes)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(good_imp.status(), StatusCode::OK);

        // Admin download/restore backup error guards
        let dl_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/admin/backups/nonexistent-999.db")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            dl_bad.status() == StatusCode::NOT_FOUND || dl_bad.status() == StatusCode::BAD_REQUEST
        );

        let rs_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/admin/backups/not-a-db.txt/restore")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rs_bad.status(), StatusCode::BAD_REQUEST);

        // Admin test SMTP (disabled/unconfigured returns 200 with ok:false)
        let smtp_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/admin/settings/smtp/test")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"to_email":"admin@example.com"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(smtp_res.status(), StatusCode::OK);
        let smtp_json: serde_json::Value =
            serde_json::from_slice(&smtp_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(smtp_json["ok"], false);

        let _ = storage::delete_recipe(&rid);
        let _ = storage::delete_user(&created_id);
        let _ = storage::delete_user(&non_admin_id);
    }

    #[tokio::test]
    async fn test_api_recipe_cook_and_pull_temps_crud_and_validation() {
        let state = test_state();
        let app = router(state.clone()).with_state(state.clone());
        // Create recipe with desired cook & pull temp
        let create_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/recipes")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "title": "API Temp Test Roast",
                            "ingredients": ["1kg lamb leg"],
                            "markdown": "1. Roast until pull temp.",
                            "desired_cook_temp_c": 60.0,
                            "pull_temp_c": 51.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_res.status(), StatusCode::CREATED);
        let created: serde_json::Value =
            serde_json::from_slice(&create_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let rid = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["desired_cook_temp_c"], 60.0);
        assert_eq!(created["pull_temp_c"], 51.0);

        // Summary list includes both fields
        let list_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/recipes")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_res.status(), StatusCode::OK);
        let list_json: serde_json::Value =
            serde_json::from_slice(&list_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let summary = list_json["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == rid)
            .unwrap();
        assert_eq!(summary["desired_cook_temp_c"], 60.0);
        assert_eq!(summary["pull_temp_c"], 51.0);

        // Detail endpoint includes both fields
        let get_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/recipes/{rid}"))
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_res.status(), StatusCode::OK);
        let detail: serde_json::Value =
            serde_json::from_slice(&get_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(detail["desired_cook_temp_c"], 60.0);
        assert_eq!(detail["pull_temp_c"], 51.0);

        // PUT clearing both to null
        let put_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/recipes/{rid}"))
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "title": "API Temp Test Roast",
                            "ingredients": ["1kg lamb leg"],
                            "markdown": "1. Roast until pull temp.",
                            "desired_cook_temp_c": null,
                            "pull_temp_c": null
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_res.status(), StatusCode::OK);
        let updated: serde_json::Value =
            serde_json::from_slice(&put_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(updated["desired_cook_temp_c"].is_null());
        assert!(updated["pull_temp_c"].is_null());

        // Validation rejects out-of-range temps
        for bad in [-1.0, 301.0] {
            let bad_res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/recipes")
                        .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                        .header("Content-Type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "title": "Invalid Temp Recipe",
                                "markdown": "1. Nope.",
                                "pull_temp_c": bad
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_res.status(), StatusCode::BAD_REQUEST);
        }

        // Bulk update sets valid temps and rejects invalid temp
        let bulk_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/recipes/bulk-update")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "recipes": [
                                {
                                    "id": rid,
                                    "desired_cook_temp_c": 63.0,
                                    "pull_temp_c": 57.0
                                }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bulk_res.status(), StatusCode::OK);
        let after_bulk = storage::read_recipe(&rid).unwrap();
        assert_eq!(after_bulk.desired_cook_temp_c, Some(63.0));
        assert_eq!(after_bulk.pull_temp_c, Some(57.0));

        let bulk_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/recipes/bulk-update")
                    .header("Authorization", format!("Bearer {TEST_TOKEN}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "recipes": [
                                {
                                    "id": rid,
                                    "pull_temp_c": 350.0
                                }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bulk_bad.status(), StatusCode::OK);
        let bulk_bad_json: serde_json::Value =
            serde_json::from_slice(&bulk_bad.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(bulk_bad_json["failed_count"], 1);

        let _ = storage::delete_recipe(&rid);
    }
}
