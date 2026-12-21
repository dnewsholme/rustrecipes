use lettre::message::{Mailbox, MultiPart, SinglePart, header::ContentType};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use tracing::{info, warn};

use crate::storage;

#[derive(Clone, Debug)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub from_email: String,
    pub from_name: String,
    pub tls: String,
}

/// Loads effective SMTP configuration from Admin Settings (SQLite), falling back to `SMTP_*` env vars.
/// Returns `None` when SMTP is disabled or missing required `host` / `from_email` fields.
pub fn load_smtp_config() -> Option<SmtpConfig> {
    let get_val = |key: &str, env_key: &str| -> String {
        storage::get_setting(key)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| std::env::var(env_key).ok())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_default()
    };

    let host = get_val("smtp_host", "SMTP_HOST");
    let db_enabled = storage::get_setting("smtp_enabled");
    let enabled = match db_enabled.as_deref() {
        Some("true") | Some("1") => true,
        Some("false") | Some("0") => false,
        _ => !host.is_empty(),
    };
    if !enabled || host.is_empty() {
        return None;
    }

    let from_email = get_val("smtp_from_email", "SMTP_FROM_EMAIL");
    if from_email.is_empty() {
        return None;
    }

    let port = get_val("smtp_port", "SMTP_PORT")
        .parse::<u16>()
        .unwrap_or(587);
    let user = get_val("smtp_user", "SMTP_USER");
    let password = get_val("smtp_password", "SMTP_PASSWORD");
    let from_name = {
        let n = get_val("smtp_from_name", "SMTP_FROM_NAME");
        if n.is_empty() {
            "RustRecipes".to_string()
        } else {
            n
        }
    };
    let tls = storage::get_setting("smtp_tls")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "starttls".to_string())
        .to_lowercase();

    Some(SmtpConfig {
        host,
        port,
        user,
        password,
        from_email,
        from_name,
        tls,
    })
}

fn build_mailer(cfg: &SmtpConfig) -> Result<AsyncSmtpTransport<Tokio1Executor>, String> {
    let mut builder = match cfg.tls.as_str() {
        "tls" | "ssl" => AsyncSmtpTransport::<Tokio1Executor>::relay(&cfg.host)
            .map_err(|e| format!("SMTP TLS setup failed: {e}"))?
            .port(cfg.port),
        "none" | "plain" => {
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&cfg.host).port(cfg.port)
        }
        _ => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&cfg.host)
            .map_err(|e| format!("SMTP STARTTLS setup failed: {e}"))?
            .port(cfg.port),
    };
    if !cfg.user.trim().is_empty() {
        builder = builder
            .credentials(Credentials::new(
                cfg.user.trim().to_string(),
                cfg.password.clone(),
            ))
            .authentication(vec![Mechanism::Plain, Mechanism::Login]);
    }
    Ok(builder.build())
}

fn format_smtp_error(err: lettre::transport::smtp::Error) -> String {
    let msg = err.to_string();
    if msg.contains("No compatible authentication mechanism") {
        format!(
            "SMTP send failed: {msg}. Check your Encryption/TLS mode (try STARTTLS on 587 or TLS on 465), or leave SMTP Username/Password blank if your relay doesn't require authentication."
        )
    } else {
        format!("SMTP send failed: {msg}")
    }
}

/// Sends a test email using the currently saved SMTP configuration.
pub async fn send_test_email(to_email: &str) -> Result<(), String> {
    let to = to_email.trim();
    if to.is_empty() || !to.contains('@') {
        return Err("A valid recipient email address is required".to_string());
    }
    let cfg = load_smtp_config()
        .ok_or_else(|| "SMTP is not enabled or is missing host / from_email".to_string())?;
    let from_addr = cfg
        .from_email
        .parse()
        .map_err(|e| format!("Invalid from_email '{}': {e}", cfg.from_email))?;
    let from = Mailbox::new(Some(cfg.from_name.clone()), from_addr);
    let to_addr = to
        .parse()
        .map_err(|e| format!("Invalid recipient '{to}': {e}"))?;
    let message = Message::builder()
        .from(from)
        .to(Mailbox::new(None, to_addr))
        .subject(format!("{} — SMTP Test Email", cfg.from_name))
        .singlepart(
            SinglePart::builder()
                .header(ContentType::TEXT_PLAIN)
                .body(format!(
                    "This is a test email from {}.\n\nSMTP host: {}:{}\nTLS mode: {}\n\nYour email settings are working correctly!",
                    cfg.from_name, cfg.host, cfg.port, cfg.tls
                )),
        )
        .map_err(|e| format!("Failed to build test email: {e}"))?;

    build_mailer(&cfg)?
        .send(message)
        .await
        .map_err(format_smtp_error)?;
    Ok(())
}

