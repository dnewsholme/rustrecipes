use axum::{
    extract::Request,
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone)]
pub struct RateLimiter {
    max_requests: usize,
    window: Duration,
    buckets: Arc<Mutex<HashMap<String, Vec<Instant>>>>,
}

impl RateLimiter {
    pub fn new(max_requests: usize, window_secs: u64) -> Self {
        Self {
            max_requests,
            window: Duration::from_secs(window_secs),
            buckets: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn allow(&self, key: &str) -> bool {
        let now = Instant::now();
        let Ok(mut map) = self.buckets.lock() else {
            return true;
        };

        // Periodically prune expired keys when map grows
        if map.len() > 2048 {
            let window = self.window;
            map.retain(|_, hits| hits.iter().any(|t| now.duration_since(*t) < window));
        }

        let hits = map.entry(key.to_string()).or_default();
        hits.retain(|t| now.duration_since(*t) < self.window);
        if hits.len() >= self.max_requests {
            return false;
        }
        hits.push(now);
        true
    }
}

fn client_ip(req: &Request) -> String {
    if let Some(xff) = req
        .headers()
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
    {
        if let Some(first) = xff.split(',').next().map(str::trim)
            && !first.is_empty()
        {
            return first.to_string();
        }
    }
    if let Some(xri) = req
        .headers()
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return xri.to_string();
    }
    "unknown".to_string()
}

pub async fn rate_limit_middleware(
    req: Request,
    next: Next,
    auth_limiter: RateLimiter,
    api_limiter: RateLimiter,
) -> Response {
    if req.method() == axum::http::Method::POST {
        let path = req.uri().path();
        let ip = client_ip(&req);

        let limited = if path.ends_with("/login")
            || path.ends_with("/register")
            || path.ends_with("/auth/login")
            || path.ends_with("/oauth/register")
            || path.ends_with("/oauth/token")
        {
            !auth_limiter.allow(&format!("auth:{ip}"))
        } else if path.ends_with("/import")
            || path.ends_with("/import/photo")
            || path.ends_with("/import/paprika")
            || path.ends_with("/mcp")
        {
            !api_limiter.allow(&format!("api:{ip}:{path}"))
        } else {
            false
        };

        if limited {
            tracing::warn!(
                ip = %ip,
                path = %path,
                "Rate limit exceeded (429 Too Many Requests)"
            );
            return (
                StatusCode::TOO_MANY_REQUESTS,
                [(header::RETRY_AFTER, "60")],
                "Too many requests. Please slow down and try again shortly.",
            )
                .into_response();
        }
    }

    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rate_limiter_enforces_limit() {
        let limiter = RateLimiter::new(2, 60);
        assert!(limiter.allow("ip1"));
        assert!(limiter.allow("ip1"));
        assert!(!limiter.allow("ip1"));
        assert!(limiter.allow("ip2"));
    }

    #[tokio::test]
    async fn test_rate_limit_middleware_blocks_excess_auth_and_mcp() {
        use axum::{Router, body::Body, routing::post};
        use tower::ServiceExt;

        let auth_lim = RateLimiter::new(1, 60);
        let api_lim = RateLimiter::new(1, 60);
        let app = Router::new()
            .route("/api/v1/auth/login", post(|| async { "ok" }))
            .route("/mcp", post(|| async { "ok" }))
            .layer(axum::middleware::from_fn(move |req, next| {
                let a = auth_lim.clone();
                let b = api_lim.clone();
                rate_limit_middleware(req, next, a, b)
            }));

        // First login succeeds
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/login")
                    .header("x-forwarded-for", "1.2.3.4, 5.6.7.8")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);

        // Second login from same IP is 429
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/login")
                    .header("x-forwarded-for", "1.2.3.4")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(r2.headers().get(header::RETRY_AFTER).unwrap(), "60");

        // MCP uses separate limiter and supports x-real-ip
        let m1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header("x-real-ip", "9.9.9.9")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(m1.status(), StatusCode::OK);

        let m2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header("x-real-ip", "9.9.9.9")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(m2.status(), StatusCode::TOO_MANY_REQUESTS);
    }
}
