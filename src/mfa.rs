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

pub fn verify_totp_code(secret_base32: &str, account_email: &str, code: &str) -> bool {
    let clean: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    if clean.len() != 6 {
        return false;
    }
    let Ok(totp) = build_totp(secret_base32, account_email, "RustRecipes") else {
        return false;
    };
    totp.check_current(&clean).unwrap_or(false)
}

pub fn qr_data_url(totp: &TOTP) -> Result<String, String> {
    let b64 = totp
        .get_qr_base64()
        .map_err(|e| format!("Failed to generate QR code: {e}"))?;
    Ok(format!("data:image/png;base64,{b64}"))
}

pub fn hash_recovery_code(code: &str) -> String {
    let normalized = code.trim().to_uppercase().replace(['-', ' '], "");
    let digest = Sha256::digest(normalized.as_bytes());
    format!("{:x}", digest)
}

/// Returns `(plaintext_codes_to_show_once, sha256_hashed_codes_for_storage)`.
pub fn generate_recovery_codes() -> (Vec<String>, Vec<String>) {
    let mut plain = Vec::with_capacity(8);
    let mut hashed = Vec::with_capacity(8);
    for _ in 0..8 {
        let raw = uuid::Uuid::new_v4().simple().to_string().to_uppercase();
        let code = format!("{}-{}", &raw[..4], &raw[4..8]);
        hashed.push(hash_recovery_code(&code));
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
        assert!(verify_totp_code(&secret, "alice@example.com", &current));
        assert!(!verify_totp_code(&secret, "alice@example.com", "000000"));
        let qr = qr_data_url(&totp).unwrap();
        assert!(qr.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn test_recovery_codes_hash_and_match() {
        let (plain, hashed) = generate_recovery_codes();
        assert_eq!(plain.len(), 8);
        assert_eq!(hashed.len(), 8);
        assert_eq!(hash_recovery_code(&plain[0].to_lowercase()), hashed[0]);
        assert_eq!(hash_recovery_code(&plain[0].replace('-', "")), hashed[0]);
    }
}
