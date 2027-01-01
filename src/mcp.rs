//! MCP (Model Context Protocol) server: Streamable HTTP transport, JSON-RPC 2.0 over
//! `POST /mcp` (and `POST /api/v1/mcp`).
//!
//! Hand-rolled (no external SDK). Authenticates via the same Bearer API token
//! (`API_TOKEN` or user-scoped `rm_...` token) or session cookie as the REST API.

use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use axum_extra::extract::cookie::PrivateCookieJar;
use serde_json::{Value, json};

use crate::{AppState, models::Recipe, storage};

const DESSERT_TAGS: &[&str] = &[
    "dessert",
    "desserts",
    "pudding",
    "puddings",
    "sweet",
    "sweets",
    "sweet treat",
    "sweet treats",
    "cake",
    "cakes",
    "cupcake",
    "cupcakes",
    "cookie",
    "cookies",
    "brownie",
    "brownies",
    "cheesecake",
    "cheesecakes",
    "ice cream",
    "ice-cream",
    "gelato",
    "sorbet",
    "tiramisu",
    "mousse",
    "crumble",
    "crumbles",
    "biscuit",
    "biscuits",
    "fudge",
    "candy",
    "confectionery",
    "patisserie",
    "scone",
    "scones",
    "flapjack",
    "flapjacks",
    "muffin",
    "muffins",
    "sweet pastry",
    "dessert pie",
    "sweet tart",
    "fruit tart",
    "lemon tart",
    "chocolate tart",
];

const SAVORY_COURSE_TAGS: &[&str] = &[
    "dinner",
    "main",
    "main course",
    "entree",
    "lunch",
    "savory",
    "savoury",
    "starter",
    "appetizer",
    "side",
    "soup",
    "salad",
];

static DESSERT_TITLE_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(
        r"(?i)\b(?:cheesecakes?|brownies?|cupcakes?|tiramisu|panna cotta|cr[eè]me br[uû]l[eé]e|ice cream|gelato|sorbet|milkshakes?|sundaes?|parfaits?|meringues?|pavlova|macarons?|truffles?|fudge|flapjacks?|shortbread|gingerbread|lemon drizzle|victoria sponge|sponge cake|banana bread|sticky toffee pudding|bread and butter pudding|rice pudding|chocolate mousse|crumbles?|(?:apple|cherry|pecan|pumpkin|key lime|banoffee|blueberry|rhubarb|peach|lemon meringue|chocolate|berry) pie|(?:bakewell|treacle|lemon|chocolate|fruit|custard|jam|berry) tart|cookies?|scones?|doughnuts?|donuts?|churros?|profiteroles?|eclairs?|baklava|clafoutis|cobbler|affogato|cannoli|blondies?|rocky road|eton mess|trifle|tarte tatin|chocolate fondant|red velvet|cinnamon rolls?)\b",
    )
    .expect("valid dessert title regex")
});

static CAKE_TITLE_RE: std::sync::LazyLock<regex::Regex> =
    std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)\bcakes?\b").expect("valid cake regex"));

static SAVORY_CAKE_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(
        r"(?i)\b(?:fish|crab|potato|rice|oat|pan|corn|polenta|salmon|cod|tuna|bean|lentil|veggie|vegetable|chickpea)\s+cakes?\b|\boatcakes?\b|\bpancakes?\b",
    )
    .expect("valid savory cake regex")
});

pub(crate) fn is_dessert_recipe(recipe: &Recipe) -> bool {
    let tags: Vec<String> = recipe
        .tags
        .iter()
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    if tags
        .iter()
        .any(|t| t.contains("dessert") || DESSERT_TAGS.contains(&t.as_str()))
    {
        return true;
    }
    if tags
        .iter()
        .any(|t| SAVORY_COURSE_TAGS.contains(&t.as_str()))
    {
        return false;
    }
    let title = recipe.title.trim();
    if DESSERT_TITLE_RE.is_match(title) {
        return true;
    }
    if CAKE_TITLE_RE.is_match(title) && !SAVORY_CAKE_RE.is_match(title) {
        return true;
    }
    false
}

/// MCP revisions supporting the `initialize` handshake, newest first.
pub const SUPPORTED_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
pub const PARSE_ERROR: i64 = -32700;
pub const INVALID_REQUEST: i64 = -32600;
pub const METHOD_NOT_FOUND: i64 = -32601;
pub const INVALID_PARAMS: i64 = -32602;

struct RpcError {
    code: i64,
    message: String,
}

impl RpcError {
    fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    fn params(message: impl Into<String>) -> Self {
        Self::new(INVALID_PARAMS, message)
    }
}

fn json_response(status: StatusCode, value: Value) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "application/json")],
        value.to_string(),
    )
        .into_response()
}

fn rpc_ok(id: Value, result: Value) -> Response {
    json_response(
        StatusCode::OK,
        json!({"jsonrpc": "2.0", "id": id, "result": result}),
    )
}

fn rpc_err(id: Value, code: i64, message: impl Into<String>) -> Response {
    json_response(
        StatusCode::OK,
        json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message.into()}}),
    )
}

fn tool_text(value: &Value) -> Value {
    json!({
        "content": [{
            "type": "text",
            "text": serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
        }],
        "isError": false
    })
}

fn tool_error(msg: impl Into<String>) -> Value {
    json!({
        "content": [{
            "type": "text",
            "text": msg.into()
        }],
        "isError": true
    })
}

/// `GET /mcp`: server-initiated SSE streams are not offered.
pub async fn mcp_get_not_allowed() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        [(header::ALLOW, "POST")],
        "",
    )
        .into_response()
}

#[derive(Clone)]
struct McpCaller {
    id: String,
    email: String,
    is_admin: bool,
    auth_method: &'static str,
}

fn can_view_recipe(caller: Option<&McpCaller>, recipe: &Recipe) -> bool {
    if recipe.is_public {
        return true;
    }
    let Some(c) = caller else {
        return false;
    };
    c.is_admin || recipe.owner_id == c.id || storage::is_recipe_shared_with_user(&recipe.id, &c.id)
}

fn load_viewable_recipe_for_caller(caller: Option<&McpCaller>, id: &str) -> Option<Recipe> {
    let uid = caller.map(|c| c.id.as_str());
    let recipe = storage::read_recipe_for_user(id, uid)?;
    if can_view_recipe(caller, &recipe) {
        Some(recipe)
    } else {
        None
    }
}

fn resolve_caller(state: &AppState, headers: &HeaderMap) -> Option<McpCaller> {
    // 1. Bearer token (env API_TOKEN, user-scoped DB token, or OAuth access token)
    if let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = auth.strip_prefix("Bearer ").map(str::trim) {
            if !token.is_empty() {
                if let Some(ref env_tok) = state.api_token {
                    if storage::ct_eq(token.as_bytes(), env_tok.as_bytes()) {
                        let (admin_id, admin_email) = storage::list_users()
                            .into_iter()
                            .find(|u| u.is_admin)
                            .map(|u| (u.id, u.email))
                            .unwrap_or_else(|| {
                                ("api-token-admin".to_string(), "api-token-admin".to_string())
                            });
                        return Some(McpCaller {
                            id: admin_id,
                            email: admin_email,
                            is_admin: true,
                            auth_method: "env_token",
                        });
                    }
                }
                if let Some(user) = storage::find_user_by_api_token(token) {
                    return Some(McpCaller {
                        id: user.id,
                        email: user.email,
                        is_admin: user.is_admin,
                        auth_method: "api_token",
                    });
                }
                if let Some(user) = storage::find_user_by_oauth_access_token(token) {
                    return Some(McpCaller {
                        id: user.id,
                        email: user.email,
                        is_admin: user.is_admin,
                        auth_method: "oauth",
                    });
                }
            }
        }
    }

    // 2. Signed session cookie (legacy literal "true" is rejected)
    let jar: PrivateCookieJar = PrivateCookieJar::from_headers(headers, state.key.clone());
    if let Some(c) = jar.get("admin_session") {
        let val = c.value();
        if let Some(uid) = storage::resolve_session_user_id(val) {
            let (email, is_admin) = storage::find_user_by_id(&uid)
                .map(|u| (u.email, u.is_admin))
                .unwrap_or_else(|| (uid.clone(), storage::is_user_admin(&uid)));
            return Some(McpCaller {
                id: uid,
                email,
                is_admin,
                auth_method: "session_cookie",
            });
        }
    }

    None
}

