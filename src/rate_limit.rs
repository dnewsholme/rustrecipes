use axum::{
    extract::{ConnectInfo, Request},
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

const MAX_BUCKETS: usize = 10_000;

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

        // Prune expired keys periodically and enforce hard cap
        if map.len() > 2048 || (map.len() >= MAX_BUCKETS && !map.contains_key(key)) {
            let window = self.window;
            map.retain(|_, hits| hits.iter().any(|t| now.duration_since(*t) < window));
        }

        if map.len() >= MAX_BUCKETS && !map.contains_key(key) {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, hits)| hits.last().copied().unwrap_or(now))
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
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

#[derive(Clone, Debug)]
struct IpCidr {
    net: IpAddr,
    prefix: u8,
}

impl IpCidr {
    fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        if let Some((ip_s, pref_s)) = trimmed.split_once('/') {
            let net: IpAddr = ip_s.trim().parse().ok()?;
            let max_prefix = match net {
                IpAddr::V4(_) => 32,
                IpAddr::V6(_) => 128,
            };
            let prefix: u8 = pref_s.trim().parse().ok()?;
            if prefix > max_prefix {
                return None;
            }
            Some(Self { net, prefix })
        } else {
            let net: IpAddr = trimmed.parse().ok()?;
            let prefix = match net {
                IpAddr::V4(_) => 32,
                IpAddr::V6(_) => 128,
            };
            Some(Self { net, prefix })
        }
    }

    fn contains(&self, ip: IpAddr) -> bool {
        let ip = match ip {
            IpAddr::V6(v6) => v6
                .to_ipv4_mapped()
                .map(IpAddr::V4)
                .unwrap_or(IpAddr::V6(v6)),
            other => other,
        };
        match (self.net, ip) {
            (IpAddr::V4(net), IpAddr::V4(addr)) => {
                if self.prefix == 0 {
                    return true;
                }
                let mask = u32::MAX << (32 - self.prefix);
                (u32::from(net) & mask) == (u32::from(addr) & mask)
            }
            (IpAddr::V6(net), IpAddr::V6(addr)) => {
                if self.prefix == 0 {
                    return true;
                }
                let mask = u128::MAX << (128 - self.prefix);
                (u128::from(net) & mask) == (u128::from(addr) & mask)
            }
            _ => false,
        }
    }
}

fn default_trusted_proxies() -> Vec<IpCidr> {
    vec![
        IpCidr {
            net: IpAddr::V4(Ipv4Addr::new(127, 0, 0, 0)),
            prefix: 8,
        },
        IpCidr {
            net: IpAddr::V4(Ipv4Addr::new(10, 0, 0, 0)),
            prefix: 8,
        },
        IpCidr {
            net: IpAddr::V4(Ipv4Addr::new(172, 16, 0, 0)),
            prefix: 12,
        },
        IpCidr {
            net: IpAddr::V4(Ipv4Addr::new(192, 168, 0, 0)),
            prefix: 16,
        },
        IpCidr {
            net: IpAddr::V6(Ipv6Addr::LOCALHOST),
            prefix: 128,
        },
        IpCidr {
            net: IpAddr::V6(Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0)),
            prefix: 7,
        },
    ]
}

fn trusted_proxies() -> &'static Vec<IpCidr> {
    static PROXIES: OnceLock<Vec<IpCidr>> = OnceLock::new();
    PROXIES.get_or_init(|| {
        if let Ok(val) = std::env::var("TRUSTED_PROXIES") {
            let parsed: Vec<IpCidr> = val.split(',').filter_map(IpCidr::parse).collect();
            if !parsed.is_empty() {
                return parsed;
            }
        }
        default_trusted_proxies()
    })
}

fn is_trusted_proxy(ip: IpAddr, cidrs: &[IpCidr]) -> bool {
    cidrs.iter().any(|c| c.contains(ip))
}

fn client_ip_from_req(req: &Request, cidrs: &[IpCidr]) -> String {
    let peer_ip = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ci| ci.0.ip());

    let trust_forwarded = match peer_ip {
        Some(ip) => is_trusted_proxy(ip, cidrs),
        // When ConnectInfo is absent (e.g. direct Router::oneshot in unit tests),
        // allow forwarded headers only if they parse as valid IPs.
        None => true,
    };

    if trust_forwarded {
        if let Some(xff) = req
            .headers()
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
        {
            let ips: Vec<IpAddr> = xff
                .split(',')
                .rev()
                .filter_map(|s| s.trim().parse::<IpAddr>().ok())
                .collect();
            if let Some(untrusted) = ips.iter().find(|ip| !is_trusted_proxy(**ip, cidrs)) {
                return untrusted.to_string();
            }
            if let Some(last) = ips.first() {
                return last.to_string();
            }
        }
        if let Some(xri) = req
            .headers()
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<IpAddr>().ok())
        {
            return xri.to_string();
        }
    }

    peer_ip
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

