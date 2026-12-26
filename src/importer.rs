use crate::models::{LdRecipe, Recipe};
use reqwest::StatusCode;
use scraper::{Html, Selector};
use serde_json::Value;
use thiserror::Error;
use tracing::{error, info, warn};

#[derive(Debug, Error)]
pub enum ImportError {
    #[error("Failed to fetch URL: {0}")]
    FetchFailed(String),
    #[error("Failed to parse recipe from page")]
    ParseFailed,
    #[error("Gemini AI rate limit reached. Please try again later.")]
    RateLimited,
    #[error("Gemini API key not set")]
    NoApiKey,
    #[error("AI failed to extract recipe: {0}")]
    AiFailed(String),
}

pub(crate) fn is_safe_ip(ip: std::net::IpAddr) -> bool {
    let ip = match ip {
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                std::net::IpAddr::V4(v4)
            } else {
                std::net::IpAddr::V6(v6)
            }
        }
        other => other,
    };
    match ip {
        std::net::IpAddr::V4(ipv4) => {
            let octets = ipv4.octets();
            let is_cgnat = octets[0] == 100 && (64..=127).contains(&octets[1]);
            let is_this_network = octets[0] == 0;
            let is_doc = (octets[0] == 192 && octets[1] == 0 && octets[2] == 2)
                || (octets[0] == 198 && octets[1] == 51 && octets[2] == 100)
                || (octets[0] == 203 && octets[1] == 0 && octets[2] == 113);
            let is_benchmark = octets[0] == 198 && (octets[1] == 18 || octets[1] == 19);
            let is_reserved = octets[0] >= 240;
            !ipv4.is_loopback()
                && !ipv4.is_private()
                && !ipv4.is_link_local()
                && !ipv4.is_unspecified()
                && !ipv4.is_broadcast()
                && !ipv4.is_multicast()
                && !is_cgnat
                && !is_this_network
                && !is_doc
                && !is_benchmark
                && !is_reserved
        }
        std::net::IpAddr::V6(ipv6) => {
            let segs = ipv6.segments();
            let is_ula = (segs[0] & 0xfe00) == 0xfc00; // fc00::/7
            let is_link_local = (segs[0] & 0xffc0) == 0xfe80; // fe80::/10
            let is_doc = segs[0] == 0x2001 && segs[1] == 0x0db8; // 2001:db8::/32
            !ipv6.is_loopback()
                && !ipv6.is_unspecified()
                && !ipv6.is_multicast()
                && !is_ula
                && !is_link_local
                && !is_doc
        }
    }
}

#[cfg(test)]
async fn validate_url_host(url_str: &str) -> Result<(), ImportError> {
    validate_and_resolve_url(url_str).await.map(|_| ())
}

pub(crate) async fn validate_and_resolve_url(
    url_str: &str,
) -> Result<(url::Url, String, std::net::SocketAddr), ImportError> {
    let parsed = url::Url::parse(url_str)
        .map_err(|e| ImportError::FetchFailed(format!("Invalid URL: {}", e)))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ImportError::FetchFailed(format!(
            "Unsupported URL scheme: {}",
            parsed.scheme()
        )));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| ImportError::FetchFailed("Missing host in URL".to_string()))?
        .to_string();
    let host_unbracketed = host.trim_start_matches('[').trim_end_matches(']');
    let port = parsed
        .port()
        .unwrap_or_else(|| if parsed.scheme() == "https" { 443 } else { 80 });

    let addr_str = format!("{}:{}", host, port);
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host(&addr_str)
        .await
        .map_err(|e| ImportError::FetchFailed(format!("DNS lookup failed for {}: {}", host, e)))?
        .collect();

    if addrs.is_empty() {
        return Err(ImportError::FetchFailed(format!(
            "DNS lookup returned no addresses for {}",
            host
        )));
    }

    for addr in &addrs {
        if !is_safe_ip(addr.ip()) {
            warn!(
                "Blocked fetch request to unsafe host IP: {} (from host {})",
                addr.ip(),
                host
            );
            return Err(ImportError::FetchFailed(
                "Access to private/local networks is forbidden".to_string(),
            ));
        }
    }

    Ok((parsed, host_unbracketed.to_string(), addrs[0]))
}

pub(crate) async fn ssrf_safe_get_bytes(
    url_str: &str,
    default_headers: Option<reqwest::header::HeaderMap>,
    user_agent: Option<&str>,
    timeout_secs: u64,
    max_bytes: usize,
    use_cookies: bool,
) -> Result<(url::Url, Vec<u8>), ImportError> {
    const MAX_REDIRECTS: usize = 5;
    let mut current_url = url_str.to_string();

    for _hop in 0..=MAX_REDIRECTS {
        let (parsed, resolve_host, pinned_addr) = validate_and_resolve_url(&current_url).await?;
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(timeout_secs))
            .resolve(&resolve_host, pinned_addr);
        if let Some(ua) = user_agent {
            builder = builder.user_agent(ua);
        }
        if let Some(ref hdrs) = default_headers {
            builder = builder.default_headers(hdrs.clone());
        }
        if use_cookies {
            builder = builder.cookie_store(true);
        }
        let client = builder
            .build()
            .map_err(|e| ImportError::FetchFailed(e.to_string()))?;

        let res = client
            .get(parsed.as_str())
            .send()
            .await
            .map_err(|e| ImportError::FetchFailed(e.to_string()))?;

        if res.status().is_redirection() {
            let loc = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    ImportError::FetchFailed("Redirect missing Location header".to_string())
                })?;
            let next_url = parsed
                .join(loc)
                .map_err(|e| ImportError::FetchFailed(format!("Invalid redirect URL: {e}")))?;
            if !matches!(next_url.scheme(), "http" | "https") {
                return Err(ImportError::FetchFailed(
                    "Redirect to unsupported URL scheme blocked".to_string(),
                ));
            }
            current_url = next_url.to_string();
            continue;
        }

        if !res.status().is_success() {
            warn!("Failed to fetch URL {}: Status {}", parsed, res.status());
            return Err(ImportError::FetchFailed(res.status().to_string()));
        }

        if let Some(cl) = res.content_length()
            && cl as usize > max_bytes
        {
            return Err(ImportError::FetchFailed(
                "Response exceeds maximum allowed size".to_string(),
            ));
        }

        let bytes = res
            .bytes()
            .await
            .map_err(|e| ImportError::FetchFailed(e.to_string()))?;
        if bytes.len() > max_bytes {
            return Err(ImportError::FetchFailed(
                "Response exceeds maximum allowed size".to_string(),
            ));
        }
        return Ok((parsed, bytes.to_vec()));
    }

    Err(ImportError::FetchFailed("Too many redirects".to_string()))
}

fn is_youtube_host(url_str: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url_str) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    matches!(
        parsed.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
        Some("youtube.com" | "www.youtube.com" | "m.youtube.com" | "youtu.be")
    )
}

/// Downloads an external recipe image (SSRF-validated), optimizes it to WebP
/// in `data/uploads/`, and pre-generates a 480px thumbnail. Returns `uploads/<file>.webp`
/// on success, or `None` so callers can safely keep the original URL as fallback.
pub async fn cache_external_image(url: &str) -> Option<String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return None;
    }
    let (_, bytes) = match ssrf_safe_get_bytes(
        trimmed,
        None,
        Some("Mozilla/5.0 (compatible; RecipeManager/1.0)"),
        10,
        10 * 1024 * 1024,
        false,
    )
    .await
    {
        Ok(res) => res,
        Err(e) => {
            warn!(
                "Skipping external image cache for {} (SSRF check): {}",
                trimmed, e
            );
            return None;
        }
    };
    if bytes.is_empty() {
        return None;
    }

    let processed = crate::storage::process_image(&bytes).ok()?;
    let _ = std::fs::create_dir_all("data/uploads");
    let filename = format!("{}.webp", uuid::Uuid::new_v4());
    let path = format!("data/uploads/{filename}");
    if std::fs::write(&path, &processed).is_err() {
        return None;
    }
    let _ = crate::storage::generate_or_get_thumbnail(&filename);
    info!(
        "Cached external recipe image {} -> uploads/{}",
        trimmed, filename
    );
    Some(format!("uploads/{filename}"))
}

