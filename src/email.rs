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

/// Renders a responsive, table-based branded HTML email matching the Modern Slate Kitchen palette.
fn render_branded_email(
    brand_name: &str,
    heading: &str,
    body_html: &str,
    cta: Option<(&str, &str)>,
    footer_note: &str,
) -> String {
    let escaped_brand = html_escape::encode_text(brand_name);
    let escaped_heading = html_escape::encode_text(heading);
    let escaped_footer = html_escape::encode_text(footer_note);
    let cta_html = match cta {
        Some((label, url)) if url.starts_with("http://") || url.starts_with("https://") => {
            let escaped_label = html_escape::encode_text(label);
            let escaped_url = html_escape::encode_double_quoted_attribute(url);
            format!(
                r#"<tr><td style="padding:8px 0 20px;">
                    <a href="{escaped_url}" style="display:inline-block;padding:12px 24px;background-color:#f59e0b;color:#111827;text-decoration:none;border-radius:8px;font-weight:700;font-size:14px;">{escaped_label}</a>
                </td></tr>"#
            )
        }
        _ => String::new(),
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#0f1115;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0f1115;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background-color:#181b22;border:1px solid #272b36;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="background-color:#14171d;border-bottom:1px solid #272b36;padding:22px 28px;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="width:34px;height:34px;background-color:#f59e0b;border-radius:9px;text-align:center;vertical-align:middle;font-size:18px;font-weight:800;color:#111827;">R</td>
                  <td style="padding-left:12px;font-size:18px;font-weight:800;color:#f9fafb;letter-spacing:-0.02em;">{escaped_brand}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 18px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="font-size:21px;font-weight:700;color:#f3f4f6;padding-bottom:14px;letter-spacing:-0.01em;">{escaped_heading}</td>
                </tr>
                <tr>
                  <td style="font-size:14.5px;line-height:1.6;color:#d1d5db;padding-bottom:16px;">{body_html}</td>
                </tr>
                {cta_html}
              </table>
            </td>
          </tr>
          <tr>
            <td style="background-color:#14171d;border-top:1px solid #272b36;padding:16px 28px;font-size:12px;line-height:1.5;color:#9ca3af;">
              {escaped_footer}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"#
    )
}