/// `POST /mcp`: JSON-RPC 2.0 entry point.
pub async fn handle_mcp(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let caller = resolve_caller(&state, &headers);
    let Some(ref caller_ref) = caller else {
        tracing::warn!(
            target: "mcp",
            "MCP unauthorized request (401); returning OAuth resource_metadata challenge"
        );
        let metadata_url = crate::mcp_oauth::resource_metadata_url(&headers, state.app_base);
        let challenge = format!("Bearer resource_metadata=\"{metadata_url}\"");
        return (
            StatusCode::UNAUTHORIZED,
            [
                (header::CONTENT_TYPE, "application/json".to_string()),
                (header::WWW_AUTHENTICATE, challenge),
            ],
            json!({
                "error": "unauthorized",
                "error_description": "Authentication required. Use OAuth 2.1 or a Bearer API token."
            })
            .to_string(),
        )
            .into_response();
    };

    let value: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!(
                target: "mcp",
                user = %caller_ref.email,
                user_id = %caller_ref.id,
                auth = caller_ref.auth_method,
                "MCP parse error: {e}"
            );
            return rpc_err(Value::Null, PARSE_ERROR, format!("Parse error: {e}"));
        }
    };
    if value.is_array() {
        tracing::warn!(
            target: "mcp",
            user = %caller_ref.email,
            user_id = %caller_ref.id,
            auth = caller_ref.auth_method,
            "MCP rejected JSON-RPC batch request"
        );
        return rpc_err(
            Value::Null,
            INVALID_REQUEST,
            "JSON-RPC batch requests are not supported",
        );
    }
    let Some(obj) = value.as_object() else {
        return rpc_err(
            Value::Null,
            INVALID_REQUEST,
            "Request must be a JSON object",
        );
    };
    let id = obj.get("id").cloned().filter(|v| !v.is_null());
    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return rpc_err(
            id.unwrap_or(Value::Null),
            INVALID_REQUEST,
            "jsonrpc must be \"2.0\"",
        );
    }
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return rpc_err(id.unwrap_or(Value::Null), INVALID_REQUEST, "Missing method");
    };

    // Notifications (no id) get 202 Accepted with empty body.
    let Some(id) = id else {
        tracing::debug!(
            target: "mcp",
            method = method,
            user = %caller_ref.email,
            user_id = %caller_ref.id,
            auth = caller_ref.auth_method,
            "MCP notification received"
        );
        return StatusCode::ACCEPTED.into_response();
    };
    let params = obj.get("params").cloned().unwrap_or(Value::Null);

    let started = std::time::Instant::now();
    let outcome: Result<Value, RpcError> = match method {
        "initialize" => {
            let result = initialize_result(&params);
            let client_name = params
                .get("clientInfo")
                .and_then(|c| c.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let protocol_version = result
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            tracing::info!(
                target: "mcp",
                user = %caller_ref.email,
                user_id = %caller_ref.id,
                auth = caller_ref.auth_method,
                client = client_name,
                protocol = protocol_version,
                "MCP initialize by {}", caller_ref.email
            );
            Ok(result)
        }
        "ping" => Ok(json!({})),
        "tools/list" => {
            let tools = tool_catalog();
            tracing::info!(
                target: "mcp",
                user = %caller_ref.email,
                user_id = %caller_ref.id,
                auth = caller_ref.auth_method,
                tool_count = tools.len(),
                "MCP tools/list by {}", caller_ref.email
            );
            Ok(json!({ "tools": tools }))
        }
        "tools/call" => {
            let tool_name = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let res = tools_call(&state, caller.as_ref(), params.clone()).await;
            let elapsed_ms = started.elapsed().as_millis();
            match &res {
                Ok(val) => {
                    let is_err = val.get("isError").and_then(Value::as_bool).unwrap_or(false);
                    if is_err {
                        let msg = val
                            .get("content")
                            .and_then(Value::as_array)
                            .and_then(|a| a.first())
                            .and_then(|c| c.get("text"))
                            .and_then(Value::as_str)
                            .unwrap_or("tool error");
                        tracing::warn!(
                            target: "mcp",
                            tool = tool_name,
                            user = %caller_ref.email,
                            user_id = %caller_ref.id,
                            auth = caller_ref.auth_method,
                            elapsed_ms = elapsed_ms,
                            "MCP tool call '{tool_name}' by {} returned error: {msg}",
                            caller_ref.email
                        );
                        storage::record_mcp_activity(
                            &caller_ref.id,
                            caller_ref.auth_method,
                            "tools/call",
                            Some(tool_name),
                            msg,
                            "error",
                            Some(elapsed_ms as i64),
                        );
                    } else {
                        tracing::info!(
                            target: "mcp",
                            tool = tool_name,
                            user = %caller_ref.email,
                            user_id = %caller_ref.id,
                            auth = caller_ref.auth_method,
                            elapsed_ms = elapsed_ms,
                            "MCP tool call '{tool_name}' by {} succeeded",
                            caller_ref.email
                        );
                        storage::record_mcp_activity(
                            &caller_ref.id,
                            caller_ref.auth_method,
                            "tools/call",
                            Some(tool_name),
                            &format!("Executed {tool_name}"),
                            "ok",
                            Some(elapsed_ms as i64),
                        );
                    }
                }
                Err(e) => {
                    tracing::warn!(
                        target: "mcp",
                        tool = tool_name,
                        user = %caller_ref.email,
                        user_id = %caller_ref.id,
                        auth = caller_ref.auth_method,
                        elapsed_ms = elapsed_ms,
                        code = e.code,
                        "MCP tool call '{tool_name}' by {} RPC error: {}",
                        caller_ref.email,
                        e.message
                    );
                    storage::record_mcp_activity(
                        &caller_ref.id,
                        caller_ref.auth_method,
                        "tools/call",
                        Some(tool_name),
                        &e.message,
                        "error",
                        Some(elapsed_ms as i64),
                    );
                }
            }
            res
        }
        _ => {
            tracing::warn!(
                target: "mcp",
                method = method,
                user = %caller_ref.email,
                user_id = %caller_ref.id,
                auth = caller_ref.auth_method,
                "MCP unknown method '{method}' by {}",
                caller_ref.email
            );
            Err(RpcError::new(
                METHOD_NOT_FOUND,
                format!("Method not found: {method}"),
            ))
        }
    };

    match outcome {
        Ok(result) => rpc_ok(id, result),
        Err(e) => rpc_err(id, e.code, e.message),
    }
}

fn initialize_result(params: &Value) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    let version = match requested {
        Some(v) if SUPPORTED_VERSIONS.contains(&v) => v,
        _ => SUPPORTED_VERSIONS[0],
    };
    json!({
        "protocolVersion": version,
        "capabilities": {
            "tools": { "listChanged": false }
        },
        "serverInfo": {
            "name": "recipemanager",
            "version": crate::APP_VERSION
        },
        "instructions": "Manage recipes, meal plans, shopping lists, cooking temperatures, notes, and (for admins) logs and system stats in Recipe Manager. Mutating and user-scoped tools require a Bearer API token or signed session cookie."
    })
}