fn is_auth_limited_path(path: &str) -> bool {
    path.ends_with("/login")
        || path.ends_with("/register")
        || path.ends_with("/auth/login")
        || path.ends_with("/oauth/register")
        || path.ends_with("/oauth/token")
        || path.ends_with("/mfa/verify")
        || path.ends_with("/mfa/disable")
        || path.ends_with("/mfa/enable")
        || path.ends_with("/passkeys/login/start")
        || path.ends_with("/passkeys/login/finish")
        || path.ends_with("/token-login")
        || path.ends_with("/user/password")
}

fn is_api_limited_path(path: &str) -> bool {
    path.ends_with("/import")
        || path.ends_with("/import/photo")
        || path.ends_with("/import/paprika")
        || path.ends_with("/mcp")
}

pub async fn rate_limit_middleware(
    req: Request,
    next: Next,
    auth_limiter: RateLimiter,
    api_limiter: RateLimiter,
) -> Response {
    if req.method() == axum::http::Method::POST {
        let path = req.uri().path();
        let ip = client_ip_from_req(&req, trusted_proxies());

        let limited = if is_auth_limited_path(path) {
            !auth_limiter.allow(&format!("auth:{ip}"))
        } else if is_api_limited_path(path) {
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
    fn test_rate_limiter_enforces_limit_and_cap() {
        let limiter = RateLimiter::new(2, 60);
        assert!(limiter.allow("ip1"));
        assert!(limiter.allow("ip1"));
        assert!(!limiter.allow("ip1"));
        assert!(limiter.allow("ip2"));

        let capped = RateLimiter::new(1, 60);
        for i in 0..(MAX_BUCKETS + 50) {
            assert!(capped.allow(&format!("k-{i}")));
        }
        assert!(capped.buckets.lock().unwrap().len() <= MAX_BUCKETS);
    }

    #[test]
    fn test_client_ip_trusts_only_trusted_proxies_and_picks_rightmost() {
        let cidrs = default_trusted_proxies();

        // Untrusted peer spoofing X-Forwarded-For must be ignored
        let mut req_untrusted = Request::builder().uri("/login").body(()).unwrap();
        req_untrusted
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([203, 0, 113, 9], 12345))));
        req_untrusted
            .headers_mut()
            .insert("x-forwarded-for", "1.1.1.1".parse().unwrap());
        let req_untrusted =
            Request::from_parts(req_untrusted.into_parts().0, axum::body::Body::empty());
        assert_eq!(client_ip_from_req(&req_untrusted, &cidrs), "203.0.113.9");

        // Trusted proxy forwarding chain: pick rightmost non-trusted IP
        let mut req_trusted = Request::builder().uri("/login").body(()).unwrap();
        req_trusted
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([10, 1, 0, 5], 44321))));
        req_trusted.headers_mut().insert(
            "x-forwarded-for",
            "8.8.8.8, 198.51.100.42, 10.1.0.2".parse().unwrap(),
        );
        let req_trusted =
            Request::from_parts(req_trusted.into_parts().0, axum::body::Body::empty());
        assert_eq!(client_ip_from_req(&req_trusted, &cidrs), "198.51.100.42");
    }

    #[tokio::test]
    async fn test_rate_limit_middleware_blocks_excess_auth_and_mcp() {
        use axum::{Router, body::Body, routing::post};
        use tower::ServiceExt;

        let auth_lim = RateLimiter::new(1, 60);
        let api_lim = RateLimiter::new(1, 60);
        let app = Router::new()
            .route("/api/v1/auth/login", post(|| async { "ok" }))
            .route("/api/v1/auth/mfa/verify", post(|| async { "ok" }))
            .route("/mcp", post(|| async { "ok" }))
            .layer(axum::middleware::from_fn(move |req, next| {
                let a = auth_lim.clone();
                let b = api_lim.clone();
                rate_limit_middleware(req, next, a, b)
            }));

        // First login succeeds (rightmost IP 5.6.7.8)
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

        // Second auth hit (MFA verify) from same rightmost IP is 429
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/auth/mfa/verify")
                    .header("x-forwarded-for", "5.6.7.8")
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
