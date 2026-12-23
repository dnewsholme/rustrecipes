use std::env;

fn hash_password(password: &str) -> Result<String, bcrypt::BcryptError> {
    bcrypt::hash(password, bcrypt::DEFAULT_COST)
}

fn run_cli(args: &[String]) -> Result<String, String> {
    if args.len() < 2 {
        return Err(format!("Usage: {} <password>", args[0]));
    }
    let password = &args[1];
    match hash_password(password) {
        Ok(hashed) => Ok(format!(
            "Password Hash:\n{hashed}\n\nSet this in your environment:\nexport ADMIN_PASSWORD_HASH='{hashed}'"
        )),
        Err(e) => Err(format!("Failed to hash password: {e}")),
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    match run_cli(&args) {
        Ok(output) => println!("{output}"),
        Err(msg) => {
            eprintln!("{msg}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hash_password_produces_verifiable_bcrypt_hash() {
        let hashed = hash_password("test-password-123").expect("hash should succeed");
        assert!(hashed.starts_with("$2"));
        assert!(bcrypt::verify("test-password-123", &hashed).unwrap());
        assert!(!bcrypt::verify("wrong-password", &hashed).unwrap());
    }

    #[test]
    fn test_hash_password_cli_usage_and_output() {
        let err = run_cli(&["hash_password".to_string()]).unwrap_err();
        assert!(err.contains("Usage: hash_password <password>"));

        let out = run_cli(&["hash_password".to_string(), "cli-secret-pw".to_string()])
            .expect("valid CLI args should succeed");
        assert!(out.contains("Password Hash:"));
        assert!(out.contains("ADMIN_PASSWORD_HASH="));
    }
}