pub fn tool_catalog() -> Vec<Value> {
    vec![
        json!({
            "name": "list_recipes",
            "description": "List recipes visible to the caller with optional search, tag, or favorite filter.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "search": { "type": "string", "description": "Substring search against title, description, or ingredients." },
                    "tag": { "type": "string", "description": "Filter by tag name (case-insensitive)." },
                    "favorites_only": { "type": "boolean", "description": "If true, only return favorited recipes." },
                    "limit": { "type": "integer", "description": "Max recipes to return (default 50, max 200)." }
                }
            }
        }),
        json!({
            "name": "get_recipe",
            "description": "Get full details of a recipe by ID, including structured ingredients, steps, and markdown.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string", "description": "Recipe ID / slug." }
                }
            }
        }),
        json!({
            "name": "create_recipe",
            "description": "Create a new recipe (requires authentication).",
            "inputSchema": {
                "type": "object",
                "required": ["title", "markdown"],
                "properties": {
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "ingredients": { "type": "array", "items": { "type": "string" } },
                    "markdown": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "servings": { "type": "integer" },
                    "prep_time": { "type": "string" },
                    "cook_time": { "type": "string" },
                    "desired_cook_temp_c": { "type": "number", "description": "Optional desired final cook temperature in Celsius (0–300)." },
                    "pull_temp_c": { "type": "number", "description": "Optional probe pull temperature in Celsius (0–300)." },
                    "source_url": { "type": "string" },
                    "is_public": { "type": "boolean", "description": "Default true." }
                }
            }
        }),
        json!({
            "name": "update_recipe",
            "description": "Update an existing recipe owned by the caller (or any recipe for admins).",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "ingredients": { "type": "array", "items": { "type": "string" } },
                    "markdown": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "servings": { "type": "integer" },
                    "prep_time": { "type": "string" },
                    "cook_time": { "type": "string" },
                    "desired_cook_temp_c": { "type": "number", "description": "Optional desired final cook temperature in Celsius (0–300)." },
                    "pull_temp_c": { "type": "number", "description": "Optional probe pull temperature in Celsius (0–300)." },
                    "is_public": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "bulk_update_recipes",
            "description": "Partially update multiple recipes in one request (max 100). Supports replacing fields or merging tags via add_tags/remove_tags. Enforces per-recipe ownership unless admin.",
            "inputSchema": {
                "type": "object",
                "required": ["recipes"],
                "properties": {
                    "recipes": {
                        "type": "array",
                        "maxItems": 100,
                        "items": {
                            "type": "object",
                            "required": ["id"],
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "description": { "type": "string" },
                                "image": { "type": "string" },
                                "source_url": { "type": "string" },
                                "tags": { "type": "array", "items": { "type": "string" } },
                                "add_tags": { "type": "array", "items": { "type": "string" } },
                                "remove_tags": { "type": "array", "items": { "type": "string" } },
                                "ingredients": { "type": "array", "items": { "type": "string" } },
                                "markdown": { "type": "string" },
                                "servings": { "type": "integer" },
                                "prep_time": { "type": "string" },
                                "cook_time": { "type": "string" },
                                "desired_cook_temp_c": { "type": "number", "description": "Optional desired final cook temperature in Celsius (0–300)." },
                                "pull_temp_c": { "type": "number", "description": "Optional probe pull temperature in Celsius (0–300)." },
                                "is_public": { "type": "boolean" }
                            }
                        }
                    }
                }
            }
        }),
        json!({
            "name": "delete_recipe",
            "description": "Delete a recipe owned by the caller (or any recipe for admins).",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": { "id": { "type": "string" } }
            }
        }),
        json!({
            "name": "toggle_favorite",
            "description": "Toggle a recipe's favorite status for the authenticated user.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": { "id": { "type": "string" } }
            }
        }),
        json!({
            "name": "get_recipe_notes",
            "description": "Read the authenticated user's private notes for a recipe.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": { "id": { "type": "string" } }
            }
        }),
        json!({
            "name": "save_recipe_notes",
            "description": "Save private notes for a recipe (requires authentication).",
            "inputSchema": {
                "type": "object",
                "required": ["id", "notes"],
                "properties": {
                    "id": { "type": "string" },
                    "notes": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "get_meal_plan",
            "description": "Get the authenticated user's current meal plan.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "add_to_meal_plan",
            "description": "Add one or more recipe IDs to the authenticated user's meal plan.",
            "inputSchema": {
                "type": "object",
                "required": ["recipe_ids"],
                "properties": {
                    "recipe_ids": { "type": "array", "items": { "type": "string" } }
                }
            }
        }),
        json!({
            "name": "remove_from_meal_plan",
            "description": "Remove a recipe from the authenticated user's meal plan.",
            "inputSchema": {
                "type": "object",
                "required": ["recipe_id"],
                "properties": { "recipe_id": { "type": "string" } }
            }
        }),
        json!({
            "name": "get_shopping_list",
            "description": "Get the authenticated user's current shopping list.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "generate_shopping_list",
            "description": "Generate/combine a shopping list from the specified recipe IDs.",
            "inputSchema": {
                "type": "object",
                "required": ["recipe_ids"],
                "properties": {
                    "recipe_ids": { "type": "array", "items": { "type": "string" } }
                }
            }
        }),
        json!({
            "name": "get_cooking_temps",
            "description": "Get reference safe internal cooking temperatures.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_spices",
            "description": "List reference spices and flavor profiles.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "import_recipe_from_url",
            "description": "Import a recipe from an external HTTP/HTTPS URL (SSRF-protected, requires authentication).",
            "inputSchema": {
                "type": "object",
                "required": ["url"],
                "properties": { "url": { "type": "string" } }
            }
        }),
        json!({
            "name": "get_system_info",
            "description": "Get Recipe Manager version, database counts, and configuration status (admin only).",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_application_logs",
            "description": "Read recent application logs with optional level/search filtering (admin only).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "description": "Max entries (default 50, max 500)." },
                    "level": { "type": "string", "description": "Minimum log level: ERROR, WARN, INFO, DEBUG." },
                    "search": { "type": "string", "description": "Substring filter." }
                }
            }
        }),
        json!({
            "name": "search_by_ingredients",
            "description": "Find recipes that match a list of pantry ingredients you have on hand, ranked by match ratio.",
            "inputSchema": {
                "type": "object",
                "required": ["ingredients"],
                "properties": {
                    "ingredients": { "type": "array", "items": { "type": "string" } },
                    "limit": { "type": "integer", "description": "Max recipes to return (default 15, max 50)." }
                }
            }
        }),
        json!({
            "name": "get_tags",
            "description": "List all tags across visible recipes with recipe counts.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "rename_tag",
            "description": "Rename a tag across all modifiable recipes (also merges if the target tag already exists).",
            "inputSchema": {
                "type": "object",
                "required": ["from_tag", "to_tag"],
                "properties": {
                    "from_tag": { "type": "string" },
                    "to_tag": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "suggest_meal_plan",
            "description": "Suggest recipes for the week prioritizing favorites, highest-rated, and least-recently-made dishes (excludes desserts by default unless a tag filter is specified).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "count": { "type": "integer", "description": "Number of recipes to suggest (default 5, max 14)." },
                    "tag": { "type": "string", "description": "Optional tag filter (e.g. Dinner)." }
                }
            }
        }),
        json!({
            "name": "log_recipe_cooked",
            "description": "Record that the user cooked a recipe today, with optional rating (1-5), note, cook source/temp, outcome, cut weight, fuel/smoke setup, cook photo, and Combustion probe telemetry/CSV.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" },
                    "rating": { "type": "integer", "minimum": 1, "maximum": 5 },
                    "note": { "type": "string" },
                    "combustion_csv": { "type": "string", "description": "Optional URL/path to an uploaded Combustion CSV file." },
                    "cook_duration_sec": { "type": "integer", "minimum": 0, "maximum": 604800 },
                    "rest_duration_sec": { "type": "integer", "minimum": 0 },
                    "pull_temp_c": { "type": "number" },
                    "peak_temp_c": { "type": "number" },
                    "carryover_c": { "type": "number" },
                    "cook_source": { "type": "string", "maxLength": 64 },
                    "cook_temp_c": { "type": "number", "minimum": 0, "maximum": 600 },
                    "outcome": { "type": "string", "maxLength": 40 },
                    "cut_weight": { "type": "string", "maxLength": 48 },
                    "fuel_setup": { "type": "string", "maxLength": 80 },
                    "cook_photo": { "type": "string", "description": "Optional same-origin /uploads/*.{jpg,jpeg,png,webp,gif} path." }
                }
            }
        }),
        json!({
            "name": "get_cook_history",
            "description": "Get cook log entries for a recipe ID, or summary stats across all recipes if id is omitted.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "get_combustion_live",
            "description": "Get current live Combustion probe snapshots (optional probe_id filter and optional long-poll wait).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "probe_id": { "type": "string" },
                    "since": { "type": "integer", "minimum": 0 },
                    "wait": { "type": "integer", "minimum": 0, "maximum": 15, "description": "Optional long-poll wait seconds (max 15)." }
                }
            }
        }),
        json!({
            "name": "push_combustion_reading",
            "description": "Push a live Combustion probe temperature reading to the in-memory live hub.",
            "inputSchema": {
                "type": "object",
                "required": ["core_c"],
                "properties": {
                    "probe_id": { "type": "string" },
                    "recipe_id": { "type": "string" },
                    "core_c": { "type": "number", "minimum": -40, "maximum": 350 },
                    "surface_c": { "type": "number" },
                    "ambient_c": { "type": "number" },
                    "target_c": { "type": "number" },
                    "battery_ok": { "type": "boolean" },
                    "prediction_seconds": { "type": "integer", "minimum": 0 },
                    "prediction_state": { "type": "string" },
                    "prediction_setpoint_c": { "type": "number" },
                    "timestamp_sec": { "type": "number", "minimum": 0 }
                }
            }
        }),
        json!({
            "name": "clear_combustion_live",
            "description": "Clear buffered live readings for a probe_id (or '*' / omitted to clear all probes).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "probe_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "archive_combustion_live",
            "description": "Archive a live Combustion probe session into a CSV under data/uploads and attach it as a cook log entry (defaults to 'unassigned' if recipe_id is omitted).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "probe_id": { "type": "string", "description": "Probe ID to archive (defaults to 'default')." },
                    "recipe_id": { "type": "string", "description": "Optional target recipe ID to attach the cook log to (defaults to 'unassigned')." },
                    "note": { "type": "string" },
                    "rating": { "type": "integer", "minimum": 1, "maximum": 5 }
                }
            }
        }),
        json!({
            "name": "get_combustion_history",
            "description": "List recent cook log entries across all recipes, optionally filtered to only entries with Combustion CSV data.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 },
                    "combustion_only": { "type": "boolean", "description": "If true, only return entries with a combustion_csv attachment." }
                }
            }
        }),
        json!({
            "name": "delete_cook_log",
            "description": "Delete a cook log / Combustion history entry owned by the authenticated user.",
            "inputSchema": {
                "type": "object",
                "required": ["log_id"],
                "properties": {
                    "log_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "update_cook_log",
            "description": "Update the rating (1-5), note, made_at unix timestamp, cook_duration_sec (0-604800), pull_temp_c (0-300 °C), cook_source, cook_temp_c (0-600 °C), outcome, cut_weight, fuel_setup, and/or cook_photo on a cook log entry owned by the authenticated user. Passing null clears optional fields; carryover temperature is recalculated automatically when peak_temp_c is present.",
            "inputSchema": {
                "type": "object",
                "required": ["log_id"],
                "properties": {
                    "log_id": { "type": "string" },
                    "rating": { "type": ["integer", "null"], "minimum": 1, "maximum": 5 },
                    "note": { "type": "string" },
                    "made_at": { "type": "integer", "minimum": 1 },
                    "cook_duration_sec": { "type": ["integer", "null"], "minimum": 0, "maximum": 604800 },
                    "pull_temp_c": { "type": ["number", "null"], "minimum": 0, "maximum": 300 },
                    "cook_source": { "type": ["string", "null"], "maxLength": 64 },
                    "cook_temp_c": { "type": ["number", "null"], "minimum": 0, "maximum": 600 },
                    "outcome": { "type": ["string", "null"], "maxLength": 40 },
                    "cut_weight": { "type": ["string", "null"], "maxLength": 48 },
                    "fuel_setup": { "type": ["string", "null"], "maxLength": 80 },
                    "cook_photo": { "type": ["string", "null"] }
                }
            }
        }),
        json!({
            "name": "get_cook_stats",
            "description": "Get cooking history stats and streaks for the authenticated user (top cooked recipes, monthly counts, streaks, ratings).",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_user_preferences",
            "description": "Get the authenticated user's saved preferences (unit system, theme, hidden sections, sidebar order, mobile nav shortcuts).",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "list_collections",
            "description": "List recipe collections / cookbooks for the authenticated user.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "delete_tag",
            "description": "Remove a tag case-insensitively from all recipes owned by the authenticated user (or all recipes if admin).",
            "inputSchema": {
                "type": "object",
                "required": ["tag"],
                "properties": {
                    "tag": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "list_admin_jobs",
            "description": "Admin only: list all scheduled background jobs and their status, schedule, and last run info.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "run_admin_job",
            "description": "Admin only: trigger a scheduled background job immediately by ID (optional force=true recalculates all recipes for recipe_nutrition_backfill).",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" },
                    "force": { "type": "boolean" }
                }
            }
        }),
    ]
}

fn require_auth(caller: Option<&McpCaller>) -> Result<&McpCaller, Value> {
    caller.ok_or_else(|| {
        tool_error("Unauthorized: provide an Authorization: Bearer <token> header or signed session cookie.")
    })
}

fn require_admin(caller: Option<&McpCaller>) -> Result<&McpCaller, Value> {
    let c = require_auth(caller)?;
    if !c.is_admin {
        return Err(tool_error("Forbidden: administrator privileges required."));
    }
    Ok(c)
}

