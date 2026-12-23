use serde_json::Value;

/// Stub crypto module for Stage A.
/// Stage B worker `rust-db` replaces this module with scrypt + AES-256-GCM compatibility
/// matching `src/utils/connectionPackageCrypto.ts`.
pub fn encrypt_package(_pkg: Value, _passphrase: &str) -> Result<Value, String> {
    Err("crypto_encrypt_package is not implemented in Stage A stub".to_string())
}

pub fn decrypt_package(_raw: Value, _passphrase: &str) -> Result<Value, String> {
    Err("crypto_decrypt_package is not implemented in Stage A stub".to_string())
}