pub async fn import_recipe_from_url(url: &str) -> Result<Recipe, ImportError> {
    if is_youtube_host(url) {
        return import_recipe_from_youtube(url).await;
    }

    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8".parse().unwrap());
    headers.insert("accept-language", "en-US,en;q=0.9".parse().unwrap());
    headers.insert(
        "sec-ch-ua",
        "\"Chromium\";v=\"124\", \"Google Chrome\";v=\"124\", \"Not-A.Brand\";v=\"99\""
            .parse()
            .unwrap(),
    );
    headers.insert("sec-ch-ua-mobile", "?0".parse().unwrap());
    headers.insert("sec-ch-ua-platform", "\"Windows\"".parse().unwrap());
    headers.insert("sec-fetch-dest", "document".parse().unwrap());
    headers.insert("sec-fetch-mode", "navigate".parse().unwrap());
    headers.insert("sec-fetch-site", "none".parse().unwrap());
    headers.insert("sec-fetch-user", "?1".parse().unwrap());
    headers.insert("upgrade-insecure-requests", "1".parse().unwrap());

    let (_, bytes) = ssrf_safe_get_bytes(
        url,
        Some(headers),
        Some("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"),
        20,
        15 * 1024 * 1024,
        true,
    )
    .await?;
    let body = String::from_utf8_lossy(&bytes).into_owned();

    let (ld_recipe, og_image) = {
        let document = Html::parse_document(&body);
        let ld_selector = Selector::parse("script[type=\"application/ld+json\"]").unwrap();
        let mut ld_res = None;

        for element in document.select(&ld_selector) {
            let text = element.inner_html();
            if let Some(recipe_data) = extract_recipe_from_json(&text) {
                let recipe = convert_ld_to_recipe(recipe_data, url);
                // If we got valid ingredients and instructions, return it
                if !recipe.ingredients.is_empty() && !recipe.markdown.is_empty() {
                    ld_res = Some(recipe);
                    break;
                }
            }
        }

        let og_selector = Selector::parse("meta[property=\"og:image\"]").unwrap();
        let og_image = document
            .select(&og_selector)
            .next()
            .and_then(|el| el.value().attr("content"))
            .map(decode_html);

        (ld_res, og_image)
    };

    if let Some(recipe) = ld_recipe {
        return Ok(recipe);
    }

    // Fallback: Try Gemini on the text content
    info!(
        "LD+JSON failed or incomplete for {}, falling back to Gemini",
        url
    );

    let text = match html2text::from_read(body.as_bytes(), 80) {
        Ok(t) => t,
        Err(e) => {
            warn!("Failed to convert HTML to text: {:?}", e);
            return Err(ImportError::ParseFailed);
        }
    };
    info!("Extracted {} characters of text for Gemini", text.len());

    match import_recipe_from_text(&text).await {
        Ok(mut ai_recipe) => {
            ai_recipe.source_url = Some(url.to_string());
            if ai_recipe.image.is_none() {
                ai_recipe.image = og_image;
            }
            if let Some(ref img_url) = ai_recipe.image
                && let Some(cached) = cache_external_image(img_url).await
            {
                ai_recipe.image = Some(cached);
            }
            Ok(ai_recipe)
        }
        Err(e) => {
            warn!("Gemini fallback failed for {}: {:?}", url, e);
            Err(e)
        }
    }
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct GeminiModelInfo {
    pub id: String,
    pub display_name: String,
}

pub async fn list_gemini_models() -> Result<Vec<GeminiModelInfo>, String> {
    let api_key = get_gemini_api_key()
        .ok_or_else(|| "Gemini API key is not configured in Admin Settings or env".to_string())?;
    let url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200";
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;
    let resp = client
        .get(url)
        .header("x-goog-api-key", &api_key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "Timed out after 15s fetching Gemini models".to_string()
            } else {
                format!("Failed to fetch Gemini models: {e}")
            }
        })?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        let preview: String = text.chars().take(160).collect();
        return Err(format!("Gemini returned HTTP {status}: {preview}"));
    }
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from Gemini models endpoint: {e}"))?;
    let mut models: Vec<GeminiModelInfo> = json["models"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|m| {
                    m["supportedGenerationMethods"]
                        .as_array()
                        .is_some_and(|methods| {
                            methods
                                .iter()
                                .any(|v| v.as_str() == Some("generateContent"))
                        })
                })
                .filter_map(|m| {
                    let raw_name = m["name"].as_str()?;
                    let id = raw_name
                        .strip_prefix("models/")
                        .unwrap_or(raw_name)
                        .to_string();
                    if !id.starts_with("gemini") {
                        return None;
                    }
                    let display_name = m["displayName"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&id)
                        .to_string();
                    Some(GeminiModelInfo { id, display_name })
                })
                .collect()
        })
        .unwrap_or_default();
    models.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(models)
}

fn supports_thinking_level(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    m.starts_with("gemini-4")
        || m.starts_with("gemini-3")
        || m.contains("helium")
        || m.contains("hydrogen")
        || m.contains("carbon")
        || m.contains("neon")
}

pub async fn test_gemini_api_key(model_override: Option<&str>) -> Result<String, String> {
    let api_key = get_gemini_api_key()
        .ok_or_else(|| "Gemini API key is not configured in Admin Settings or env".to_string())?;
    let model = model_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| crate::storage::get_setting("gemini_model").filter(|s| !s.trim().is_empty()))
        .or_else(|| {
            std::env::var("GEMINI_MODEL")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_else(|| "gemini-flash-latest".to_string());

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        model
    );
    let base_body = serde_json::json!({
        "contents": [{ "parts": [{ "text": "Reply with OK" }] }]
    });
    let mut body = base_body.clone();
    let used_thinking = supports_thinking_level(&model);
    if used_thinking {
        body["generationConfig"] = serde_json::json!({
            "thinkingConfig": { "thinkingLevel": "LOW" }
        });
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let mut resp = client
        .post(&url)
        .header("x-goog-api-key", &api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                format!("Gemini request timed out after 60s for '{model}'")
            } else {
                format!("Gemini request failed for '{model}': {e}")
            }
        })?;
    let mut status = resp.status();
    let mut text = if status.is_success() {
        String::new()
    } else {
        resp.text().await.unwrap_or_default()
    };
    if used_thinking
        && status == reqwest::StatusCode::BAD_REQUEST
        && text.to_ascii_lowercase().contains("thinking")
    {
        resp = client
            .post(&url)
            .header("x-goog-api-key", &api_key)
            .json(&base_body)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    format!("Gemini request timed out after 60s for '{model}'")
                } else {
                    format!("Gemini request failed for '{model}': {e}")
                }
            })?;
        status = resp.status();
        text = if status.is_success() {
            String::new()
        } else {
            resp.text().await.unwrap_or_default()
        };
    }
    if status.is_success() {
        Ok(format!("Gemini API key valid (model: {model})"))
    } else {
        let preview: String = text.chars().take(200).collect();
        Err(format!(
            "Gemini '{model}' returned HTTP {status}: {preview}"
        ))
    }
}

fn get_nutrition_gemini_model() -> String {
    crate::storage::get_setting("gemini_nutrition_model")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("GEMINI_NUTRITION_MODEL")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_else(|| "gemini-flash-lite-latest".to_string())
}

fn apply_minimal_thinking_config(model: &str, body: &mut serde_json::Value) {
    let lower = model.to_ascii_lowercase();
    if lower.starts_with("gemini-2.5") {
        body["generationConfig"]["thinkingConfig"] = serde_json::json!({ "thinkingBudget": 0 });
    } else if supports_thinking_level(model) {
        body["generationConfig"]["thinkingConfig"] =
            serde_json::json!({ "thinkingLevel": "MINIMAL" });
    }
}

#[derive(Debug, Clone)]
pub struct NutritionBatchItem {
    pub id: String,
    pub title: String,
    pub servings: Option<u32>,
    pub ingredients: Vec<String>,
}

#[derive(Debug, serde::Deserialize)]
struct CompactNutrition {
    #[serde(alias = "calories")]
    cal: Option<f64>,
    #[serde(alias = "protein_g")]
    p: Option<f64>,
    #[serde(alias = "carbs_g")]
    c: Option<f64>,
    #[serde(alias = "fat_g")]
    f: Option<f64>,
    #[serde(alias = "fiber_g")]
    fi: Option<f64>,
    #[serde(alias = "sugar_g")]
    s: Option<f64>,
    #[serde(alias = "sodium_mg")]
    na: Option<f64>,
}

impl From<CompactNutrition> for crate::models::NutritionInfo {
    fn from(n: CompactNutrition) -> Self {
        Self {
            calories: n.cal,
            protein_g: n.p,
            carbs_g: n.c,
            fat_g: n.f,
            fiber_g: n.fi,
            sugar_g: n.s,
            sodium_mg: n.na,
            source: Some("ai".to_string()),
        }
    }
}

async fn send_gemini_json(
    api_key: &str,
    model: &str,
    prompt: String,
    timeout_secs: u64,
) -> Result<String, String> {
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        model
    );
    let base_body = serde_json::json!({
        "contents": [{ "parts": [{ "text": prompt }] }],
        "generationConfig": { "responseMimeType": "application/json" }
    });
    let mut body = base_body.clone();
    apply_minimal_thinking_config(model, &mut body);
    let mut used_thinking = body["generationConfig"].get("thinkingConfig").is_some();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    for attempt in 0..3 {
        let resp = client
            .post(&url)
            .header("x-goog-api-key", api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    format!(
                        "Gemini nutrition estimate timed out after {timeout_secs}s for '{model}'"
                    )
                } else {
                    format!("Gemini nutrition request failed: {e}")
                }
            })?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            if used_thinking
                && status == StatusCode::BAD_REQUEST
                && txt.to_ascii_lowercase().contains("thinking")
            {
                body = base_body.clone();
                used_thinking = false;
                continue;
            }
            if (status == StatusCode::SERVICE_UNAVAILABLE
                || status == StatusCode::TOO_MANY_REQUESTS)
                && attempt < 2
            {
                let delay_ms = 1000 * (1u64 << attempt);
                warn!(
                    "Gemini nutrition '{model}' returned HTTP {status} (attempt {}), retrying in {delay_ms}ms",
                    attempt + 1
                );
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                continue;
            }
            let preview: String = txt.chars().take(200).collect();
            return Err(format!("Gemini returned HTTP {status}: {preview}"));
        }
        let json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid JSON from Gemini: {e}"))?;
        let text = json["candidates"][0]["content"]["parts"][0]["text"]
            .as_str()
            .ok_or_else(|| "Gemini returned no nutrition text".to_string())?;
        let cleaned = text
            .trim()
            .trim_start_matches("```json")
            .trim_start_matches("```")
            .trim_end_matches("```")
            .trim();
        return Ok(cleaned.to_string());
    }

    Err(format!("Gemini nutrition request failed for '{model}'"))
}