async fn tools_call(
    state: &AppState,
    caller: Option<&McpCaller>,
    params: Value,
) -> Result<Value, RpcError> {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| RpcError::params("Missing tool name"))?;
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let result = match name {
        "list_recipes" => {
            let uid = caller.map(|c| c.id.clone());
            let search = args
                .get("search")
                .and_then(Value::as_str)
                .map(|s| s.to_lowercase());
            let tag = args
                .get("tag")
                .and_then(Value::as_str)
                .map(|s| s.to_lowercase());
            let favorites_only = args
                .get("favorites_only")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(50)
                .clamp(1, 200) as usize;

            let recipes = storage::list_recipes_for_user(uid.as_deref());
            let filtered: Vec<Value> = recipes
                .into_iter()
                .filter(|r| {
                    if favorites_only && !r.favorite {
                        return false;
                    }
                    if let Some(ref t) = tag {
                        if !r.tags.iter().any(|rt| rt.to_lowercase() == *t) {
                            return false;
                        }
                    }
                    if let Some(ref s) = search {
                        let in_title = r.title.to_lowercase().contains(s);
                        let in_desc = r
                            .description
                            .as_deref()
                            .unwrap_or("")
                            .to_lowercase()
                            .contains(s);
                        let in_ing = r.ingredients.iter().any(|i| i.to_lowercase().contains(s));
                        if !in_title && !in_desc && !in_ing {
                            return false;
                        }
                    }
                    true
                })
                .take(limit)
                .map(|r| {
                    json!({
                        "id": r.id,
                        "title": r.title,
                        "description": r.description,
                        "tags": r.tags,
                        "servings": r.servings,
                        "prep_time": r.prep_time,
                        "cook_time": r.cook_time,
                        "desired_cook_temp_c": r.desired_cook_temp_c,
                        "pull_temp_c": r.pull_temp_c,
                        "favorite": r.favorite,
                        "is_public": r.is_public,
                    })
                })
                .collect();
            tool_text(&json!({ "recipes": filtered, "count": filtered.len() }))
        }
        "get_recipe" => {
            let Some(id) = args.get("id").and_then(Value::as_str) else {
                return Err(RpcError::params("Missing required argument: id"));
            };
            match load_viewable_recipe_for_caller(caller, id) {
                Some(r) => tool_text(&serde_json::to_value(r).unwrap_or(Value::Null)),
                None => tool_error(format!("Recipe not found: {id}")),
            }
        }
        "create_recipe" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(title) = args
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return Err(RpcError::params("Missing required argument: title"));
                };
                let markdown = args
                    .get("markdown")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let mut id = slug::slugify(title);
                if id.is_empty() {
                    id = uuid::Uuid::new_v4().to_string();
                }
                if storage::read_recipe_for_user(&id, Some(&c.id)).is_some() {
                    id = format!("{}-{}", id, &uuid::Uuid::new_v4().to_string()[..6]);
                }
                let recipe = Recipe {
                    id: id.clone(),
                    title: title.to_string(),
                    description: args
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    image: args
                        .get("image")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    source_url: args
                        .get("source_url")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    tags: args
                        .get("tags")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default(),
                    servings: args
                        .get("servings")
                        .and_then(Value::as_u64)
                        .map(|v| v as u32),
                    prep_time: args
                        .get("prep_time")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    cook_time: args
                        .get("cook_time")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    desired_cook_temp_c: match args
                        .get("desired_cook_temp_c")
                        .and_then(Value::as_f64)
                    {
                        Some(t) if t.is_finite() && (0.0..=300.0).contains(&t) => Some(t),
                        Some(_) => {
                            return Ok(tool_error(
                                "'desired_cook_temp_c' must be between 0 and 300 °C.",
                            ));
                        }
                        None => None,
                    },
                    pull_temp_c: match args.get("pull_temp_c").and_then(Value::as_f64) {
                        Some(t) if t.is_finite() && (0.0..=300.0).contains(&t) => Some(t),
                        Some(_) => {
                            return Ok(tool_error("'pull_temp_c' must be between 0 and 300 °C."));
                        }
                        None => None,
                    },
                    ingredients: args
                        .get("ingredients")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default(),
                    markdown,
                    is_public: args
                        .get("is_public")
                        .and_then(Value::as_bool)
                        .unwrap_or(true),
                    owner_id: c.id.clone(),
                    ..Default::default()
                };
                match storage::save_recipe(&recipe) {
                    Ok(_) => tool_text(
                        &json!({ "created": true, "id": recipe.id, "title": recipe.title }),
                    ),
                    Err(e) => tool_error(format!("Failed to save recipe: {e}")),
                }
            }
        },
        "update_recipe" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(id) = args.get("id").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: id"));
                };
                let Some(mut recipe) = storage::read_recipe_for_user(id, Some(&c.id)) else {
                    return Ok(rpc_tool_not_found(id));
                };
                if recipe.owner_id != c.id && !c.is_admin {
                    return Ok(tool_error("Forbidden: you do not own this recipe."));
                }
                if let Some(v) = args.get("title").and_then(Value::as_str) {
                    recipe.title = v.trim().to_string();
                }
                if let Some(v) = args.get("description").and_then(Value::as_str) {
                    recipe.description = Some(v.to_string());
                }
                if let Some(v) = args.get("markdown").and_then(Value::as_str) {
                    recipe.markdown = v.to_string();
                }
                if let Some(arr) = args.get("ingredients").and_then(Value::as_array) {
                    recipe.ingredients = arr
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect();
                }
                if let Some(arr) = args.get("tags").and_then(Value::as_array) {
                    recipe.tags = arr
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect();
                }
                if let Some(v) = args.get("servings").and_then(Value::as_u64) {
                    recipe.servings = Some(v as u32);
                }
                if let Some(v) = args.get("prep_time").and_then(Value::as_str) {
                    recipe.prep_time = Some(v.to_string());
                }
                if let Some(v) = args.get("cook_time").and_then(Value::as_str) {
                    recipe.cook_time = Some(v.to_string());
                }
                if let Some(val) = args.get("desired_cook_temp_c") {
                    if val.is_null() {
                        recipe.desired_cook_temp_c = None;
                    } else if let Some(t) = val.as_f64() {
                        if !t.is_finite() || !(0.0..=300.0).contains(&t) {
                            return Ok(tool_error(
                                "'desired_cook_temp_c' must be between 0 and 300 °C.",
                            ));
                        }
                        recipe.desired_cook_temp_c = Some(t);
                    }
                }
                if let Some(val) = args.get("pull_temp_c") {
                    if val.is_null() {
                        recipe.pull_temp_c = None;
                    } else if let Some(t) = val.as_f64() {
                        if !t.is_finite() || !(0.0..=300.0).contains(&t) {
                            return Ok(tool_error("'pull_temp_c' must be between 0 and 300 °C."));
                        }
                        recipe.pull_temp_c = Some(t);
                    }
                }
                if let Some(v) = args.get("is_public").and_then(Value::as_bool) {
                    recipe.is_public = v;
                }
                match storage::save_recipe(&recipe) {
                    Ok(_) => tool_text(&json!({ "updated": true, "id": recipe.id })),
                    Err(e) => tool_error(format!("Failed to update recipe: {e}")),
                }
            }
        },
        "bulk_update_recipes" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(recipes_val) = args.get("recipes") else {
                    return Err(RpcError::params("Missing required argument: recipes"));
                };
                let patches: Vec<crate::api::BulkRecipePatch> =
                    match serde_json::from_value(recipes_val.clone()) {
                        Ok(p) => p,
                        Err(e) => {
                            return Err(RpcError::params(format!("Invalid recipes array: {e}")));
                        }
                    };
                if patches.is_empty() {
                    return Err(RpcError::params("recipes array must not be empty"));
                }
                if patches.len() > crate::api::MAX_BULK_UPDATE_ITEMS {
                    return Err(RpcError::params(format!(
                        "bulk_update_recipes is limited to {} items",
                        crate::api::MAX_BULK_UPDATE_ITEMS
                    )));
                }
                let resp = crate::api::apply_bulk_recipe_updates(&c.id, c.is_admin, &patches);
                tool_text(&serde_json::to_value(resp).unwrap_or(Value::Null))
            }
        },
        "delete_recipe" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(id) = args.get("id").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: id"));
                };
                let Some(existing) = storage::read_recipe_for_user(id, Some(&c.id)) else {
                    return Ok(rpc_tool_not_found(id));
                };
                if existing.owner_id != c.id && !c.is_admin {
                    return Ok(tool_error("Forbidden: you do not own this recipe."));
                }
                match storage::delete_recipe(id) {
                    Ok(_) => tool_text(&json!({ "deleted": true, "id": id })),
                    Err(e) => tool_error(format!("Failed to delete recipe: {e}")),
                }
            }
        },
        "toggle_favorite" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(id) = args.get("id").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: id"));
                };
                if load_viewable_recipe_for_caller(Some(c), id).is_none() {
                    return Ok(rpc_tool_not_found(id));
                }
                match storage::toggle_recipe_favorite(&c.id, id) {
                    Ok(fav) => tool_text(&json!({ "id": id, "favorite": fav })),
                    Err(e) => tool_error(format!("Failed to toggle favorite: {e}")),
                }
            }
        },
        "get_recipe_notes" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(id) = args.get("id").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: id"));
                };
                if load_viewable_recipe_for_caller(Some(c), id).is_none() {
                    return Ok(rpc_tool_not_found(id));
                }
                let notes = storage::get_recipe_notes(&c.id, id).unwrap_or_default();
                tool_text(&json!({ "id": id, "notes": notes }))
            }
        },
        "save_recipe_notes" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(id) = args.get("id").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: id"));
                };
                if load_viewable_recipe_for_caller(Some(c), id).is_none() {
                    return Ok(rpc_tool_not_found(id));
                }
                let notes = args.get("notes").and_then(Value::as_str).unwrap_or("");
                match storage::save_recipe_notes(&c.id, id, notes) {
                    Ok(_) => tool_text(&json!({ "saved": true, "id": id })),
                    Err(e) => tool_error(format!("Failed to save notes: {e}")),
                }
            }
        },
        "get_meal_plan" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let scope_id = storage::resolve_household_scope(&c.id);
                let items = storage::read_meal_plan(&scope_id);
                tool_text(&serde_json::to_value(items).unwrap_or(json!([])))
            }
        },
        "add_to_meal_plan" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let ids: Vec<String> = args
                    .get("recipe_ids")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let scope_id = storage::resolve_household_scope(&c.id);
                match storage::add_meal_plan_items(&scope_id, &ids) {
                    Ok(_) => tool_text(&json!({ "added": ids })),
                    Err(e) => tool_error(format!("Failed to add to meal plan: {e}")),
                }
            }
        },
        "remove_from_meal_plan" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(rid) = args.get("recipe_id").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: recipe_id"));
                };
                let scope_id = storage::resolve_household_scope(&c.id);
                match storage::delete_meal_plan_item(&scope_id, rid) {
                    Ok(deleted) => tool_text(&json!({ "removed": deleted > 0, "recipe_id": rid })),
                    Err(e) => tool_error(format!("Failed to remove from meal plan: {e}")),
                }
            }
        },
        "get_shopping_list" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let scope_id = storage::resolve_household_scope(&c.id);
                let items = storage::read_shopping_list(&scope_id).unwrap_or_default();
                tool_text(&serde_json::to_value(items).unwrap_or(json!([])))
            }
        },
        "generate_shopping_list" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let ids: Vec<String> = args
                    .get("recipe_ids")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let mut recipes = Vec::new();
                for id in &ids {
                    if let Some(r) = load_viewable_recipe_for_caller(Some(c), id) {
                        recipes.push(r);
                    }
                }
                let items = crate::conversions::combine_shopping_items_with_recipes(
                    vec![],
                    recipes,
                    None,
                    "metric",
                );
                let scope_id = storage::resolve_household_scope(&c.id);
                let _ = storage::save_shopping_list(&scope_id, &items);
                tool_text(&serde_json::to_value(items).unwrap_or(json!([])))
            }
        },
        "get_cooking_temps" => {
            use axum::response::IntoResponse;
            let resp = crate::api::get_cooking_temps().await.into_response();
            let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
                .await
                .unwrap_or_default();
            let val: Value = serde_json::from_slice(&bytes).unwrap_or(json!([]));
            tool_text(&val)
        }
        "get_spices" => {
            let spices = storage::list_spices();
            tool_text(&serde_json::to_value(spices).unwrap_or(json!([])))
        }
        "import_recipe_from_url" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(url) = args.get("url").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: url"));
                };
                match crate::importer::import_recipe_from_url(url).await {
                    Ok(mut recipe) => {
                        recipe.owner_id = c.id.clone();
                        match storage::save_recipe(&recipe) {
                            Ok(_) => tool_text(&json!({
                                "imported": true,
                                "id": recipe.id,
                                "title": recipe.title,
                                "source_url": url
                            })),
                            Err(e) => tool_error(format!("Imported but failed to save: {e}")),
                        }
                    }
                    Err(e) => tool_error(format!("Import failed: {e}")),
                }
            }
        },
        "get_system_info" => match require_admin(caller) {
            Err(e) => e,
            Ok(_) => {
                let stats = storage::get_system_stats();
                tool_text(&json!({
                    "app_version": crate::APP_VERSION,
                    "oidc_enabled": state.effective_oidc().is_some(),
                    "log_entries": state.log_buffer.count(),
                    "stats": stats,
                }))
            }
        },
        "get_application_logs" => match require_admin(caller) {
            Err(e) => e,
            Ok(_) => {
                let limit = args
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(50)
                    .clamp(1, 500) as usize;
                let level = args.get("level").and_then(Value::as_str);
                let search = args.get("search").and_then(Value::as_str);
                let entries = state.log_buffer.get_entries(limit, level, None, search);
                tool_text(&json!({ "entries": entries, "count": entries.len() }))
            }
        },
        "search_by_ingredients" => {
            let have: Vec<String> = args
                .get("ingredients")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(|s| s.trim().to_lowercase())
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            if have.is_empty() {
                return Err(RpcError::params("Provide at least one ingredient"));
            }
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(15)
                .clamp(1, 50) as usize;
            let uid = caller.map(|c| c.id.as_str());
            let mut scored: Vec<(usize, f64, Value)> = Vec::new();
            for r in storage::list_recipes_for_user(uid) {
                let mut matched = Vec::new();
                for h in &have {
                    if r.ingredients.iter().any(|i| i.to_lowercase().contains(h)) {
                        matched.push(h.clone());
                    }
                }
                if matched.is_empty() {
                    continue;
                }
                let ratio = matched.len() as f64 / r.ingredients.len().max(1) as f64;
                scored.push((
                    matched.len(),
                    ratio,
                    json!({
                        "id": r.id,
                        "title": r.title,
                        "tags": r.tags,
                        "matched_count": matched.len(),
                        "total_ingredients": r.ingredients.len(),
                        "matched": matched
                    }),
                ));
            }
            scored.sort_by(|a, b| {
                b.0.cmp(&a.0)
                    .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
            });
            let matches: Vec<Value> = scored.into_iter().take(limit).map(|x| x.2).collect();
            tool_text(&json!({ "matches": matches, "count": matches.len() }))
        }
        "get_tags" => {
            let uid = caller.map(|c| c.id.as_str());
            let mut counts: std::collections::BTreeMap<String, usize> =
                std::collections::BTreeMap::new();
            for r in storage::list_recipes_for_user(uid) {
                for t in r.tags {
                    let trimmed = t.trim();
                    if !trimmed.is_empty() {
                        *counts.entry(trimmed.to_string()).or_insert(0) += 1;
                    }
                }
            }
            let tags: Vec<Value> = counts
                .into_iter()
                .map(|(name, count)| json!({ "name": name, "count": count }))
                .collect();
            tool_text(&json!({ "tags": tags, "count": tags.len() }))
        }
        "rename_tag" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(from_tag) = args
                    .get("from_tag")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return Err(RpcError::params("Missing required argument: from_tag"));
                };
                let Some(to_tag) = args
                    .get("to_tag")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return Err(RpcError::params("Missing required argument: to_tag"));
                };
                let mut updated = 0usize;
                for r in storage::list_recipes_for_user(Some(&c.id)) {
                    if r.owner_id != c.id && !c.is_admin {
                        continue;
                    }
                    if !r.tags.iter().any(|t| t.eq_ignore_ascii_case(from_tag)) {
                        continue;
                    }
                    if let Some(mut full) = storage::read_recipe(&r.id) {
                        let mut new_tags: Vec<String> = Vec::new();
                        for t in full.tags {
                            let target = if t.eq_ignore_ascii_case(from_tag) {
                                to_tag.to_string()
                            } else {
                                t
                            };
                            if !new_tags.iter().any(|e| e.eq_ignore_ascii_case(&target)) {
                                new_tags.push(target);
                            }
                        }
                        full.tags = new_tags;
                        if storage::save_recipe(&full).is_ok() {
                            updated += 1;
                        }
                    }
                }
                tool_text(&json!({
                    "from_tag": from_tag,
                    "to_tag": to_tag,
                    "updated_recipes": updated
                }))
            }
        },
        "suggest_meal_plan" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let count = args
                    .get("count")
                    .and_then(Value::as_u64)
                    .unwrap_or(5)
                    .clamp(1, 14) as usize;
                let tag_filter = args
                    .get("tag")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_lowercase())
                    .filter(|s| !s.is_empty());
                let summaries: std::collections::HashMap<String, storage::RecipeCookSummary> =
                    storage::get_user_cook_summaries(&c.id)
                        .into_iter()
                        .map(|s| (s.recipe_id.clone(), s))
                        .collect();
                let mut candidates: Vec<(i64, Value)> = storage::list_recipes_for_user(Some(&c.id))
                    .into_iter()
                    .filter(|r| {
                        if let Some(ref tf) = tag_filter {
                            r.tags.iter().any(|t| t.to_lowercase() == *tf)
                        } else {
                            !is_dessert_recipe(r)
                        }
                    })
                    .map(|r| {
                        let sum = summaries.get(&r.id);
                        let last_made = sum.map(|s| s.last_made_at).unwrap_or(0);
                        let avg_rating = sum.and_then(|s| s.avg_rating);
                        let mut score: i64 = 0;
                        if r.favorite {
                            score += 100;
                        }
                        if let Some(ar) = avg_rating {
                            score += (ar * 20.0) as i64;
                        }
                        if last_made == 0 {
                            score += 50; // Never cooked yet
                        }
                        // Prefer least-recently-made
                        let recency_penalty = last_made / 86_400;
                        (
                            score - recency_penalty,
                            json!({
                                "id": r.id,
                                "title": r.title,
                                "tags": r.tags,
                                "favorite": r.favorite,
                                "cook_count": sum.map(|s| s.cook_count).unwrap_or(0),
                                "last_made_at": sum.map(|s| s.last_made_at),
                                "avg_rating": avg_rating
                            }),
                        )
                    })
                    .collect();
                candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
                let suggestions: Vec<Value> =
                    candidates.into_iter().take(count).map(|x| x.1).collect();
                tool_text(&json!({ "suggestions": suggestions, "count": suggestions.len() }))
            }
        },
        "log_recipe_cooked" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(id) = args.get("id").and_then(Value::as_str) else {
                    return Err(RpcError::params("Missing required argument: id"));
                };
                if load_viewable_recipe_for_caller(Some(c), id).is_none() {
                    return Ok(rpc_tool_not_found(id));
                }
                let rating = args.get("rating").and_then(Value::as_i64).map(|r| r as i32);
                let note = args.get("note").and_then(Value::as_str).unwrap_or("");
                let combustion_csv = args
                    .get("combustion_csv")
                    .and_then(Value::as_str)
                    .filter(|s| crate::api::is_safe_upload_csv_path(s))
                    .map(|s| s.to_string());
                let cook_photo = args
                    .get("cook_photo")
                    .and_then(Value::as_str)
                    .filter(|s| crate::api::is_safe_upload_image_path(s))
                    .map(|s| s.to_string());
                let meta = storage::CookLogMeta {
                    combustion_csv,
                    cook_duration_sec: args
                        .get("cook_duration_sec")
                        .and_then(Value::as_i64)
                        .filter(|d| (0..=604_800).contains(d)),
                    rest_duration_sec: args.get("rest_duration_sec").and_then(Value::as_i64),
                    pull_temp_c: args
                        .get("pull_temp_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite()),
                    peak_temp_c: args
                        .get("peak_temp_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite()),
                    carryover_c: args
                        .get("carryover_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite()),
                    cook_source: args
                        .get("cook_source")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string()),
                    cook_temp_c: args
                        .get("cook_temp_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite() && (0.0..=600.0).contains(v)),
                    outcome: args
                        .get("outcome")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string()),
                    cut_weight: args
                        .get("cut_weight")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string()),
                    fuel_setup: args
                        .get("fuel_setup")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string()),
                    cook_photo,
                };
                match storage::add_cook_log_with_meta(id, &c.id, rating, note, &meta) {
                    Ok(entry) => tool_text(&serde_json::to_value(entry).unwrap_or(Value::Null)),
                    Err(e) => tool_error(format!("Failed to log cook event: {e}")),
                }
            }
        },
        "get_cook_history" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                if let Some(id) = args.get("id").and_then(Value::as_str) {
                    let entries = storage::list_cook_logs(id, &c.id);
                    tool_text(&json!({ "id": id, "entries": entries }))
                } else {
                    let summaries = storage::get_user_cook_summaries(&c.id);
                    tool_text(&json!({ "summaries": summaries }))
                }
            }
        },
        "get_combustion_live" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let scope = storage::resolve_household_scope(&c.id);
                let hub = crate::live_probe::LiveProbeHub::global();
                let probe_id = args.get("probe_id").and_then(Value::as_str);
                let since = args.get("since").and_then(Value::as_u64);
                let wait = args.get("wait").and_then(Value::as_u64);
                let snap = if let (Some(s), Some(w)) = (since, wait)
                    && w > 0
                {
                    hub.wait_for_update(&scope, s, w, probe_id, None).await
                } else {
                    hub.snapshot(&scope, probe_id)
                };
                tool_text(&serde_json::to_value(snap).unwrap_or(Value::Null))
            }
        },
        "push_combustion_reading" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let scope = storage::resolve_household_scope(&c.id);
                let Some(core_c) = args.get("core_c").and_then(Value::as_f64) else {
                    return Err(RpcError::params("Missing required argument: core_c"));
                };
                if !core_c.is_finite() || !(-40.0..=350.0).contains(&core_c) {
                    return Ok(tool_error("core_c out of valid range (-40..=350)"));
                }
                let probe_id = args
                    .get("probe_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("default")
                    .to_string();
                let reading = crate::live_probe::LiveProbeReading {
                    probe_id,
                    recipe_id: args
                        .get("recipe_id")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string()),
                    core_c,
                    surface_c: args
                        .get("surface_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite()),
                    ambient_c: args
                        .get("ambient_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite()),
                    target_c: args
                        .get("target_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite()),
                    battery_ok: args.get("battery_ok").and_then(Value::as_bool),
                    prediction_seconds: args
                        .get("prediction_seconds")
                        .and_then(Value::as_u64)
                        .map(|v| v.min(u32::MAX as u64) as u32),
                    prediction_state: args
                        .get("prediction_state")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string()),
                    prediction_setpoint_c: args
                        .get("prediction_setpoint_c")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite()),
                    timestamp_sec: args
                        .get("timestamp_sec")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0)
                        .max(0.0),
                };
                match crate::live_probe::LiveProbeHub::global().push(&scope, reading) {
                    Ok(seq) => tool_text(&json!({ "ok": true, "seq": seq })),
                    Err(e) => tool_error(e),
                }
            }
        },
        "clear_combustion_live" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let scope = storage::resolve_household_scope(&c.id);
                let probe_id = args
                    .get("probe_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("*");
                let seq = crate::live_probe::LiveProbeHub::global().clear(&scope, probe_id);
                tool_text(&json!({ "ok": true, "seq": seq, "action": "clear" }))
            }
        },
        "archive_combustion_live" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let scope = storage::resolve_household_scope(&c.id);
                let recipe_id = args
                    .get("recipe_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("unassigned");
                if recipe_id != "unassigned"
                    && load_viewable_recipe_for_caller(Some(c), recipe_id).is_none()
                {
                    return Ok(rpc_tool_not_found(recipe_id));
                }
                let probe_id = args
                    .get("probe_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("default");
                let Some(snap) =
                    crate::live_probe::LiveProbeHub::global().take_for_archive(&scope, probe_id)
                else {
                    return Ok(tool_error(format!(
                        "No live probe session found for probe_id: {probe_id}"
                    )));
                };
                let csv = crate::live_probe::readings_to_csv(&snap.readings);
                let filename = format!("combustion-live-{}.csv", uuid::Uuid::new_v4());
                let uploads_dir = std::path::Path::new("data/uploads");
                let _ = std::fs::create_dir_all(uploads_dir);
                let dest = uploads_dir.join(&filename);
                if let Err(e) = std::fs::write(&dest, csv.as_bytes()) {
                    return Ok(tool_error(format!("Failed to write CSV: {e}")));
                }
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
                let rating = args.get("rating").and_then(Value::as_i64).map(|r| r as i32);
                let note = args
                    .get("note")
                    .and_then(Value::as_str)
                    .unwrap_or("Live probe session");
                match storage::add_cook_log_with_meta(recipe_id, &c.id, rating, note, &meta) {
                    Ok(entry) => tool_text(&json!({
                        "ok": true,
                        "action": "archive",
                        "csv_url": csv_url,
                        "cook_log": entry,
                    })),
                    Err(e) => tool_error(format!("Failed to save cook log: {e}")),
                }
            }
        },
        "get_combustion_history" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let limit = args
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(30)
                    .clamp(1, 100) as usize;
                let combustion_only = args
                    .get("combustion_only")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let mut entries = storage::list_recent_cook_logs(&c.id, limit);
                if combustion_only {
                    entries.retain(|e| {
                        e.combustion_csv
                            .as_deref()
                            .is_some_and(|s| !s.trim().is_empty())
                    });
                }
                tool_text(&json!({ "entries": entries, "count": entries.len() }))
            }
        },
        "delete_cook_log" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(log_id) = args
                    .get("log_id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    return Err(RpcError::params("Missing required argument: log_id"));
                };
                match storage::delete_cook_log(log_id, &c.id) {
                    Ok(0) => tool_error(format!("Cook log not found: {log_id}")),
                    Ok(_) => tool_text(&json!({ "ok": true, "deleted": log_id })),
                    Err(e) => tool_error(format!("Failed to delete cook log: {e}")),
                }
            }
        },
        "update_cook_log" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(log_id) = args
                    .get("log_id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    return Err(RpcError::params("Missing required argument: log_id"));
                };
                let rating = args.get("rating").and_then(Value::as_i64).map(|v| v as i32);
                let note = args.get("note").and_then(Value::as_str).unwrap_or("");
                let made_at = args
                    .get("made_at")
                    .and_then(Value::as_i64)
                    .filter(|&t| t > 0);
                let pull_temp_c = match args.get("pull_temp_c") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(v) => match v.as_f64() {
                        Some(t) if t.is_finite() && (0.0..=300.0).contains(&t) => Some(Some(t)),
                        _ => {
                            return Err(RpcError::params(
                                "pull_temp_c must be a number between 0 and 300 °C, or null",
                            ));
                        }
                    },
                };
                let cook_source = match args.get("cook_source") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(Value::String(s)) => {
                        if s.trim().chars().count() > 64 {
                            return Err(RpcError::params(
                                "cook_source must be 64 characters or fewer",
                            ));
                        }
                        Some(Some(s.clone()))
                    }
                    _ => return Err(RpcError::params("cook_source must be a string or null")),
                };
                let cook_temp_c = match args.get("cook_temp_c") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(v) => match v.as_f64() {
                        Some(t) if t.is_finite() && (0.0..=600.0).contains(&t) => Some(Some(t)),
                        _ => {
                            return Err(RpcError::params(
                                "cook_temp_c must be a number between 0 and 600 °C, or null",
                            ));
                        }
                    },
                };
                let cook_duration_sec = match args.get("cook_duration_sec") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(v) => match v.as_i64() {
                        Some(d) if (0..=604_800).contains(&d) => Some(Some(d)),
                        _ => {
                            return Err(RpcError::params(
                                "cook_duration_sec must be an integer between 0 and 604800, or null",
                            ));
                        }
                    },
                };
                let outcome = match args.get("outcome") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(Value::String(s)) => {
                        if s.trim().chars().count() > 40 {
                            return Err(RpcError::params("outcome must be 40 characters or fewer"));
                        }
                        Some(Some(s.clone()))
                    }
                    _ => return Err(RpcError::params("outcome must be a string or null")),
                };
                let cut_weight = match args.get("cut_weight") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(Value::String(s)) => {
                        if s.trim().chars().count() > 48 {
                            return Err(RpcError::params(
                                "cut_weight must be 48 characters or fewer",
                            ));
                        }
                        Some(Some(s.clone()))
                    }
                    _ => return Err(RpcError::params("cut_weight must be a string or null")),
                };
                let fuel_setup = match args.get("fuel_setup") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(Value::String(s)) => {
                        if s.trim().chars().count() > 80 {
                            return Err(RpcError::params(
                                "fuel_setup must be 80 characters or fewer",
                            ));
                        }
                        Some(Some(s.clone()))
                    }
                    _ => return Err(RpcError::params("fuel_setup must be a string or null")),
                };
                let cook_photo = match args.get("cook_photo") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(Value::String(s)) => {
                        if !crate::api::is_safe_upload_image_path(s) {
                            return Err(RpcError::params(
                                "cook_photo must be a valid same-origin /uploads/*.{jpg,jpeg,png,webp,gif} path or null",
                            ));
                        }
                        Some(Some(s.clone()))
                    }
                    _ => return Err(RpcError::params("cook_photo must be a string or null")),
                };
                let patch = storage::CookLogUpdate {
                    rating,
                    note: note.to_string(),
                    made_at,
                    cook_duration_sec,
                    pull_temp_c,
                    cook_source,
                    cook_temp_c,
                    outcome,
                    cut_weight,
                    fuel_setup,
                    cook_photo,
                };
                match storage::update_cook_log(log_id, &c.id, &patch) {
                    Ok(0) => tool_error(format!("Cook log not found: {log_id}")),
                    Ok(_) => tool_text(&json!({ "ok": true, "updated": log_id })),
                    Err(e) => tool_error(format!("Failed to update cook log: {e}")),
                }
            }
        },
        "get_cook_stats" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let stats = storage::get_user_cook_stats(&c.id);
                tool_text(&json!(stats))
            }
        },
        "get_user_preferences" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let prefs = storage::get_user_preferences(&c.id);
                tool_text(&json!(prefs))
            }
        },
        "list_collections" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let collections = storage::list_collections_for_user(&c.id);
                tool_text(&json!({ "collections": collections, "count": collections.len() }))
            }
        },
        "delete_tag" => match require_auth(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(target_tag) = args
                    .get("tag")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return Err(RpcError::params("Missing required argument: tag"));
                };
                let mut updated = 0usize;
                for mut r in storage::list_recipes_for_user(Some(&c.id)) {
                    if r.owner_id != c.id && !c.is_admin {
                        continue;
                    }
                    let before = r.tags.len();
                    r.tags.retain(|t| !t.eq_ignore_ascii_case(target_tag));
                    if r.tags.len() != before && storage::save_recipe(&r).is_ok() {
                        updated += 1;
                    }
                }
                tool_text(&json!({ "ok": true, "tag": target_tag, "recipes_updated": updated }))
            }
        },
        "list_admin_jobs" => match require_admin(caller) {
            Err(e) => e,
            Ok(_) => {
                let jobs = crate::jobs::list_jobs();
                tool_text(&json!({ "jobs": jobs, "count": jobs.len() }))
            }
        },
        "run_admin_job" => match require_admin(caller) {
            Err(e) => e,
            Ok(c) => {
                let Some(job_id) = args
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    return Err(RpcError::params("Missing required argument: id"));
                };
                let force = args.get("force").and_then(Value::as_bool).unwrap_or(false);
                let actor = storage::find_user_by_id(&c.id)
                    .map(|u| u.email)
                    .unwrap_or_else(|| c.id.clone());
                match crate::jobs::run_job_now_with_options(job_id, &actor, force) {
                    Ok(job) => tool_text(&json!(job)),
                    Err(e) => tool_error(e),
                }
            }
        },
        other => {
            return Err(RpcError::new(
                METHOD_NOT_FOUND,
                format!("Unknown tool: {other}"),
            ));
        }
    };

    Ok(result)
}

