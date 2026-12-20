use std::env;

fn hash_password(password: &str) -> Result<String, bcrypt::BcryptError> {
    bcrypt::hash(password, bcrypt::DEFAULT_COST)
}

fn main() {
    let args: Vec<String> = env::args().collect();

    if args.len() < 2 {
        eprintln!("Usage: {} <password>", args[0]);
        std::process::exit(1);
    }

    let password = &args[1];

    match hash_password(password) {
        Ok(hashed) => {
            println!("Password Hash:\n{}", hashed);
            println!("\nSet this in your environment:");
            println!("export ADMIN_PASSWORD_HASH='{}'", hashed);
        }
        Err(e) => {
            eprintln!("Failed to hash password: {}", e);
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
}