/// Sends a welcome email in the background if SMTP is configured and enabled.
/// Never blocks or fails the caller's registration request.
pub fn send_welcome_email_bg(to_email: &str, app_base: &str) {
    if storage::get_setting("welcome_email_enabled").as_deref() == Some("false") {
        return;
    }
    let to = to_email.trim().to_string();
    if to.is_empty() || !to.contains('@') {
        return;
    }
    let Some(cfg) = load_smtp_config() else {
        return;
    };
    let base = if app_base.trim().starts_with("http") {
        app_base.trim().to_string()
    } else if let Ok(origin) = std::env::var("WEBAUTHN_RP_ORIGIN") {
        let origin = origin.trim().trim_end_matches('/');
        if origin.starts_with("http") {
            let path = app_base.trim().trim_end_matches('/');
            format!("{origin}{path}")
        } else {
            app_base.trim().to_string()
        }
    } else {
        app_base.trim().to_string()
    };
    tokio::spawn(async move {
        if let Err(err) = send_welcome_email(&cfg, &to, &base).await {
            warn!("Failed to send welcome email to {}: {}", to, err);
        } else {
            info!("Sent welcome email to {}", to);
        }
    });
}

async fn send_welcome_email(
    cfg: &SmtpConfig,
    to_email: &str,
    app_base: &str,
) -> Result<(), String> {
    let from_addr = cfg
        .from_email
        .parse()
        .map_err(|e| format!("Invalid from_email '{}': {e}", cfg.from_email))?;
    let from = Mailbox::new(Some(cfg.from_name.clone()), from_addr);
    let to_addr = to_email
        .parse()
        .map_err(|e| format!("Invalid recipient '{}': {e}", to_email))?;
    let to = Mailbox::new(None, to_addr);

    let app_name = &cfg.from_name;
    let site_line = if app_base.starts_with("http") {
        app_base.to_string()
    } else if !app_base.is_empty() {
        format!("(path: {app_base})")
    } else {
        String::new()
    };

    let plain_body = if site_line.is_empty() {
        format!(
            "Welcome to {app_name}!\n\n\
             Your account ({to_email}) is now ready.\n\
             You can start saving recipes, planning meals, creating shared shopping lists, and tracking your cooks.\n\n\
             Happy cooking!"
        )
    } else {
        format!(
            "Welcome to {app_name}!\n\n\
             Your account ({to_email}) is now ready.\n\
             You can start saving recipes, planning meals, creating shared shopping lists, and tracking your cooks.\n\n\
             Open {app_name}: {site_line}\n\n\
             Happy cooking!"
        )
    };

    let html_app_name = html_escape::encode_text(app_name);
    let html_email = html_escape::encode_text(to_email);
    let html_link = if app_base.starts_with("http") {
        let escaped = html_escape::encode_double_quoted_attribute(app_base);
        format!(
            "<p><a href=\"{escaped}\" style=\"display:inline-block;padding:10px 18px;background:#f59e0b;color:#111827;text-decoration:none;border-radius:8px;font-weight:600;\">Open {html_app_name}</a></p>"
        )
    } else {
        String::new()
    };

    let html_body = format!(
        "<div style=\"font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1f2937;\">\
         <h2 style=\"margin-top:0;\">Welcome to {html_app_name}!</h2>\
         <p>Your account (<strong>{html_email}</strong>) is now ready.</p>\
         <p>You can start saving recipes, planning meals, creating shared shopping lists, and tracking your cooks.</p>\
         {html_link}\
         <p style=\"color:#6b7280;font-size:0.9rem;margin-top:24px;\">Happy cooking!</p>\
         </div>"
    );

    let message = Message::builder()
        .from(from)
        .to(to)
        .subject(format!("Welcome to {app_name}!"))
        .multipart(
            MultiPart::alternative()
                .singlepart(
                    SinglePart::builder()
                        .header(ContentType::TEXT_PLAIN)
                        .body(plain_body),
                )
                .singlepart(
                    SinglePart::builder()
                        .header(ContentType::TEXT_HTML)
                        .body(html_body),
                ),
        )
        .map_err(|e| format!("Failed to build email: {e}"))?;

    build_mailer(cfg)?
        .send(message)
        .await
        .map_err(format_smtp_error)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_load_smtp_config_disabled_and_enabled() {
        storage::db_init("", "admin@example.com").unwrap();
        let _ = storage::set_setting("smtp_enabled", "false");
        let _ = storage::set_setting("smtp_host", "smtp.example.com");
        let _ = storage::set_setting("smtp_from_email", "recipes@example.com");
        assert!(load_smtp_config().is_none());

        let _ = storage::set_setting("smtp_enabled", "true");
        let _ = storage::set_setting("smtp_port", "465");
        let _ = storage::set_setting("smtp_tls", "tls");
        let _ = storage::set_setting("smtp_from_name", "My Kitchen");
        let cfg = load_smtp_config().expect("SMTP config should load when enabled");
        assert_eq!(cfg.host, "smtp.example.com");
        assert_eq!(cfg.port, 465);
        assert_eq!(cfg.tls, "tls");
        assert_eq!(cfg.from_name, "My Kitchen");

        let _ = storage::delete_setting("smtp_enabled");
        let _ = storage::delete_setting("smtp_host");
        let _ = storage::delete_setting("smtp_from_email");
        let _ = storage::delete_setting("smtp_port");
        let _ = storage::delete_setting("smtp_tls");
        let _ = storage::delete_setting("smtp_from_name");
    }
}