fn rpc_tool_not_found(id: &str) -> Value {
    tool_error(format!("Recipe not found: {id}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, body::Body, http::Request, routing::post};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn mcp_test_state() -> AppState {
        let _ = storage::db_init("", "admin@example.com");
        let rp_origin = url::Url::parse("http://localhost:3000").unwrap();
        let webauthn = std::sync::Arc::new(
            webauthn_rs::WebauthnBuilder::new("localhost", &rp_origin)
                .unwrap()
                .build()
                .unwrap(),
        );
        AppState {
            key: axum_extra::extract::cookie::Key::generate(),
            password_hash: String::new(),
            app_base: "",
            google_oauth: None,
            oidc: None,
            webauthn,
            reg_states: std::sync::Arc::new(std::sync::Mutex::new(Default::default())),
            auth_states: std::sync::Arc::new(std::sync::Mutex::new(Default::default())),
            api_token: Some("mcp-test-tok".to_string()),
            log_buffer: crate::logs::LogBuffer::new(100),
        }
    }

    async fn call_mcp(app: &Router, auth: Option<&str>, payload: Value) -> (StatusCode, Value) {
        let mut builder = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json");
        if let Some(a) = auth {
            builder = builder.header("Authorization", a);
        }
        let req = builder.body(Body::from(payload.to_string())).unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let val = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap_or(Value::Null)
        };
        (status, val)
    }

    #[tokio::test]
    async fn test_mcp_protocol_errors_and_notifications() {
        let state = mcp_test_state();
        let app = Router::new()
            .route("/mcp", post(handle_mcp).get(mcp_get_not_allowed))
            .with_state(state);

        // GET /mcp -> 405
        let get_res = app
            .clone()
            .oneshot(Request::builder().uri("/mcp").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(get_res.status(), StatusCode::METHOD_NOT_ALLOWED);

        let auth = Some("Bearer mcp-test-tok");

        // Unauthenticated POST /mcp -> 401 with WWW-Authenticate resource_metadata
        let (unauth_st, _) = call_mcp(
            &app,
            None,
            json!({"jsonrpc": "2.0", "id": 0, "method": "initialize"}),
        )
        .await;
        assert_eq!(unauth_st, StatusCode::UNAUTHORIZED);

        // Invalid JSON -> PARSE_ERROR
        let bad_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Authorization", "Bearer mcp-test-tok")
            .body(Body::from("{not json"))
            .unwrap();
        let bad_res = app.clone().oneshot(bad_req).await.unwrap();
        let bad_bytes = bad_res.into_body().collect().await.unwrap().to_bytes();
        let bad_json: Value = serde_json::from_slice(&bad_bytes).unwrap();
        assert_eq!(bad_json["error"]["code"], PARSE_ERROR);

        // Batch request -> INVALID_REQUEST
        let (_, batch) = call_mcp(&app, auth, json!([{"jsonrpc": "2.0"}])).await;
        assert_eq!(batch["error"]["code"], INVALID_REQUEST);

        // Missing method -> INVALID_REQUEST
        let (_, no_method) = call_mcp(&app, auth, json!({"jsonrpc": "2.0", "id": 1})).await;
        assert_eq!(no_method["error"]["code"], INVALID_REQUEST);

        // Notification (no id) -> 202 Accepted
        let (st, _) = call_mcp(
            &app,
            auth,
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        )
        .await;
        assert_eq!(st, StatusCode::ACCEPTED);

        // ping
        let (_, ping) = call_mcp(
            &app,
            auth,
            json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
        )
        .await;
        assert!(ping["result"].is_object());

        // Unknown method -> METHOD_NOT_FOUND
        let (_, unk) = call_mcp(
            &app,
            auth,
            json!({"jsonrpc": "2.0", "id": 3, "method": "bogus/method"}),
        )
        .await;
        assert_eq!(unk["error"]["code"], METHOD_NOT_FOUND);
    }

    #[tokio::test]
    async fn test_mcp_full_recipe_notes_mealplan_shopping_and_admin_tools() {
        let state = mcp_test_state();
        state.log_buffer.push("INFO", "mcp_test", "hello mcp log");
        let app = Router::new()
            .route("/mcp", post(handle_mcp))
            .with_state(state);
        let auth = Some("Bearer mcp-test-tok");

        // create_recipe
        let (_, created) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {
                    "name": "create_recipe",
                    "arguments": {
                        "title": "MCP Coverage Toast",
                        "ingredients": ["2 slices bread", "10 g butter"],
                        "markdown": "Toast bread and butter.",
                        "tags": ["breakfast"],
                        "servings": 1,
                        "prep_time": "2 min",
                        "cook_time": "3 min"
                    }
                }
            }),
        )
        .await;
        assert_eq!(created["result"]["isError"], false);
        let text = created["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(text).unwrap();
        let rid = parsed["id"].as_str().unwrap().to_string();

        // get_recipe
        let (_, got) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": { "name": "get_recipe", "arguments": { "id": rid } }
            }),
        )
        .await;
        assert_eq!(got["result"]["isError"], false);

        // update_recipe
        let (_, upd) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": { "name": "update_recipe", "arguments": { "id": rid, "description": "Crispy!" } }
            }),
        )
        .await;
        assert_eq!(upd["result"]["isError"], false);

        // toggle_favorite
        let (_, fav) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": { "name": "toggle_favorite", "arguments": { "id": rid } }
            }),
        )
        .await;
        assert_eq!(fav["result"]["isError"], false);

        // save & get notes
        let (_, sn) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 5, "method": "tools/call",
                "params": { "name": "save_recipe_notes", "arguments": { "id": rid, "notes": "Use sourdough" } }
            }),
        )
        .await;
        assert_eq!(sn["result"]["isError"], false);
        let (_, gn) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 6, "method": "tools/call",
                "params": { "name": "get_recipe_notes", "arguments": { "id": rid } }
            }),
        )
        .await;
        assert_eq!(gn["result"]["isError"], false);

        // meal plan add/get/remove
        let (_, mp_add) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                "params": { "name": "add_to_meal_plan", "arguments": { "recipe_ids": [rid] } }
            }),
        )
        .await;
        assert_eq!(mp_add["result"]["isError"], false);
        let (_, mp_get) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 8, "method": "tools/call",
                "params": { "name": "get_meal_plan", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(mp_get["result"]["isError"], false);
        let (_, mp_rm) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 9, "method": "tools/call",
                "params": { "name": "remove_from_meal_plan", "arguments": { "recipe_id": rid } }
            }),
        )
        .await;
        assert_eq!(mp_rm["result"]["isError"], false);

        // shopping list generate & get
        let (_, sl_gen) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 10, "method": "tools/call",
                "params": { "name": "generate_shopping_list", "arguments": { "recipe_ids": [rid] } }
            }),
        )
        .await;
        assert_eq!(sl_gen["result"]["isError"], false);
        let (_, sl_get) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 11, "method": "tools/call",
                "params": { "name": "get_shopping_list", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(sl_get["result"]["isError"], false);

        // temps & spices
        let (_, temps) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 12, "method": "tools/call",
                "params": { "name": "get_cooking_temps", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(temps["result"]["isError"], false);
        let (_, spices) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 13, "method": "tools/call",
                "params": { "name": "get_spices", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(spices["result"]["isError"], false);

        // admin tools
        let (_, sys) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 14, "method": "tools/call",
                "params": { "name": "get_system_info", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(sys["result"]["isError"], false);
        let (_, logs) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 15, "method": "tools/call",
                "params": { "name": "get_application_logs", "arguments": { "limit": 10, "level": "INFO" } }
            }),
        )
        .await;
        assert_eq!(logs["result"]["isError"], false);

        // list_recipes with filters & delete_recipe
        let (_, listed) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 16, "method": "tools/call",
                "params": { "name": "list_recipes", "arguments": { "search": "Toast", "tag": "breakfast", "favorites_only": true } }
            }),
        )
        .await;
        assert_eq!(listed["result"]["isError"], false);

        let (_, del) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 17, "method": "tools/call",
                "params": { "name": "delete_recipe", "arguments": { "id": rid } }
            }),
        )
        .await;
        assert_eq!(del["result"]["isError"], false);

        // unknown tool -> METHOD_NOT_FOUND
        let (_, unk_tool) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 18, "method": "tools/call",
                "params": { "name": "no_such_tool", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(unk_tool["error"]["code"], METHOD_NOT_FOUND);
    }

    #[tokio::test]
    async fn test_mcp_combustion_controls() {
        let state = mcp_test_state();
        let app = Router::new()
            .route("/mcp", post(handle_mcp))
            .with_state(state);
        let auth = Some("Bearer mcp-test-tok");

        // Create a recipe to archive into
        let (_, created) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {
                    "name": "create_recipe",
                    "arguments": {
                        "title": "MCP Combustion Steak",
                        "ingredients": ["1 ribeye"],
                        "markdown": "## Steps\n1. Sear."
                    }
                }
            }),
        )
        .await;
        let payload: Value =
            serde_json::from_str(created["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let rid = payload["id"].as_str().unwrap().to_string();

        // Push a reading
        let (_, pushed) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": {
                    "name": "push_combustion_reading",
                    "arguments": {
                        "probe_id": "mcp-probe-1",
                        "recipe_id": rid,
                        "core_c": 52.5,
                        "surface_c": 71.0,
                        "ambient_c": 125.0,
                        "target_c": 54.0,
                        "timestamp_sec": 120.0
                    }
                }
            }),
        )
        .await;
        assert_eq!(pushed["result"]["isError"], false);

        // Read live state
        let (_, live) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": { "name": "get_combustion_live", "arguments": { "probe_id": "mcp-probe-1" } }
            }),
        )
        .await;
        let live_json: Value =
            serde_json::from_str(live["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(live_json["probes"].as_array().unwrap().len(), 1);
        assert_eq!(live_json["probes"][0]["latest"]["core_c"], 52.5);

        // Archive live session to recipe cook log
        let (_, archived) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": {
                    "name": "archive_combustion_live",
                    "arguments": { "probe_id": "mcp-probe-1", "recipe_id": rid, "note": "MCP test cook", "rating": 5 }
                }
            }),
        )
        .await;
        assert_eq!(archived["result"]["isError"], false);
        let arch_json: Value =
            serde_json::from_str(archived["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let log_id = arch_json["cook_log"]["id"].as_str().unwrap().to_string();
        if let Some(csv_url) = arch_json["csv_url"].as_str() {
            let fname = csv_url.trim_start_matches("/uploads/");
            let _ = std::fs::remove_file(std::path::Path::new("data/uploads").join(fname));
        }

        // List combustion history
        let (_, hist) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 5, "method": "tools/call",
                "params": { "name": "get_combustion_history", "arguments": { "combustion_only": true } }
            }),
        )
        .await;
        let hist_json: Value =
            serde_json::from_str(hist["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert!(
            hist_json["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["id"] == log_id)
        );

        // Update cook log rating & note
        let (_, upd_log) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 50, "method": "tools/call",
                "params": { "name": "update_cook_log", "arguments": { "log_id": log_id, "rating": 5, "note": "Updated via MCP" } }
            }),
        )
        .await;
        assert_eq!(upd_log["result"]["isError"], false);

        // New read/admin MCP tools
        for tool in [
            "get_cook_stats",
            "get_user_preferences",
            "list_collections",
            "list_admin_jobs",
        ] {
            let (_, resp) = call_mcp(
                &app,
                auth,
                json!({
                    "jsonrpc": "2.0", "id": 51, "method": "tools/call",
                    "params": { "name": tool, "arguments": {} }
                }),
            )
            .await;
            assert_eq!(resp["result"]["isError"], false, "tool {tool} failed");
        }

        // Delete tag
        let (_, del_tag) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 52, "method": "tools/call",
                "params": { "name": "delete_tag", "arguments": { "tag": "nonexistent-mcp-tag" } }
            }),
        )
        .await;
        assert_eq!(del_tag["result"]["isError"], false);

        // Run admin job
        let (_, run_job) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 53, "method": "tools/call",
                "params": { "name": "run_admin_job", "arguments": { "id": "job_log_prune" } }
            }),
        )
        .await;
        assert_eq!(run_job["result"]["isError"], false);

        // Delete cook log
        let (_, del_log) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 6, "method": "tools/call",
                "params": { "name": "delete_cook_log", "arguments": { "log_id": log_id } }
            }),
        )
        .await;
        assert_eq!(del_log["result"]["isError"], false);

        // Clear live hub
        let (_, cleared) = call_mcp(
            &app,
            auth,
            json!({
                "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                "params": { "name": "clear_combustion_live", "arguments": { "probe_id": "mcp-probe-1" } }
            }),
        )
        .await;
        assert_eq!(cleared["result"]["isError"], false);
    }

    #[test]
    fn test_is_dessert_recipe() {
        let make = |title: &str, tags: &[&str]| Recipe {
            id: "test-id".to_string(),
            title: title.to_string(),
            tags: tags.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        };

        assert!(is_dessert_recipe(&make("Mystery Dish", &["dessert"])));
        assert!(is_dessert_recipe(&make("Mystery Dish", &["Pudding"])));
        assert!(is_dessert_recipe(&make(
            "Mystery Dish",
            &["Chocolate Dessert"]
        )));
        assert!(is_dessert_recipe(&make("Chocolate Brownies", &[])));
        assert!(is_dessert_recipe(&make("Apple Pie", &[])));
        assert!(is_dessert_recipe(&make("Sticky Toffee Pudding", &[])));
        assert!(is_dessert_recipe(&make("Victoria Sponge Cake", &[])));

        assert!(!is_dessert_recipe(&make("Shepherd's Pie", &[])));
        assert!(!is_dessert_recipe(&make("Yorkshire Pudding", &[])));
        assert!(!is_dessert_recipe(&make("Sweet Potato Curry", &[])));
        assert!(!is_dessert_recipe(&make("Crispy Fish Cakes", &[])));
        assert!(!is_dessert_recipe(&make("Roast Chicken", &[])));
        assert!(!is_dessert_recipe(&make("Chocolate Brownies", &["dinner"])));
    }

    #[tokio::test]
    async fn test_mcp_suggest_meal_plan_and_update_cook_log_made_at() {
        let state = mcp_test_state();
        let token = state.api_token.clone().unwrap();
        let auth = format!("Bearer {token}");
        let app = Router::new()
            .route("/mcp", post(handle_mcp).get(mcp_get_not_allowed))
            .with_state(state);
        let admin = storage::find_user_by_email("admin@example.com").unwrap();

        let dessert_id = format!("mcp-des-{}", uuid::Uuid::new_v4().as_simple());
        let dinner_id = format!("mcp-din-{}", uuid::Uuid::new_v4().as_simple());
        storage::save_recipe(&Recipe {
            id: dessert_id.clone(),
            title: "MCP Strawberry Cheesecake".to_string(),
            tags: vec!["dessert".to_string()],
            owner_id: admin.id.clone(),
            is_public: true,
            ..Default::default()
        })
        .unwrap();
        storage::save_recipe(&Recipe {
            id: dinner_id.clone(),
            title: "MCP Garlic Lemon Chicken".to_string(),
            tags: vec!["dinner".to_string()],
            owner_id: admin.id.clone(),
            is_public: true,
            ..Default::default()
        })
        .unwrap();

        let (_, res) = call_mcp(
            &app,
            Some(&auth),
            json!({
                "jsonrpc": "2.0", "id": 10, "method": "tools/call",
                "params": { "name": "suggest_meal_plan", "arguments": { "count": 50 } }
            }),
        )
        .await;
        assert_eq!(res["result"]["isError"], false);
        let txt = res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(!txt.contains("MCP Strawberry Cheesecake"));

        let log = storage::add_cook_log(&dinner_id, &admin.id, Some(4), "Initial").unwrap();
        let new_ts = log.made_at - 86_400 * 4;
        let (_, upd) = call_mcp(
            &app,
            Some(&auth),
            json!({
                "jsonrpc": "2.0", "id": 11, "method": "tools/call",
                "params": {
                    "name": "update_cook_log",
                    "arguments": {
                        "log_id": log.id,
                        "rating": 5,
                        "note": "Backdated via MCP",
                        "made_at": new_ts,
                        "cook_duration_sec": 5400,
                        "outcome": "Spot On",
                        "cut_weight": "2.1 kg",
                        "fuel_setup": "Applewood",
                        "cook_photo": "/uploads/mcp-cook.png"
                    }
                }
            }),
        )
        .await;
        assert_eq!(upd["result"]["isError"], false);
        let updated_entry = &storage::list_cook_logs(&dinner_id, &admin.id)[0];
        assert_eq!(updated_entry.made_at, new_ts);
        assert_eq!(updated_entry.cook_duration_sec, Some(5400));
        assert_eq!(updated_entry.outcome.as_deref(), Some("Spot On"));
        assert_eq!(updated_entry.cut_weight.as_deref(), Some("2.1 kg"));
        assert_eq!(updated_entry.fuel_setup.as_deref(), Some("Applewood"));
        assert_eq!(
            updated_entry.cook_photo.as_deref(),
            Some("/uploads/mcp-cook.png")
        );

        let _ = storage::delete_recipe(&dessert_id);
        let _ = storage::delete_recipe(&dinner_id);
    }

    #[tokio::test]
    async fn test_mcp_recipe_cook_and_pull_temps() {
        let state = mcp_test_state();
        let token = state.api_token.clone().unwrap();
        let auth = format!("Bearer {token}");
        let app = Router::new()
            .route("/mcp", post(handle_mcp).get(mcp_get_not_allowed))
            .with_state(state);

        let (_, created) = call_mcp(
            &app,
            Some(&auth),
            json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {
                    "name": "create_recipe",
                    "arguments": {
                        "title": "MCP Pork Roast",
                        "markdown": "1. Roast.",
                        "desired_cook_temp_c": 63.0,
                        "pull_temp_c": 57.5
                    }
                }
            }),
        )
        .await;
        assert_eq!(created["result"]["isError"], false);
        let created_json: Value =
            serde_json::from_str(created["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let rid = created_json["id"].as_str().unwrap().to_string();

        let stored = storage::read_recipe(&rid).unwrap();
        assert_eq!(stored.desired_cook_temp_c, Some(63.0));
        assert_eq!(stored.pull_temp_c, Some(57.5));

        let (_, updated) = call_mcp(
            &app,
            Some(&auth),
            json!({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": {
                    "name": "update_recipe",
                    "arguments": {
                        "id": rid,
                        "desired_cook_temp_c": 60.0,
                        "pull_temp_c": null
                    }
                }
            }),
        )
        .await;
        assert_eq!(updated["result"]["isError"], false);

        let after_update = storage::read_recipe(&rid).unwrap();
        assert_eq!(after_update.desired_cook_temp_c, Some(60.0));
        assert_eq!(after_update.pull_temp_c, None);

        let _ = storage::delete_recipe(&rid);
    }
}
