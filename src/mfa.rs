use sha2::{Digest, Sha256};
use totp_rs::{Algorithm, Secret, TOTP};

pub fn generate_secret_base32() -> String {
    Secret::generate_secret().to_encoded().to_string()
}

pub fn build_totp(secret_base32: &str, account_email: &str, issuer: &str) -> Result<TOTP, String> {
    let secret = Secret::Encoded(secret_base32.trim().to_string())
        .to_bytes()
        .map_err(|e| format!("Invalid TOTP secret: {e}"))?;
    TOTP::new(
        Algorithm::SHA1,
        6,
        1,
        30,
        secret,
        Some(issuer.to_string()),
        account_email.to_string(),
    )
    .map_err(|e| format!("Failed to construct TOTP: {e}"))
}

/// Verifies a 6-digit TOTP code and rejects replay of the same or earlier 30s time step.
/// Returns `Some(matched_step)` on success so callers can persist `last_totp_step`.
pub fn verify_totp_code_with_step(
    secret_base32: &str,
    account_email: &str,
    code: &str,
    last_step: Option<u64>,
) -> Option<u64> {
    let clean: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    if clean.len() != 6 {
        return None;
    }
    let totp = build_totp(secret_base32, account_email, "RustRecipes").ok()?;
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    let current_step = now_secs / totp.step;
    let skew = totp.skew as u64;
    for offset in 0..=(skew * 2) {
        let candidate_step = current_step.saturating_add(offset).saturating_sub(skew);
        if let Some(prev) = last_step
            && candidate_step <= prev
        {
            continue;
        }
        let generated = totp.generate(candidate_step * totp.step);
        if crate::storage::ct_eq(generated.as_bytes(), clean.as_bytes()) {
            return Some(candidate_step);
        }
    }
    None
}

#[allow(dead_code)]
pub fn verify_totp_code(secret_base32: &str, account_email: &str, code: &str) -> bool {
    verify_totp_code_with_step(secret_base32, account_email, code, None).is_some()
}

pub fn qr_data_url(totp: &TOTP) -> Result<String, String> {
    let b64 = totp
        .get_qr_base64()
        .map_err(|e| format!("Failed to generate QR code: {e}"))?;
    Ok(format!("data:image/png;base64,{b64}"))
}

fn normalize_recovery_code(code: &str) -> String {
    code.trim().to_uppercase().replace(['-', ' '], "")
}

pub fn hash_recovery_code(code: &str) -> String {
    let normalized = normalize_recovery_code(code);
    let digest = Sha256::digest(normalized.as_bytes());
    format!("{:x}", digest)
}

pub fn hash_recovery_code_bcrypt(code: &str) -> Result<String, String> {
    let normalized = normalize_recovery_code(code);
    let cost = if cfg!(test) { 4 } else { bcrypt::DEFAULT_COST };
    bcrypt::hash(normalized, cost).map_err(|e| format!("Failed to hash recovery code: {e}"))
}

/// Verifies a recovery code against either a bcrypt hash (current) or a legacy SHA-256 hex digest.
pub fn verify_recovery_code(stored_hash: &str, code: &str) -> bool {
    let normalized = normalize_recovery_code(code);
    if stored_hash.starts_with("$2") {
        bcrypt::verify(normalized, stored_hash).unwrap_or(false)
    } else {
        let digest = format!("{:x}", Sha256::digest(normalized.as_bytes()));
        crate::storage::ct_eq(digest.as_bytes(), stored_hash.as_bytes())
    }
}

/// Returns `(plaintext_codes_to_show_once, bcrypt_hashed_codes_for_storage)`.
/// Each code contains 16 uppercase hex characters (64+ bits entropy), formatted as `XXXX-XXXX-XXXX-XXXX`.
pub fn generate_recovery_codes() -> (Vec<String>, Vec<String>) {
    let mut plain = Vec::with_capacity(8);
    let mut hashed = Vec::with_capacity(8);
    for _ in 0..8 {
        let raw = uuid::Uuid::new_v4().simple().to_string().to_uppercase();
        let code = format!(
            "{}-{}-{}-{}",
            &raw[..4],
            &raw[4..8],
            &raw[8..12],
            &raw[12..16]
        );
        let h = hash_recovery_code_bcrypt(&code).unwrap_or_else(|_| hash_recovery_code(&code));
        hashed.push(h);
        plain.push(code);
    }
    (plain, hashed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_totp_generate_and_verify() {
        let secret = generate_secret_base32();
        let totp = build_totp(&secret, "alice@example.com", "RustRecipes").unwrap();
        let current = totp.generate_current().unwrap();
        let step = verify_totp_code_with_step(&secret, "alice@example.com", &current, None);
        assert!(step.is_some());
        // Replay within same or earlier step must be rejected
        assert!(verify_totp_code_with_step(&secret, "alice@example.com", &current, step).is_none());
        assert!(!verify_totp_code(&secret, "alice@example.com", "000000"));
        let qr = qr_data_url(&totp).unwrap();
        assert!(qr.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn test_recovery_codes_hash_and_match() {
        let (plain, hashed) = generate_recovery_codes();
        assert_eq!(plain.len(), 8);
        assert_eq!(hashed.len(), 8);
        // 16 hex chars + 3 dashes = 19 chars
        assert_eq!(plain[0].len(), 19);
        assert!(hashed[0].starts_with("$2"));
        assert!(verify_recovery_code(&hashed[0], &plain[0].to_lowercase()));
        assert!(verify_recovery_code(&hashed[0], &plain[0].replace('-', "")));
        assert!(!verify_recovery_code(&hashed[0], "0000-0000-0000-0000"));
        // Legacy SHA-256 fallback still works
        let legacy = hash_recovery_code(&plain[1]);
        assert!(verify_recovery_code(&legacy, &plain[1]));
    }
}