pub async fn estimate_nutrition_with_gemini(
    title: &str,
    servings: Option<u32>,
    ingredients: &[String],
) -> Result<crate::models::NutritionInfo, String> {
    // Prefer local USDA lookup when ingredient coverage is high (0 API credits).
    if let Some(local) = crate::nutrition::estimate_nutrition_locally(ingredients, servings) {
        return Ok(local);
    }

    let api_key = get_gemini_api_key()
        .ok_or_else(|| "Gemini API key is not configured in Admin Settings or env".to_string())?;
    let model = get_nutrition_gemini_model();

    let servings_str = servings.unwrap_or(1).max(1).to_string();
    let compact_ings = crate::nutrition::compact_ingredients_for_prompt(ingredients);
    let ing_list = compact_ings.join("\n");
    let prompt = format!(
        "Est per-serving nutrition JSON {{\"cal\":n,\"p\":n,\"c\":n,\"f\":n,\"fi\":n,\"s\":n,\"na\":n}} \
         (kcal,g,g,g,g,g,mg):\n{title} ({servings_str} serv)\n{ing_list}"
    );
    let cleaned = send_gemini_json(&api_key, &model, prompt, 60).await?;
    let parsed: CompactNutrition = serde_json::from_str(&cleaned)
        .map_err(|e| format!("Failed to parse nutrition JSON: {e}"))?;
    Ok(parsed.into())
}

/// Estimates per-serving nutrition for multiple recipes in a single Gemini request using
/// compact numeric indices and short JSON keys to drastically reduce API credits.
pub async fn estimate_nutrition_batch_with_gemini(
    items: &[NutritionBatchItem],
) -> Result<std::collections::HashMap<String, crate::models::NutritionInfo>, String> {
    if items.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let api_key = get_gemini_api_key()
        .ok_or_else(|| "Gemini API key is not configured in Admin Settings or env".to_string())?;
    let model = get_nutrition_gemini_model();

    let mut prompt = String::from(
        "Est per-serving nutrition. Return ONLY JSON mapping each index to \
         {\"cal\":n,\"p\":n,\"c\":n,\"f\":n,\"fi\":n,\"s\":n,\"na\":n} (kcal,g,g,g,g,g,mg).\n",
    );
    for (idx, item) in items.iter().enumerate() {
        let srv = item.servings.unwrap_or(1).max(1);
        let compact = crate::nutrition::compact_ingredients_for_prompt(&item.ingredients);
        prompt.push_str(&format!(
            "[{idx}] {} ({srv}s): {}\n",
            item.title,
            compact.join("; ")
        ));
    }

    let cleaned = send_gemini_json(&api_key, &model, prompt, 90).await?;
    let raw_map: std::collections::HashMap<String, CompactNutrition> =
        serde_json::from_str(&cleaned)
            .map_err(|e| format!("Failed to parse batch nutrition JSON: {e}"))?;

    let mut out = std::collections::HashMap::new();
    for (idx, item) in items.iter().enumerate() {
        let key = idx.to_string();
        if let Some(compact) = raw_map.get(&key) {
            let info: crate::models::NutritionInfo = crate::models::NutritionInfo {
                calories: compact.cal,
                protein_g: compact.p,
                carbs_g: compact.c,
                fat_g: compact.f,
                fiber_g: compact.fi,
                sugar_g: compact.s,
                sodium_mg: compact.na,
                source: Some("ai".to_string()),
            };
            if !info.is_empty() {
                out.insert(item.id.clone(), info);
            }
        }
    }
    Ok(out)
}

pub fn has_gemini_api_key() -> bool {
    get_gemini_api_key().is_some()
}

pub struct TagBatchItem {
    pub id: String,
    pub title: String,
    pub prep_time: Option<String>,
    pub cook_time: Option<String>,
    pub ingredients: Vec<String>,
}

/// Suggests concise lowercase cuisine, course, and dietary tags for multiple recipes
/// in a single Gemini request.
pub async fn classify_tags_batch_with_gemini(
    items: &[TagBatchItem],
) -> Result<std::collections::HashMap<String, Vec<String>>, String> {
    if items.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let api_key = get_gemini_api_key()
        .ok_or_else(|| "Gemini API key is not configured in Admin Settings or env".to_string())?;
    let model = get_nutrition_gemini_model();

    let mut prompt = String::from(
        "Assign 2-4 concise lowercase tags per recipe (course, cuisine, protein/dietary like \
         dinner, breakfast, dessert, italian, mexican, asian, british, chicken, beef, vegetarian, \
         vegan, gluten-free, dairy-free, soup, pasta, bbq, quick). Only include dietary tags if \
         clearly supported by the ingredients. Return ONLY JSON mapping each index to a string array.\n",
    );
    for (idx, item) in items.iter().enumerate() {
        let compact = crate::nutrition::compact_ingredients_for_prompt(&item.ingredients);
        let time_info = match (item.prep_time.as_deref(), item.cook_time.as_deref()) {
            (Some(p), Some(c)) if !p.is_empty() || !c.is_empty() => format!(" [p:{p} c:{c}]"),
            (Some(p), None) if !p.is_empty() => format!(" [p:{p}]"),
            (None, Some(c)) if !c.is_empty() => format!(" [c:{c}]"),
            _ => String::new(),
        };
        prompt.push_str(&format!(
            "[{idx}] {}{time_info}: {}\n",
            item.title,
            compact.join("; ")
        ));
    }

    let cleaned = send_gemini_json(&api_key, &model, prompt, 90).await?;
    let raw_map: std::collections::HashMap<String, Vec<String>> = serde_json::from_str(&cleaned)
        .map_err(|e| format!("Failed to parse batch tags JSON: {e}"))?;

    let mut out = std::collections::HashMap::new();
    for (idx, item) in items.iter().enumerate() {
        if let Some(tags) = raw_map.get(&idx.to_string()) {
            let clean: Vec<String> = tags
                .iter()
                .map(|t| t.trim().to_lowercase())
                .filter(|t| !t.is_empty() && t.len() <= 32)
                .take(5)
                .collect();
            if !clean.is_empty() {
                out.insert(item.id.clone(), clean);
            }
        }
    }
    Ok(out)
}

pub const CANONICAL_AISLES: [&str; 9] = [
    "Produce",
    "Meat & Fish",
    "Dairy & Eggs",
    "Bakery",
    "Pantry",
    "Spices & Herbs",
    "Frozen",
    "Drinks",
    "Other",
];

/// Classifies shopping ingredient names into the canonical supermarket aisle names.
pub async fn classify_aisles_batch_with_gemini(
    items: &[String],
) -> Result<std::collections::HashMap<String, String>, String> {
    if items.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let api_key = get_gemini_api_key()
        .ok_or_else(|| "Gemini API key is not configured in Admin Settings or env".to_string())?;
    let model = get_nutrition_gemini_model();

    let mut prompt = String::from(
        "Classify each grocery ingredient into EXACTLY one aisle from: \
         Produce, Meat & Fish, Dairy & Eggs, Bakery, Pantry, Spices & Herbs, Frozen, Drinks, Other. \
         Return ONLY JSON mapping each numeric index string to the aisle name.\n",
    );
    for (idx, name) in items.iter().enumerate() {
        prompt.push_str(&format!("[{idx}] {name}\n"));
    }

    let cleaned = send_gemini_json(&api_key, &model, prompt, 60).await?;
    let raw_map: std::collections::HashMap<String, String> = serde_json::from_str(&cleaned)
        .map_err(|e| format!("Failed to parse batch aisles JSON: {e}"))?;

    let mut out = std::collections::HashMap::new();
    for (idx, name) in items.iter().enumerate() {
        if let Some(aisle) = raw_map.get(&idx.to_string()) {
            let trimmed = aisle.trim();
            if let Some(&canonical) = CANONICAL_AISLES
                .iter()
                .find(|a| a.eq_ignore_ascii_case(trimmed))
                && canonical != "Other"
            {
                out.insert(name.clone(), canonical.to_string());
            }
        }
    }
    Ok(out)
}

fn get_gemini_api_key() -> Option<String> {
    crate::storage::get_setting("gemini_api_key")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("GEMINI_API_KEY").ok())
        .filter(|s| !s.trim().is_empty())
}