fn brand_name(cfg: &SmtpConfig) -> String {
    storage::get_setting("site_title")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| cfg.from_name.clone())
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
    let brand = brand_name(&cfg);
    let plain_body = format!(
        "This is a test email from {brand}.\n\nSMTP host: {}:{}\nTLS mode: {}\n\nYour email settings are working correctly!",
        cfg.host, cfg.port, cfg.tls
    );
    let body_html = format!(
        r#"<p style="margin:0 0 14px;">Your outbound email settings are configured and working correctly.</p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0f1115;border:1px solid #272b36;border-radius:10px;">
          <tr><td style="padding:12px 16px;font-size:13px;color:#9ca3af;">SMTP Host</td><td style="padding:12px 16px;font-size:13px;color:#f3f4f6;text-align:right;font-family:monospace;">{}:{}</td></tr>
          <tr><td style="padding:12px 16px;border-top:1px solid #272b36;font-size:13px;color:#9ca3af;">TLS Mode</td><td style="padding:12px 16px;border-top:1px solid #272b36;font-size:13px;color:#f59e0b;text-align:right;font-weight:700;text-transform:uppercase;">{}</td></tr>
        </table>"#,
        html_escape::encode_text(&cfg.host),
        cfg.port,
        html_escape::encode_text(&cfg.tls),
    );
    let html_body = render_branded_email(
        &brand,
        "SMTP Test Successful",
        &body_html,
        None,
        &format!("Sent by {brand} Admin Settings to verify email delivery."),
    );
    let message = Message::builder()
        .from(from)
        .to(Mailbox::new(None, to_addr))
        .subject(format!("{brand} — SMTP Test Email"))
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

    let app_name = brand_name(cfg);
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

    let html_email = html_escape::encode_text(to_email);
    let body_html = format!(
        r#"<p style="margin:0 0 12px;">Your account (<strong style="color:#f9fafb;">{html_email}</strong>) is ready to go.</p>
        <p style="margin:0 0 14px;">Start saving recipes, planning your weekly meals, collaborating on shared shopping lists, and logging your best cooks.</p>"#
    );
    let cta_label = format!("Open {app_name}");
    let cta = if app_base.starts_with("http") {
        Some((cta_label.as_str(), app_base))
    } else {
        None
    };
    let html_body = render_branded_email(
        &app_name,
        &format!("Welcome to {app_name}!"),
        &body_html,
        cta,
        &format!(
            "You received this email because an account was created on {app_name}. Happy cooking!"
        ),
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

/// Sends a branded security alert email in the background when SMTP is configured.
/// Controlled by optional `security_email_enabled` setting (defaults to enabled).
/// Never blocks or fails the caller's request.
pub fn send_security_alert_email_bg(to_email: &str, event_title: &str, summary: &str) {
    if matches!(
        storage::get_setting("security_email_enabled").as_deref(),
        Some("false") | Some("0")
    ) {
        return;
    }
    let to = to_email.trim().to_string();
    if to.is_empty() || !to.contains('@') {
        return;
    }
    let Some(cfg) = load_smtp_config() else {
        return;
    };
    let title = event_title.trim().to_string();
    let detail = summary.trim().to_string();
    tokio::spawn(async move {
        if let Err(err) = send_security_alert_email(&cfg, &to, &title, &detail).await {
            warn!("Failed to send security alert email to {}: {}", to, err);
        } else {
            info!("Sent security alert email '{}' to {}", title, to);
        }
    });
}

/// Looks up the user's email address by ID and sends a security alert email in the background.
pub fn send_security_alert_to_user_bg(user_id: &str, event_title: &str, summary: &str) {
    if let Some(u) = storage::find_user_by_id(user_id) {
        send_security_alert_email_bg(&u.email, event_title, summary);
    }
}

async fn send_security_alert_email(
    cfg: &SmtpConfig,
    to_email: &str,
    event_title: &str,
    summary: &str,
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

    let app_name = brand_name(cfg);
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let timestamp = crate::logs::format_unix_secs_rfc3339(now_secs, 0);
    let plain_body = format!(
        "Security Alert — {app_name}\n\n\
         Event: {event_title}\n\
         Account: {to_email}\n\
         Time: {timestamp}\n\
         Details: {summary}\n\n\
         If you did not make this change, sign in immediately, change your password, and revoke active sessions."
    );

    let body_html = format!(
        r#"<p style="margin:0 0 14px;">A security change was just made to your account (<strong style="color:#f9fafb;">{}</strong>).</p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0f1115;border:1px solid #272b36;border-radius:10px;">
          <tr><td style="padding:11px 16px;font-size:13px;color:#9ca3af;">Event</td><td style="padding:11px 16px;font-size:13px;color:#f59e0b;text-align:right;font-weight:700;">{}</td></tr>
          <tr><td style="padding:11px 16px;border-top:1px solid #272b36;font-size:13px;color:#9ca3af;">Time</td><td style="padding:11px 16px;border-top:1px solid #272b36;font-size:13px;color:#f3f4f6;text-align:right;">{}</td></tr>
          <tr><td style="padding:11px 16px;border-top:1px solid #272b36;font-size:13px;color:#9ca3af;">Details</td><td style="padding:11px 16px;border-top:1px solid #272b36;font-size:13px;color:#f3f4f6;text-align:right;">{}</td></tr>
        </table>
        <p style="margin:14px 0 0;font-size:13px;color:#fca5a5;">If you did not make this change, sign in immediately, update your password, and revoke any active sessions or tokens.</p>"#,
        html_escape::encode_text(to_email),
        html_escape::encode_text(event_title),
        html_escape::encode_text(&timestamp),
        html_escape::encode_text(summary),
    );

    let html_body = render_branded_email(
        &app_name,
        event_title,
        &body_html,
        None,
        &format!("Automated security notification from {app_name}."),
    );

    let message = Message::builder()
        .from(from)
        .to(to)
        .subject(format!("[{app_name}] Security alert: {event_title}"))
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
        .map_err(|e| format!("Failed to build security alert email: {e}"))?;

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

    #[test]
    fn test_render_branded_email_and_brand_name() {
        storage::db_init("", "admin@example.com").unwrap();
        let _ = storage::delete_setting("site_title");

        let cfg = SmtpConfig {
            host: "127.0.0.1".into(),
            port: 2525,
            user: String::new(),
            password: String::new(),
            from_email: "kitchen@example.com".into(),
            from_name: "Fallback Brand".into(),
            tls: "none".into(),
        };
        assert_eq!(brand_name(&cfg), "Fallback Brand");

        let _ = storage::set_setting("site_title", "Daryl's <Kitchen>");
        assert_eq!(brand_name(&cfg), "Daryl's <Kitchen>");
        let _ = storage::delete_setting("site_title");

        let html = render_branded_email(
            "Brand <One>",
            "Hello & Welcome",
            "<p>Body content</p>",
            Some(("Open App", "https://example.com/app")),
            "Footer <note>",
        );
        assert!(html.contains("Brand &lt;One&gt;"));
        assert!(html.contains("Hello &amp; Welcome"));
        assert!(html.contains("https://example.com/app"));
        assert!(html.contains("Footer &lt;note&gt;"));

        let no_js = render_branded_email(
            "Brand",
            "Title",
            "<p>Body</p>",
            Some(("Bad CTA", "javascript:alert(1)")),
            "Footer",
        );
        assert!(!no_js.contains("javascript:"));
    }

    #[tokio::test]
    async fn test_build_mailer_and_validation_errors() {
        storage::db_init("", "admin@example.com").unwrap();

        for tls in ["tls", "none", "starttls"] {
            let cfg = SmtpConfig {
                host: "127.0.0.1".into(),
                port: 1,
                user: if tls == "tls" {
                    "user".into()
                } else {
                    String::new()
                },
                password: "secret".into(),
                from_email: "from@example.com".into(),
                from_name: "Test".into(),
                tls: tls.into(),
            };
            assert!(build_mailer(&cfg).is_ok());
        }

        // Validation errors on send_test_email
        assert!(send_test_email("").await.is_err());
        assert!(send_test_email("not-an-email").await.is_err());

        // Welcome email background early-return guards
        let _ = storage::set_setting("welcome_email_enabled", "false");
        send_welcome_email_bg("user@example.com", "https://example.com");
        let _ = storage::delete_setting("welcome_email_enabled");
        send_welcome_email_bg("invalid-email", "https://example.com");

        // Full MIME message build + error formatting against closed local port
        let bad_from = SmtpConfig {
            host: "127.0.0.1".into(),
            port: 1,
            user: String::new(),
            password: String::new(),
            from_email: "not-valid".into(),
            from_name: "Test".into(),
            tls: "none".into(),
        };
        assert!(
            send_welcome_email(&bad_from, "user@example.com", "https://example.com")
                .await
                .unwrap_err()
                .contains("Invalid from_email")
        );

        let closed_cfg = SmtpConfig {
            host: "127.0.0.1".into(),
            port: 1,
            user: String::new(),
            password: String::new(),
            from_email: "from@example.com".into(),
            from_name: "Test".into(),
            tls: "none".into(),
        };
        assert!(
            send_welcome_email(&closed_cfg, "bad-recipient", "https://example.com")
                .await
                .unwrap_err()
                .contains("Invalid recipient")
        );
        let send_err = send_welcome_email(&closed_cfg, "user@example.com", "/recipes")
            .await
            .unwrap_err();
        assert!(send_err.starts_with("SMTP send failed:"));

        let send_err_empty_base = send_welcome_email(&closed_cfg, "user@example.com", "")
            .await
            .unwrap_err();
        assert!(send_err_empty_base.starts_with("SMTP send failed:"));

        // Security alert email guards and MIME build + error formatting
        let _ = storage::set_setting("security_email_enabled", "false");
        send_security_alert_email_bg("user@example.com", "MFA enabled", "Enabled TOTP.");
        let _ = storage::delete_setting("security_email_enabled");
        send_security_alert_email_bg("not-an-email", "MFA enabled", "Enabled TOTP.");
        send_security_alert_to_user_bg("nonexistent-user-id", "Passkey added", "Added key.");

        let sec_err = send_security_alert_email(
            &closed_cfg,
            "user@example.com",
            "Password changed",
            "Your password was updated.",
        )
        .await
        .unwrap_err();
        assert!(sec_err.starts_with("SMTP send failed:"));
    }
}