pub async fn import_recipe_from_text(text: &str) -> Result<Recipe, ImportError> {
    let api_key = match get_gemini_api_key() {
        Some(key) => key,
        None => {
            warn!("GEMINI_API_KEY not set in admin settings or env, cannot use Gemini fallback");
            return Err(ImportError::NoApiKey);
        }
    };

    let prompt = format!(
        "You are a professional recipe extractor. Extract the recipe from this text: \n\n{}\n\n \
                  Format the response EXACTLY as a JSON object with no markdown formatting around it. \
                  The JSON should match this schema: \
                  {{ \"title\": \"string\", \"description\": \"string or null\", \"servings\": number or null, \
                  \"prep_time\": \"string or null\", \"cook_time\": \"string or null\", \
                  \"ingredients\": [\"string\"], \"markdown\": \"string (use markdown for instructions)\", \"tags\": [\"string\"], \
                  \"nutrition\": {{ \"calories\": number or null, \"protein_g\": number or null, \"carbs_g\": number or null, \"fat_g\": number or null, \"fiber_g\": number or null, \"sugar_g\": number or null, \"sodium_mg\": number or null }} or null }}",
        text
    );

    let parts = vec![serde_json::json!({ "text": prompt })];
    let gemini = call_gemini_api(&api_key, parts).await?;
    Ok(gemini_recipe_to_recipe(gemini))
}

fn extract_recipe_from_json(json_str: &str) -> Option<LdRecipe> {
    let parsed: Value = serde_json::from_str(json_str).ok()?;

    if let Value::Array(arr) = &parsed {
        for item in arr {
            if is_recipe(item) {
                return serde_json::from_value(item.clone()).ok();
            }
        }
    } else if let Value::Object(obj) = &parsed {
        if obj.contains_key("@graph")
            && let Some(Value::Array(arr)) = obj.get("@graph")
        {
            for item in arr {
                if is_recipe(item) {
                    return serde_json::from_value(item.clone()).ok();
                }
            }
        }
        if is_recipe(&parsed) {
            return serde_json::from_value(parsed.clone()).ok();
        }
    }
    None
}

fn is_recipe(val: &Value) -> bool {
    if let Some(t) = val.get("@type") {
        if let Some(s) = t.as_str() {
            return s == "Recipe" || s.contains("Recipe");
        } else if let Some(arr) = t.as_array() {
            return arr.iter().any(|v| v.as_str() == Some("Recipe"));
        }
    }
    false
}

fn parse_nutrition_number(val: &Value) -> Option<f64> {
    match val {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite() && *v >= 0.0),
        Value::String(s) => extract_first_number(s),
        _ => None,
    }
}

fn extract_first_number(raw: &str) -> Option<f64> {
    let decoded = decode_html(raw).replace(',', "");
    let mut num = String::new();
    let mut seen_digit = false;
    let mut seen_dot = false;
    for ch in decoded.chars() {
        if ch.is_ascii_digit() {
            num.push(ch);
            seen_digit = true;
        } else if ch == '.' && !seen_dot && seen_digit {
            num.push(ch);
            seen_dot = true;
        } else if seen_digit {
            break;
        }
    }
    if !seen_digit {
        return None;
    }
    num.parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v >= 0.0)
}

fn parse_ld_nutrition(val: &Value) -> Option<crate::models::NutritionInfo> {
    let obj = val.as_object()?;
    let info = crate::models::NutritionInfo {
        calories: obj.get("calories").and_then(parse_nutrition_number),
        protein_g: obj.get("proteinContent").and_then(parse_nutrition_number),
        carbs_g: obj
            .get("carbohydrateContent")
            .and_then(parse_nutrition_number),
        fat_g: obj.get("fatContent").and_then(parse_nutrition_number),
        fiber_g: obj.get("fiberContent").and_then(parse_nutrition_number),
        sugar_g: obj.get("sugarContent").and_then(parse_nutrition_number),
        sodium_mg: obj.get("sodiumContent").and_then(parse_nutrition_number),
        source: Some("imported".to_string()),
    };
    if info.is_empty() { None } else { Some(info) }
}

fn parse_paprika_nutrition(raw: &str) -> Option<crate::models::NutritionInfo> {
    let mut info = crate::models::NutritionInfo::default();
    let decoded = decode_html(raw);
    for line in decoded.split(['\n', ';', '|']) {
        let lower = line.trim().to_ascii_lowercase();
        if lower.is_empty() {
            continue;
        }
        let num = extract_first_number(&lower);
        if lower.contains("calor") || lower.contains("kcal") {
            if info.calories.is_none() {
                info.calories = num;
            }
        } else if lower.contains("protein") {
            if info.protein_g.is_none() {
                info.protein_g = num;
            }
        } else if lower.contains("carb") {
            if info.carbs_g.is_none() {
                info.carbs_g = num;
            }
        } else if lower.contains("saturated") || lower.contains("trans fat") {
            // Skip sub-fat rows so total fat is not overwritten
        } else if lower.contains("fat") {
            if info.fat_g.is_none() {
                info.fat_g = num;
            }
        } else if lower.contains("fiber") || lower.contains("fibre") {
            if info.fiber_g.is_none() {
                info.fiber_g = num;
            }
        } else if lower.contains("sugar") {
            if info.sugar_g.is_none() {
                info.sugar_g = num;
            }
        } else if lower.contains("sodium") && info.sodium_mg.is_none() {
            info.sodium_mg = num;
        }
    }
    if info.is_empty() {
        None
    } else {
        info.source = Some("imported".to_string());
        Some(info)
    }
}

fn convert_ld_to_recipe(ld: LdRecipe, url: &str) -> Recipe {
    let mut markdown = String::new();

    if let Some(desc) = &ld.description {
        markdown.push_str(&format!("{}\n\n", decode_html(desc)));
    }

    let ingredients: Vec<String> = ld
        .recipe_ingredient
        .iter()
        .map(|i| decode_html(i))
        .collect();

    markdown.push_str("## Instructions\n\n");
    if let Some(instructions) = ld.recipe_instructions {
        let mut step_counter = 1;
        process_instructions(&mut markdown, &instructions, &mut step_counter);
    }

    let mut image_url = None;
    if let Some(img) = ld.image {
        if let Value::String(s) = img {
            image_url = Some(decode_html(&s));
        } else if let Value::Array(arr) = img {
            if let Some(first) = arr.first() {
                if let Value::String(s) = first {
                    image_url = Some(decode_html(s));
                } else if let Some(url_val) = first.get("url").and_then(|v| v.as_str()) {
                    image_url = Some(decode_html(url_val));
                }
            }
        } else if let Value::Object(obj) = img
            && let Some(url_val) = obj.get("url").and_then(|v| v.as_str())
        {
            image_url = Some(decode_html(url_val));
        }
    }

    let title = decode_html(&ld.name);
    let mut id = slug::slugify(&title);
    if id.is_empty() {
        id = uuid::Uuid::new_v4().to_string();
    }

    let mut servings = None;
    if let Some(y) = ld.recipe_yield {
        if let Value::String(s) = y {
            // E.g., "4 servings" -> Extract "4"
            if let Some(num_str) = s.split_whitespace().next() {
                servings = num_str.parse::<u32>().ok();
            }
        } else if let Value::Number(n) = y {
            servings = n.as_u64().map(|v| v as u32);
        } else if let Value::Array(arr) = y
            && let Some(Value::String(s)) = arr.first()
            && let Some(num_str) = s.split_whitespace().next()
        {
            servings = num_str.parse::<u32>().ok();
        }
    }

    Recipe {
        id,
        title,
        description: ld.description.map(|d| decode_html(&d)),
        image: image_url,
        source_url: Some(url.to_string()),
        tags: vec![],
        servings,
        prep_time: ld.prep_time.and_then(|t| parse_iso8601_duration(&t)),
        cook_time: ld.cook_time.and_then(|t| parse_iso8601_duration(&t)),
        ingredients,
        markdown,
        html: None,
        combustion_csv: None,
        video_url: None,
        favorite: false,
        owner_id: "admin".to_string(),
        is_public: true,
        owner_email: None,
        nutrition: ld.nutrition.as_ref().and_then(parse_ld_nutrition),
        ..Default::default()
    }
}

fn decode_html(s: &str) -> String {
    html_escape::decode_html_entities(s).into_owned()
}

fn process_instructions(markdown: &mut String, value: &Value, step_counter: &mut usize) {
    match value {
        Value::Array(arr) => {
            for item in arr {
                process_instructions(markdown, item, step_counter);
            }
        }
        Value::Object(obj) => {
            let type_str = obj.get("@type").and_then(|v| v.as_str()).unwrap_or("");

            if type_str == "HowToSection" {
                if let Some(name) = obj.get("name").and_then(|v| v.as_str()) {
                    markdown.push_str(&format!("\n## {}\n\n", decode_html(name)));
                }
                *step_counter = 1;
                if let Some(items) = obj.get("itemListElement").and_then(|v| v.as_array()) {
                    for item in items {
                        process_instructions(markdown, item, step_counter);
                    }
                }
            } else {
                // Try to get text from 'text' or 'name' or just as string
                let text = obj
                    .get("text")
                    .and_then(|v| v.as_str())
                    .or_else(|| obj.get("name").and_then(|v| v.as_str()));

                if let Some(t) = text {
                    markdown.push_str(&format!("{}. {}\n", step_counter, decode_html(t)));
                    *step_counter += 1;
                }
            }
        }
        Value::String(s) => {
            markdown.push_str(&format!("{}. {}\n", step_counter, decode_html(s)));
            *step_counter += 1;
        }
        _ => {}
    }
}

fn parse_iso8601_duration(duration: &str) -> Option<String> {
    let mut result = String::new();
    let mut current_num = String::new();

    for c in duration.chars() {
        if c.is_ascii_digit() {
            current_num.push(c);
        } else {
            match c {
                'H' => {
                    if !current_num.is_empty() {
                        result.push_str(&format!("{}h ", current_num));
                        current_num.clear();
                    }
                }
                'M' => {
                    if !current_num.is_empty() {
                        result.push_str(&format!("{}m ", current_num));
                        current_num.clear();
                    }
                }
                'S' => {
                    if !current_num.is_empty() {
                        result.push_str(&format!("{}s ", current_num));
                        current_num.clear();
                    }
                }
                _ => {
                    current_num.clear();
                }
            }
        }
    }

    let trimmed = result.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub async fn import_paprika_archive(bytes: &[u8]) -> Vec<Recipe> {
    use crate::models::PaprikaRecipe;
    use flate2::read::GzDecoder;
    use std::io::Cursor;
    use std::io::Read;
    use zip::ZipArchive;

    let mut imported = Vec::new();

    const MAX_ZIP_ENTRIES: usize = 2_000;
    const MAX_ENTRY_BYTES: u64 = 10 * 1024 * 1024;
    const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
    let mut total_bytes: u64 = 0;

    let cursor = Cursor::new(bytes);
    if let Ok(mut archive) = ZipArchive::new(cursor) {
        let entry_count = archive.len().min(MAX_ZIP_ENTRIES);
        for i in 0..entry_count {
            if total_bytes >= MAX_TOTAL_BYTES {
                warn!("Paprika archive exceeded cumulative decompression limit");
                break;
            }
            if let Ok(file) = archive.by_index(i)
                && file
                    .name()
                    .map(|n| n.ends_with(".paprikarecipe"))
                    .unwrap_or(false)
            {
                let mut compressed_data = Vec::new();
                if file
                    .take(MAX_ENTRY_BYTES + 1)
                    .read_to_end(&mut compressed_data)
                    .is_ok()
                    && (compressed_data.len() as u64) <= MAX_ENTRY_BYTES
                {
                    let gz = GzDecoder::new(Cursor::new(compressed_data));
                    let mut json_bytes = Vec::new();
                    if gz
                        .take(MAX_ENTRY_BYTES + 1)
                        .read_to_end(&mut json_bytes)
                        .is_ok()
                        && (json_bytes.len() as u64) <= MAX_ENTRY_BYTES
                        && let Ok(json_str) = String::from_utf8(json_bytes)
                        && {
                            total_bytes = total_bytes.saturating_add(json_str.len() as u64);
                            total_bytes <= MAX_TOTAL_BYTES
                        }
                        && let Ok(paprika) = serde_json::from_str::<PaprikaRecipe>(&json_str)
                    {
                        let mut id = slug::slugify(&paprika.name);
                        if id.is_empty() {
                            id = uuid::Uuid::new_v4().to_string();
                        }

                        let servings = if let Some(s) = &paprika.servings {
                            s.split_whitespace()
                                .next()
                                .and_then(|num| num.parse::<u32>().ok())
                        } else {
                            None
                        };

                        let mut final_image = paprika.photo_url.clone();
                        let mut base64_strings = Vec::new();
                        if let Some(d) = paprika.photo_large {
                            base64_strings.push(d);
                        }
                        if let Some(d) = paprika.photo_data {
                            base64_strings.push(d);
                        }

                        for mut b64 in base64_strings {
                            if b64.starts_with("data:image")
                                && let Some(idx) = b64.find(',')
                            {
                                b64 = b64[idx + 1..].to_string();
                            }
                            b64 = b64.replace("\n", "").replace("\r", "").replace(" ", "");

                            use base64::Engine as _;
                            use base64::engine::general_purpose;
                            if let Ok(decoded_bytes) = general_purpose::STANDARD.decode(&b64) {
                                // Skip invalid images instead of saving raw bytes
                                let processed_data =
                                    match crate::storage::process_image(&decoded_bytes) {
                                        Ok(d) => d,
                                        Err(e) => {
                                            warn!("Skipping invalid Paprika image: {:?}", e);
                                            continue;
                                        }
                                    };

                                let new_filename = format!("{}.webp", uuid::Uuid::new_v4());
                                let filepath = format!("data/uploads/{}", new_filename);
                                if std::fs::write(&filepath, processed_data).is_ok() {
                                    final_image = Some(format!("uploads/{}", new_filename));
                                    break;
                                }
                            }
                        }

                        let recipe = Recipe {
                            id,
                            title: decode_html(&paprika.name),
                            description: paprika.description.map(|d| decode_html(&d)),
                            image: final_image,
                            source_url: paprika.source_url,
                            tags: paprika.categories,
                            servings,
                            prep_time: paprika.prep_time,
                            cook_time: paprika.cook_time,
                            ingredients: paprika
                                .ingredients
                                .unwrap_or_default()
                                .lines()
                                .map(|s| decode_html(s.trim()))
                                .filter(|s| !s.is_empty())
                                .collect(),
                            markdown: decode_html(&paprika.directions.unwrap_or_default()),
                            html: None,
                            combustion_csv: None,
                            video_url: None,
                            favorite: false,
                            owner_id: "admin".to_string(),
                            is_public: true,
                            owner_email: None,
                            nutrition: paprika
                                .nutritional_info
                                .as_deref()
                                .and_then(parse_paprika_nutrition),
                            ..Default::default()
                        };
                        imported.push(recipe);
                    }
                }
            }
        }
    }
    imported
}

#[derive(serde::Deserialize)]
struct GeminiRecipe {
    title: String,
    description: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_u32")]
    servings: Option<u32>,
    #[serde(default)]
    ingredients: Vec<String>,
    markdown: String,
    #[serde(default)]
    tags: Option<Vec<String>>,
    prep_time: Option<String>,
    cook_time: Option<String>,
    #[serde(default)]
    nutrition: Option<crate::models::NutritionInfo>,
}

fn deserialize_optional_u32<'de, D>(deserializer: D) -> Result<Option<u32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let v: Option<Value> = serde::Deserialize::deserialize(deserializer)?;
    match v {
        Some(Value::Number(n)) => Ok(n.as_u64().map(|v| v as u32)),
        Some(Value::String(s)) => Ok(s.parse::<u32>().ok()),
        _ => Ok(None),
    }
}

fn gemini_recipe_to_recipe(gemini: GeminiRecipe) -> Recipe {
    let title = decode_html(&gemini.title);
    let mut id = slug::slugify(&title);
    if id.is_empty() {
        id = uuid::Uuid::new_v4().to_string();
    }

    Recipe {
        id,
        title,
        description: gemini.description.map(|d| decode_html(&d)),
        image: None,
        source_url: None,
        tags: gemini.tags.unwrap_or_default(),
        servings: gemini.servings,
        prep_time: gemini.prep_time,
        cook_time: gemini.cook_time,
        ingredients: gemini.ingredients.iter().map(|i| decode_html(i)).collect(),
        markdown: decode_html(&gemini.markdown),
        html: None,
        combustion_csv: None,
        video_url: None,
        favorite: false,
        owner_id: "admin".to_string(),
        is_public: true,
        owner_email: None,
        nutrition: gemini.nutrition.filter(|n| !n.is_empty()),
        ..Default::default()
    }
}

async fn call_gemini_api(
    api_key: &str,
    parts: Vec<serde_json::Value>,
) -> Result<GeminiRecipe, ImportError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| ImportError::AiFailed(format!("Failed to build HTTP client: {e}")))?;
    let custom_model = crate::storage::get_setting("gemini_model")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("GEMINI_MODEL")
                .ok()
                .filter(|s| !s.trim().is_empty())
        });
    let mut candidate_models = Vec::new();
    if let Some(ref m) = custom_model {
        candidate_models.push(m.as_str());
    }
    // Current Gemini defaults with automatic fallback
    for m in &[
        "gemini-flash-latest",
        "gemini-3.6-flash",
        "gemini-3.8-flash",
        "gemini-helium",
        "gemini-flash-lite-latest",
    ] {
        if !candidate_models.contains(m) {
            candidate_models.push(m);
        }
    }

    let base_body = serde_json::json!({
        "contents": [{
            "parts": parts
        }],
        "generationConfig": {
            "responseMimeType": "application/json"
        }
    });

    let mut last_error_msg = String::new();

    for model in &candidate_models {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            model
        );
        let mut body = base_body.clone();
        let mut use_thinking_level = supports_thinking_level(model);
        if use_thinking_level {
            body["generationConfig"]["thinkingConfig"] =
                serde_json::json!({ "thinkingLevel": "LOW" });
        }

        for attempt in 0..2 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            }

            let res = match client
                .post(&url)
                .header("x-goog-api-key", api_key)
                .json(&body)
                .send()
                .await
            {
                Ok(r) => r,
                Err(e) => {
                    last_error_msg = if e.is_timeout() {
                        format!("Request timed out for '{model}'")
                    } else {
                        format!("Network request failed: {e}")
                    };
                    continue;
                }
            };

            let status = res.status();
            let res_json: serde_json::Value = match res.json().await {
                Ok(v) => v,
                Err(e) => {
                    last_error_msg = format!("Failed to parse response JSON: {e}");
                    continue;
                }
            };

            if !status.is_success() {
                let error_status = res_json["error"]["status"].as_str().unwrap_or("");
                let error_message = res_json["error"]["message"].as_str().unwrap_or("");
                if use_thinking_level
                    && status == reqwest::StatusCode::BAD_REQUEST
                    && error_message.to_ascii_lowercase().contains("thinking")
                {
                    body = base_body.clone();
                    use_thinking_level = false;
                    continue;
                }

                if error_status == "RESOURCE_EXHAUSTED" || status == StatusCode::TOO_MANY_REQUESTS {
                    last_error_msg = format!("Rate limit reached: {error_message}");
                    warn!("Gemini model {model} rate limited: {error_message}");
                    continue;
                }

                if status == StatusCode::SERVICE_UNAVAILABLE || status.as_u16() == 503 {
                    last_error_msg = format!("Model {model} high demand (503): {error_message}");
                    warn!("{}", last_error_msg);
                    continue;
                }

                if status == StatusCode::NOT_FOUND || status.as_u16() == 404 {
                    last_error_msg = format!("Model {model} unavailable (404): {error_message}");
                    warn!("{}", last_error_msg);
                    break;
                }

                last_error_msg = format!("API error ({status}): {error_message}");
                warn!("{}", last_error_msg);
                continue;
            }

            if let Some(text) = res_json["candidates"][0]["content"]["parts"][0]["text"].as_str() {
                let clean_text = text.trim();
                let clean_text = if clean_text.starts_with("```json") {
                    clean_text
                        .trim_start_matches("```json")
                        .trim_end_matches("```")
                        .trim()
                } else if clean_text.starts_with("```") {
                    clean_text
                        .trim_start_matches("```")
                        .trim_end_matches("```")
                        .trim()
                } else {
                    clean_text
                };

                match serde_json::from_str::<GeminiRecipe>(clean_text) {
                    Ok(gemini) => return Ok(gemini),
                    Err(e) => {
                        error!(
                            "Failed to deserialize Gemini response: {:?}. Raw: {}",
                            e, clean_text
                        );
                        return Err(ImportError::AiFailed(format!(
                            "Failed to parse recipe JSON from AI: {e}"
                        )));
                    }
                }
            } else {
                warn!(
                    "Gemini response did not contain expected text field: {:?}",
                    res_json
                );
                last_error_msg = "Gemini response did not contain text content".to_string();
            }
        }
    }

    if last_error_msg.contains("Rate limit") || last_error_msg.contains("RESOURCE_EXHAUSTED") {
        Err(ImportError::RateLimited)
    } else {
        Err(ImportError::AiFailed(if last_error_msg.is_empty() {
            "All Gemini AI models failed to respond".to_string()
        } else {
            last_error_msg
        }))
    }
}

pub async fn import_recipe_from_photo(
    mime_type: &str,
    image_data: &[u8],
) -> Result<Recipe, ImportError> {
    let api_key = match get_gemini_api_key() {
        Some(key) => key,
        None => {
            warn!("GEMINI_API_KEY not set in admin settings or env, cannot import from photo");
            return Err(ImportError::NoApiKey);
        }
    };

    use base64::{Engine as _, engine::general_purpose};
    let b64 = general_purpose::STANDARD.encode(image_data);

    let prompt = "You are a professional recipe extractor. Extract the recipe from this image. \
                  Format the response EXACTLY as a JSON object with no markdown formatting around it. \
                  The JSON should match this schema: \
                  { \"title\": \"string\", \"description\": \"string or null\", \"servings\": number or null, \
                  \"prep_time\": \"string or null\", \"cook_time\": \"string or null\", \
                  \"ingredients\": [\"string\"], \"markdown\": \"string (use markdown for instructions)\", \"tags\": [\"string\"], \
                  \"nutrition\": { \"calories\": number or null, \"protein_g\": number or null, \"carbs_g\": number or null, \"fat_g\": number or null, \"fiber_g\": number or null, \"sugar_g\": number or null, \"sodium_mg\": number or null } or null }";

    let parts = vec![
        serde_json::json!({ "text": prompt }),
        serde_json::json!({
            "inline_data": {
                "mime_type": mime_type,
                "data": b64
            }
        }),
    ];

    let gemini = call_gemini_api(&api_key, parts).await?;
    Ok(gemini_recipe_to_recipe(gemini))
}

fn extract_youtube_description(html: &str) -> Option<String> {
    let key = r#""shortDescription":""#;
    let idx = html.find(key)?;
    let after = &html[idx + key.len()..];
    let end_marker = r#"","isCrawlable""#;
    let end_idx = after.find(end_marker)?;
    let raw = &after[..end_idx];

    let unescaped = raw
        .replace(r#"\n"#, "\n")
        .replace(r#"\r"#, "")
        .replace(r#"\""#, "\"")
        .replace(r#"\\/"#, "/")
        .replace(r#"\\"#, "\\");

    if unescaped.trim().is_empty() {
        None
    } else {
        Some(unescaped)
    }
}

fn extract_recipe_url_from_description(desc: &str) -> Option<String> {
    let re =
        regex::Regex::new(r#"https?://[^\s\"<>]+(?:recipe|blog|food|cook|bake)[^\s\"<>]*"#).ok()?;
    re.find(desc).map(|m| {
        m.as_str()
            .trim_end_matches('.')
            .trim_end_matches('/')
            .to_string()
    })
}

async fn fetch_youtube_transcript_json3(video_id: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    let html = client
        .get(&watch_url)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        )
        .send()
        .await
        .map_err(|e| format!("Watch page fetch failed: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Watch page body read failed: {e}"))?;

    let marker = "\"captionTracks\":";
    let start = html
        .find(marker)
        .ok_or_else(|| "No captionTracks found on watch page".to_string())?
        + marker.len();
    let rest = &html[start..];
    // Find matching closing bracket for the JSON array
    let mut depth = 0usize;
    let mut in_str = false;
    let mut escape = false;
    let mut end_idx = None;
    for (idx, ch) in rest.char_indices() {
        if escape {
            escape = false;
            continue;
        }
        if in_str {
            match ch {
                '\\' => escape = true,
                '"' => in_str = false,
                _ => {}
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '[' => depth += 1,
            ']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    end_idx = Some(idx + 1);
                    break;
                }
            }
            _ => {}
        }
    }
    let array_slice =
        &rest[..end_idx.ok_or_else(|| "Malformed captionTracks array".to_string())?];
    let tracks: Vec<Value> = serde_json::from_str(array_slice)
        .map_err(|e| format!("Failed to parse captionTracks JSON: {e}"))?;
    if tracks.is_empty() {
        return Err("captionTracks is empty".to_string());
    }

    let chosen = tracks
        .iter()
        .find(|t| {
            t.get("languageCode")
                .and_then(Value::as_str)
                .map(|c| c == "en" || c.starts_with("en-"))
                .unwrap_or(false)
        })
        .unwrap_or(&tracks[0]);

    let mut base_url = chosen
        .get("baseUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "Caption track missing baseUrl".to_string())?
        .to_string();
    if !base_url.contains("fmt=") {
        if base_url.contains('?') {
            base_url.push_str("&fmt=json3");
        } else {
            base_url.push_str("?fmt=json3");
        }
    }

    let caption_json: Value = client
        .get(&base_url)
        .send()
        .await
        .map_err(|e| format!("Caption fetch failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Caption JSON parse failed: {e}"))?;

    let mut parts = Vec::new();
    if let Some(events) = caption_json.get("events").and_then(Value::as_array) {
        for ev in events {
            if let Some(segs) = ev.get("segs").and_then(Value::as_array) {
                for seg in segs {
                    if let Some(text) = seg.get("utf8").and_then(Value::as_str) {
                        let clean = text.replace('\n', " ");
                        let trimmed = clean.trim();
                        if !trimmed.is_empty() {
                            parts.push(trimmed.to_string());
                        }
                    }
                }
            }
        }
    }
    Ok(parts.join(" "))
}

pub async fn import_recipe_from_youtube(url: &str) -> Result<Recipe, ImportError> {
    let video_id = extract_youtube_id(url).ok_or(ImportError::ParseFailed)?;
    let canonical_url = format!("https://www.youtube.com/watch?v={video_id}");

    info!("Fetching transcript for YouTube video: {}", video_id);
    let transcript_text = match fetch_youtube_transcript_json3(&video_id).await {
        Ok(t) => t,
        Err(e) => {
            warn!(
                "Failed to fetch transcript: {}. Falling back to metadata only.",
                e
            );
            String::new()
        }
    };

    // Extract title, description, and possible linked recipe URL from canonical YouTube HTML
    let mut page_text = format!("YouTube Video ID: {}\n", video_id);
    let mut recipe_link: Option<String> = None;

    if let Ok((_, raw_bytes)) = ssrf_safe_get_bytes(
        &canonical_url,
        None,
        Some("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"),
        15,
        10 * 1024 * 1024,
        false,
    )
    .await
    {
        let body = String::from_utf8_lossy(&raw_bytes).into_owned();
        let document = Html::parse_document(&body);
        let title_selector = Selector::parse("title").unwrap();
        if let Some(title_el) = document.select(&title_selector).next() {
            let raw_title = title_el.inner_html();
            let clean_title = raw_title.trim_end_matches(" - YouTube").trim();
            page_text.push_str(&format!("Video Title: {}\n", clean_title));
        }

        let full_desc = extract_youtube_description(&body);
        let desc = full_desc.or_else(|| {
            let desc_selector = Selector::parse("meta[name=\"description\"]").unwrap();
            document
                .select(&desc_selector)
                .next()
                .and_then(|el| el.value().attr("content"))
                .map(|s| s.to_string())
        });

        if let Some(ref d) = desc {
            page_text.push_str(&format!("Video Description:\n{}\n", d));
            recipe_link = extract_recipe_url_from_description(d);
        }
    }

    // If description has a direct link to the recipe (common when captions are missing/disabled),
    // attempt to import directly from the creator's recipe page!
    if let Some(ref linked_url) = recipe_link
        && !linked_url.contains("youtube.com")
        && !linked_url.contains("youtu.be")
    {
        info!(
            "Found recipe link in video description: {}. Attempting direct import.",
            linked_url
        );
        match Box::pin(import_recipe_from_url(linked_url)).await {
            Ok(mut linked_recipe) => {
                linked_recipe.source_url = Some(url.to_string());
                linked_recipe.video_url = Some(url.to_string());
                if linked_recipe.image.is_none() {
                    linked_recipe.image = Some(format!(
                        "https://i.ytimg.com/vi/{}/maxresdefault.jpg",
                        video_id
                    ));
                }
                return Ok(linked_recipe);
            }
            Err(e) => {
                warn!(
                    "Failed to import from linked recipe URL {}: {:?}. Continuing with video metadata.",
                    linked_url, e
                );
            }
        }
    }

    if !transcript_text.is_empty() {
        page_text.push_str("\nTranscript:\n");
        page_text.push_str(&transcript_text);
    }

    if page_text.len() < 30 && transcript_text.is_empty() {
        warn!(
            "Could not extract enough information from YouTube video {}",
            video_id
        );
        return Err(ImportError::ParseFailed);
    }

    let mut recipe = import_recipe_from_text(&page_text).await?;

    recipe.source_url = Some(url.to_string());
    recipe.video_url = Some(url.to_string());
    recipe.image = Some(format!(
        "https://i.ytimg.com/vi/{}/maxresdefault.jpg",
        video_id
    ));

    Ok(recipe)
}

fn extract_youtube_id(url: &str) -> Option<String> {
    let re = regex::Regex::new(r"(?:v=|\/|embed\/|youtu\.be\/)([0-9A-Za-z_-]{11})").ok()?;
    re.captures(url)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_iso8601_duration() {
        assert_eq!(
            parse_iso8601_duration("PT1H30M"),
            Some("1h 30m".to_string())
        );
        assert_eq!(parse_iso8601_duration("PT45M"), Some("45m".to_string()));
        assert_eq!(parse_iso8601_duration("PT2H"), Some("2h".to_string()));
        assert_eq!(parse_iso8601_duration("PT10S"), Some("10s".to_string()));
        assert_eq!(parse_iso8601_duration("P1DT1H"), Some("1h".to_string()));
        assert_eq!(parse_iso8601_duration("P0D"), None);
    }

    #[test]
    fn test_extract_recipe_from_json() {
        let json = r#"{
            "@context": "https://schema.org",
            "@type": "Recipe",
            "name": "Test Recipe",
            "recipeIngredient": ["1 cup water"],
            "recipeInstructions": [{"@type": "HowToStep", "text": "Boil water"}]
        }"#;
        let extracted = extract_recipe_from_json(json);
        assert!(extracted.is_some());
        let ld = extracted.unwrap();
        assert_eq!(ld.name, "Test Recipe");
    }

    #[test]
    fn test_extract_youtube_description_and_recipe_link() {
        let fake_html = r#"<script>var ytInitialData = {"shortDescription":"Sticky toffee pudding recipe!\n\nRecipe: https://www.example.com/recipes/sticky-toffee\n\nEnjoy!","isCrawlable":true};</script>"#;
        let desc = extract_youtube_description(fake_html);
        assert!(desc.is_some());
        let desc_text = desc.unwrap();
        assert!(desc_text.contains("Sticky toffee pudding"));

        let link = extract_recipe_url_from_description(&desc_text);
        assert_eq!(
            link,
            Some("https://www.example.com/recipes/sticky-toffee".to_string())
        );
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_youtube_import() {
        let res = import_recipe_from_youtube("https://www.youtube.com/watch?v=Ngrx3pU_fqk").await;
        assert!(res.is_ok(), "Import failed: {:?}", res.err());
        let recipe = res.unwrap();
        assert!(!recipe.title.is_empty());
        assert!(!recipe.ingredients.is_empty());
    }

    #[test]
    fn test_is_safe_ip_blocks_private_and_loopback() {
        use std::net::IpAddr;
        assert!(!is_safe_ip("127.0.0.1".parse::<IpAddr>().unwrap()));
        assert!(!is_safe_ip("10.0.0.5".parse::<IpAddr>().unwrap()));
        assert!(!is_safe_ip("192.168.1.10".parse::<IpAddr>().unwrap()));
        assert!(!is_safe_ip("172.16.0.1".parse::<IpAddr>().unwrap()));
        assert!(!is_safe_ip("169.254.169.254".parse::<IpAddr>().unwrap()));
        assert!(!is_safe_ip("::1".parse::<IpAddr>().unwrap()));
        assert!(is_safe_ip("93.184.216.34".parse::<IpAddr>().unwrap()));
    }

    #[tokio::test]
    async fn test_validate_url_host_rejects_unsafe_urls() {
        assert!(
            validate_url_host("http://127.0.0.1:8080/secret")
                .await
                .is_err()
        );
        assert!(validate_url_host("http://localhost/admin").await.is_err());
        assert!(validate_url_host("http://192.168.1.1/").await.is_err());
        assert!(validate_url_host("file:///etc/passwd").await.is_err());
        assert!(validate_url_host("ftp://example.com/a").await.is_err());
    }

    #[test]
    fn test_decode_html_and_is_recipe() {
        assert_eq!(
            decode_html("Mac &amp; Cheese &quot;Deluxe&quot;"),
            "Mac & Cheese \"Deluxe\""
        );
        assert!(is_recipe(&serde_json::json!({ "@type": "Recipe" })));
        assert!(is_recipe(
            &serde_json::json!({ "@type": ["Thing", "Recipe"] })
        ));
        assert!(!is_recipe(&serde_json::json!({ "@type": "WebPage" })));
    }

    #[test]
    fn test_process_instructions_and_convert_ld_to_recipe() {
        let mut md = String::new();
        let mut step = 1;
        let val = serde_json::json!([
            "Preheat oven to 200C.",
            { "@type": "HowToStep", "text": "Mix dry ingredients." },
            {
                "@type": "HowToSection",
                "name": "Baking",
                "itemListElement": [
                    { "@type": "HowToStep", "text": "Bake for 25 minutes." }
                ]
            }
        ]);
        process_instructions(&mut md, &val, &mut step);
        assert!(md.contains("Preheat oven"));
        assert!(md.contains("Mix dry ingredients"));
        assert!(md.contains("Baking"));
        assert!(md.contains("Bake for 25 minutes"));

        let ld: LdRecipe = serde_json::from_value(serde_json::json!({
            "name": "Simple &amp; Fast Pancakes",
            "description": "Fluffy",
            "recipeIngredient": ["1 cup flour", "1 egg"],
            "recipeInstructions": val,
            "prepTime": "PT10M",
            "cookTime": "PT15M",
            "recipeYield": "4"
        }))
        .unwrap();
        let recipe = convert_ld_to_recipe(ld, "https://example.com/pancakes");
        assert_eq!(recipe.title, "Simple & Fast Pancakes");
        assert_eq!(recipe.ingredients.len(), 2);
        assert_eq!(recipe.prep_time.as_deref(), Some("10m"));
        assert_eq!(recipe.cook_time.as_deref(), Some("15m"));
    }

    #[test]
    fn test_extract_youtube_id_variants() {
        assert_eq!(
            extract_youtube_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            extract_youtube_id("https://youtu.be/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            extract_youtube_id("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(extract_youtube_id("https://example.com/not-yt"), None);
    }

    #[tokio::test]
    async fn test_import_paprika_archive_parses_gzip_recipe() {
        use flate2::{Compression, write::GzEncoder};
        use std::io::Write;

        let paprika_json = serde_json::json!({
            "name": "Paprika Test Soup",
            "ingredients": "2 carrots\n1 L stock",
            "directions": "Simmer for 20 minutes.",
            "description": "Warm soup",
            "prep_time": "10 min",
            "cook_time": "20 min",
            "servings": "4",
            "categories": ["Soup", "Dinner"]
        });

        let mut gz_buf = Vec::new();
        {
            let mut enc = GzEncoder::new(&mut gz_buf, Compression::default());
            enc.write_all(paprika_json.to_string().as_bytes()).unwrap();
            enc.finish().unwrap();
        }

        let mut zip_buf = Vec::new();
        {
            let mut zw = zip::ZipWriter::new(std::io::Cursor::new(&mut zip_buf));
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("soup.paprikarecipe", opts).unwrap();
            zw.write_all(&gz_buf).unwrap();
            zw.finish().unwrap();
        }

        let imported = import_paprika_archive(&zip_buf).await;
        assert_eq!(imported.len(), 1);
        assert_eq!(imported[0].title, "Paprika Test Soup");
        assert_eq!(imported[0].ingredients.len(), 2);
    }

    #[test]
    fn test_supports_thinking_level() {
        assert!(supports_thinking_level("gemini-4-helium"));
        assert!(supports_thinking_level("gemini-4-hydrogen"));
        assert!(supports_thinking_level("gemini-3.8-flash"));
        assert!(supports_thinking_level("gemini-helium"));
        assert!(!supports_thinking_level("gemini-2.5-flash"));
        assert!(!supports_thinking_level("gemini-flash-latest"));
    }

    #[test]
    fn test_parse_ld_and_paprika_nutrition() {
        let ld_val = serde_json::json!({
            "@type": "NutritionInformation",
            "calories": "364 kcal",
            "proteinContent": "12.5 g",
            "carbohydrateContent": "45g",
            "fatContent": 14,
            "fiberContent": "3 g",
            "sugarContent": "6 g",
            "sodiumContent": "1,200 mg"
        });
        let ld_nut = parse_ld_nutrition(&ld_val).expect("ld nutrition");
        assert_eq!(ld_nut.calories, Some(364.0));
        assert_eq!(ld_nut.protein_g, Some(12.5));
        assert_eq!(ld_nut.carbs_g, Some(45.0));
        assert_eq!(ld_nut.fat_g, Some(14.0));
        assert_eq!(ld_nut.fiber_g, Some(3.0));
        assert_eq!(ld_nut.sugar_g, Some(6.0));
        assert_eq!(ld_nut.sodium_mg, Some(1200.0));

        let paprika_text = "Calories: 410 kcal\nProtein: 18g\nCarbohydrates: 35g\nFat: 22g\nSaturated Fat: 7g\nFiber: 4g\nSugar: 5g\nSodium: 520 mg";
        let p_nut = parse_paprika_nutrition(paprika_text).expect("paprika nutrition");
        assert_eq!(p_nut.calories, Some(410.0));
        assert_eq!(p_nut.protein_g, Some(18.0));
        assert_eq!(p_nut.carbs_g, Some(35.0));
        assert_eq!(p_nut.fat_g, Some(22.0));
        assert_eq!(p_nut.fiber_g, Some(4.0));
        assert_eq!(p_nut.sugar_g, Some(5.0));
        assert_eq!(p_nut.sodium_mg, Some(520.0));
    }

    #[tokio::test]
    async fn test_batch_gemini_helpers_empty_and_canonical_aisles() {
        assert!(
            estimate_nutrition_batch_with_gemini(&[])
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            classify_tags_batch_with_gemini(&[])
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            classify_aisles_batch_with_gemini(&[])
                .await
                .unwrap()
                .is_empty()
        );
        assert!(CANONICAL_AISLES.contains(&"Produce"));
        assert!(CANONICAL_AISLES.contains(&"Pantry"));
        assert!(CANONICAL_AISLES.contains(&"Other"));
    }

    #[test]
    fn test_thinking_config_model_and_number_helpers() {
        let mut body = serde_json::json!({"contents": []});
        apply_minimal_thinking_config("gemini-3.8-flash", &mut body);
        assert!(body.get("generationConfig").is_some());

        let mut body_25 = serde_json::json!({"contents": []});
        apply_minimal_thinking_config("gemini-2.5-flash", &mut body_25);
        assert!(body_25.get("generationConfig").is_some());

        let model = get_nutrition_gemini_model();
        assert!(!model.is_empty());

        assert_eq!(parse_nutrition_number(&serde_json::json!(42.5)), Some(42.5));
        assert_eq!(
            parse_nutrition_number(&serde_json::json!("1,250 mg")),
            Some(1250.0)
        );
        assert_eq!(parse_nutrition_number(&serde_json::json!(null)), None);
        assert_eq!(extract_first_number("about 3.5g sugar"), Some(3.5));
        assert_eq!(extract_first_number("no numbers here"), None);
    }

    #[test]
    fn test_gemini_recipe_conversion_and_optional_u32() {
        let json = r#"{
            "title": "Test Soup",
            "description": "Warm soup",
            "servings": "4",
            "prep_time": "10 mins",
            "cook_time": "30 mins",
            "ingredients": ["1 onion", "2 cups broth"],
            "markdown": "1. Simmer.",
            "tags": ["soup", "dinner"],
            "nutrition": {"calories": 210.0, "protein_g": 8.0}
        }"#;
        let gr: GeminiRecipe = serde_json::from_str(json).expect("parse GeminiRecipe");
        assert_eq!(gr.servings, Some(4));
        let recipe = gemini_recipe_to_recipe(gr);
        assert_eq!(recipe.title, "Test Soup");
        assert_eq!(recipe.servings, Some(4));
        assert_eq!(recipe.tags, vec!["soup", "dinner"]);
        assert!(recipe.nutrition.is_some());

        let json_num = r#"{"title":"Pie","servings":6,"ingredients":[],"markdown":"","tags":[]}"#;
        let gr2: GeminiRecipe = serde_json::from_str(json_num).expect("parse numeric servings");
        assert_eq!(gr2.servings, Some(6));

        let json_null =
            r#"{"title":"Tea","servings":null,"ingredients":[],"markdown":"","tags":[]}"#;
        let gr3: GeminiRecipe = serde_json::from_str(json_null).expect("parse null servings");
        assert_eq!(gr3.servings, None);
    }

    #[test]
    fn test_convert_ld_variants_and_process_instructions() {
        let ld = LdRecipe {
            name: "Herb &amp; Lemon Chicken".to_string(),
            description: Some("Juicy&nbsp;roast".to_string()),
            image: Some(serde_json::json!([{"url": "https://example.com/chicken.jpg"}])),
            recipe_ingredient: vec!["1&nbsp;chicken".to_string(), "1 lemon".to_string()],
            recipe_instructions: Some(serde_json::json!([
                {
                    "@type": "HowToSection",
                    "name": "Prep",
                    "itemListElement": [
                        {"@type": "HowToStep", "text": "Season chicken."},
                        "Zest lemon."
                    ]
                },
                {"@type": "HowToStep", "text": "Roast at 200C."}
            ])),
            recipe_yield: Some(serde_json::json!(["4 servings"])),
            prep_time: Some("PT15M".to_string()),
            cook_time: Some("PT1H10M".to_string()),
            nutrition: Some(serde_json::json!({
                "calories": "480 kcal",
                "proteinContent": "42 g"
            })),
        };
        let recipe = convert_ld_to_recipe(ld, "https://example.com/chicken");
        assert_eq!(recipe.title, "Herb & Lemon Chicken");
        assert_eq!(recipe.description.as_deref(), Some("Juicy\u{a0}roast"));
        assert_eq!(
            recipe.image.as_deref(),
            Some("https://example.com/chicken.jpg")
        );
        assert_eq!(recipe.servings, Some(4));
        assert!(recipe.markdown.contains("Prep"));
        assert!(recipe.markdown.contains("Season chicken."));
        assert!(recipe.markdown.contains("Roast at 200C."));
        assert_eq!(recipe.nutrition.and_then(|n| n.calories), Some(480.0));
    }

    #[tokio::test]
    async fn test_importer_no_api_key_and_invalid_paprika() {
        crate::storage::db_init("", "admin@example.com").unwrap();
        let _ = crate::storage::delete_setting("gemini_api_key");
        if std::env::var("GEMINI_API_KEY").is_err() {
            assert!(!has_gemini_api_key());
            assert!(import_recipe_from_text("some recipe text").await.is_err());
            assert!(
                estimate_nutrition_with_gemini("Exotic", Some(1), &["100g yuzu kosho".into()])
                    .await
                    .is_err()
            );
            assert!(test_gemini_api_key(None).await.is_err());
            assert!(
                import_recipe_from_photo("image/png", b"not-an-image")
                    .await
                    .is_err()
            );
        }
        // Invalid zip bytes return empty Vec without panicking
        assert!(import_paprika_archive(b"not a zip").await.is_empty());
        // Invalid/unsafe URL returns error
        assert!(
            import_recipe_from_url("http://127.0.0.1/secret")
                .await
                .is_err()
        );
        assert!(
            cache_external_image("http://127.0.0.1/img.jpg")
                .await
                .is_none()
        );
    }

    #[test]
    fn test_is_safe_ip_hardening() {
        use std::net::IpAddr;
        for blocked in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.5",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "192.0.2.1",
            "198.51.100.1",
            "203.0.113.1",
            "240.0.0.1",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:10.0.0.1",
        ] {
            let ip: IpAddr = blocked.parse().unwrap();
            assert!(!is_safe_ip(ip), "Expected {blocked} to be blocked");
        }
        assert!(is_safe_ip("8.8.8.8".parse().unwrap()));
        assert!(is_safe_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn test_is_youtube_host_exact_match() {
        assert!(is_youtube_host(
            "https://www.youtube.com/watch?v=abc12345678"
        ));
        assert!(is_youtube_host("https://youtube.com/watch?v=abc12345678"));
        assert!(is_youtube_host("https://m.youtube.com/watch?v=abc12345678"));
        assert!(is_youtube_host("https://youtu.be/abc12345678"));
        assert!(!is_youtube_host("http://127.0.0.1:8080/youtube.com"));
        assert!(!is_youtube_host("https://evil.example/?x=youtube.com"));
        assert!(!is_youtube_host(
            "https://youtube.com.evil.example/watch?v=123"
        ));
    }
}
