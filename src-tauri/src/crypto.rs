use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::RngCore;
use ring::pbkdf2;
use serde_json::{json, Map, Value};
use std::num::NonZeroU32;

pub const CONNECTION_PACKAGE_FORMAT: &str = "mqttx-connection-package";
pub const CONNECTION_PACKAGE_VERSION: u64 = 1;

pub const DEFAULT_SCRYPT_N: usize = 16384;
pub const DEFAULT_SCRYPT_R: usize = 8;
pub const DEFAULT_SCRYPT_P: usize = 1;
pub const DEFAULT_SCRYPT_KEY_LENGTH: usize = 32;

const SALT_BYTES: usize = 16;
const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
const MAX_SCRYPT_MEM_BYTES: usize = 256 * 1024 * 1024; // 256 MiB safety cap

#[inline]
fn quarter_round(x: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    x[b] ^= x[a].wrapping_add(x[d]).rotate_left(7);
    x[c] ^= x[b].wrapping_add(x[a]).rotate_left(9);
    x[d] ^= x[c].wrapping_add(x[b]).rotate_left(13);
    x[a] ^= x[d].wrapping_add(x[c]).rotate_left(18);
}

#[inline]
fn salsa20_8(block: &mut [u32; 16]) {
    let mut x = *block;
    for _ in 0..4 {
        quarter_round(&mut x, 0, 4, 8, 12);
        quarter_round(&mut x, 5, 9, 13, 1);
        quarter_round(&mut x, 10, 14, 2, 6);
        quarter_round(&mut x, 15, 3, 7, 11);

        quarter_round(&mut x, 0, 1, 2, 3);
        quarter_round(&mut x, 5, 6, 7, 4);
        quarter_round(&mut x, 10, 11, 8, 9);
        quarter_round(&mut x, 15, 12, 13, 14);
    }
    for i in 0..16 {
        block[i] = block[i].wrapping_add(x[i]);
    }
}

fn block_mix(input: &[u32], output: &mut [u32], r: usize) {
    let mut x = [0u32; 16];
    let last_offset = (2 * r - 1) * 16;
    x.copy_from_slice(&input[last_offset..last_offset + 16]);
    for i in 0..(2 * r) {
        let src_offset = i * 16;
        for j in 0..16 {
            x[j] ^= input[src_offset + j];
        }
        salsa20_8(&mut x);
        let dst_idx = if i % 2 == 0 { i / 2 } else { r + i / 2 };
        let dst_offset = dst_idx * 16;
        output[dst_offset..dst_offset + 16].copy_from_slice(&x);
    }
}

fn ro_mix(block: &mut [u32], n: usize, r: usize, v: &mut [u32], tmp: &mut [u32]) {
    let block_words = 32 * r;
    for i in 0..n {
        let v_offset = i * block_words;
        v[v_offset..v_offset + block_words].copy_from_slice(block);
        block_mix(block, tmp, r);
        block.copy_from_slice(tmp);
    }
    let mask = n - 1;
    let integerify_idx = (2 * r - 1) * 16;
    for _ in 0..n {
        let j = (block[integerify_idx] as usize) & mask;
        let v_offset = j * block_words;
        for k in 0..block_words {
            block[k] ^= v[v_offset + k];
        }
        block_mix(block, tmp, r);
        block.copy_from_slice(tmp);
    }
}

/// Pure-Rust RFC 7914 scrypt KDF compatible with Node's `crypto.scryptSync`.
pub fn scrypt(
    password: &[u8],
    salt: &[u8],
    n: usize,
    r: usize,
    p: usize,
    dk_len: usize,
) -> Result<Vec<u8>, String> {
    if n < 2 || !n.is_power_of_two() || r == 0 || p == 0 {
        return Err("Invalid scrypt parameters".to_string());
    }
    let block_bytes = 128usize
        .checked_mul(r)
        .ok_or_else(|| "Invalid scrypt parameters: block size overflow".to_string())?;
    let v_bytes = block_bytes
        .checked_mul(n)
        .ok_or_else(|| "Invalid scrypt parameters: memory overflow".to_string())?;
    if v_bytes > MAX_SCRYPT_MEM_BYTES {
        return Err("Invalid or unsupported scrypt parameters: memory limit exceeded".to_string());
    }
    let b_bytes_len = block_bytes
        .checked_mul(p)
        .ok_or_else(|| "Invalid scrypt parameters: buffer overflow".to_string())?;

    let one = NonZeroU32::new(1).unwrap();
    let mut b_bytes = vec![0u8; b_bytes_len];
    pbkdf2::derive(pbkdf2::PBKDF2_HMAC_SHA256, one, salt, password, &mut b_bytes);

    let block_words = 32 * r;
    let mut v = vec![0u32; n * block_words];
    let mut tmp = vec![0u32; block_words];
    let mut block = vec![0u32; block_words];

    for i in 0..p {
        let byte_start = i * block_bytes;
        for w in 0..block_words {
            let o = byte_start + w * 4;
            block[w] = u32::from_le_bytes([
                b_bytes[o],
                b_bytes[o + 1],
                b_bytes[o + 2],
                b_bytes[o + 3],
            ]);
        }
        ro_mix(&mut block, n, r, &mut v, &mut tmp);
        for w in 0..block_words {
            let o = byte_start + w * 4;
            b_bytes[o..o + 4].copy_from_slice(&block[w].to_le_bytes());
        }
    }

    let mut dk = vec![0u8; dk_len];
    pbkdf2::derive(pbkdf2::PBKDF2_HMAC_SHA256, one, &b_bytes, password, &mut dk);
    Ok(dk)
}

/// Strict base64 check matching `isStrictBase64` in `src/utils/connectionPackage.ts`.
pub fn is_strict_base64(value: &str) -> bool {
    if value.is_empty() {
        return true;
    }
    if value.len() % 4 != 0 {
        return false;
    }
    if !value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    {
        return false;
    }
    match BASE64.decode(value.as_bytes()) {
        Ok(decoded) => BASE64.encode(decoded) == value,
        Err(_) => false,
    }
}

fn validate_kdf_params(kdf_params: &Map<String, Value>) -> Result<(usize, usize, usize, usize), String> {
    let parse_int = |key: &str| -> Result<usize, String> {
        kdf_params
            .get(key)
            .and_then(Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
            .ok_or_else(|| "Invalid or unsupported scrypt parameters".to_string())
    };
    let n = parse_int("N")?;
    let r = parse_int("r")?;
    let p = parse_int("p")?;
    let key_length = parse_int("keyLength")?;

    if !n.is_power_of_two()
        || !(1024..=1_048_576).contains(&n)
        || !(1..=32).contains(&r)
        || !(1..=16).contains(&p)
        || key_length != DEFAULT_SCRYPT_KEY_LENGTH
    {
        return Err("Invalid or unsupported scrypt parameters".to_string());
    }
    Ok((n, r, p, key_length))
}

fn validate_b64_bytes(obj: &Map<String, Value>, field: &str, expected_len: usize) -> Result<Vec<u8>, String> {
    let raw = obj
        .get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Invalid encryption.{}", field))?;
    if raw.is_empty() || !is_strict_base64(raw) {
        return Err(format!("Invalid encryption.{}", field));
    }
    let decoded = BASE64
        .decode(raw.as_bytes())
        .map_err(|_| format!("Invalid encryption.{}", field))?;
    if decoded.len() != expected_len {
        return Err(format!("Invalid {} length", field));
    }
    Ok(decoded)
}

fn validate_plaintext_package_shape(pkg: &Value) -> Result<&Map<String, Value>, String> {
    let obj = pkg
        .as_object()
        .ok_or_else(|| "Connection package must be an object".to_string())?;
    if obj.get("format").and_then(Value::as_str) != Some(CONNECTION_PACKAGE_FORMAT) {
        return Err("Unrecognized package format".to_string());
    }
    if obj.get("formatVersion").and_then(Value::as_u64) != Some(CONNECTION_PACKAGE_VERSION) {
        return Err(format!(
            "Unsupported connection package version: {}. Please upgrade MQTTX.",
            obj.get("formatVersion").unwrap_or(&Value::Null)
        ));
    }
    let options = obj
        .get("options")
        .and_then(Value::as_object)
        .ok_or_else(|| "Invalid package envelope options".to_string())?;
    for key in ["includesSecrets", "includesCertificates", "includesDrafts", "encrypted"] {
        if !options.get(key).map(Value::is_boolean).unwrap_or(false) {
            return Err(format!("Invalid package envelope option: options.{}", key));
        }
    }
    if options.get("encrypted").and_then(Value::as_bool) == Some(true) {
        return Err("Package is already encrypted".to_string());
    }
    if !obj.get("appVersion").map(Value::is_string).unwrap_or(false)
        || !obj.get("exportedAt").map(Value::is_string).unwrap_or(false)
    {
        return Err("Invalid package envelope metadata".to_string());
    }
    if !obj.get("counts").map(Value::is_object).unwrap_or(false) {
        return Err("Invalid package envelope counts".to_string());
    }
    if !obj.get("collections").map(Value::is_array).unwrap_or(false)
        || !obj.get("connections").map(Value::is_array).unwrap_or(false)
    {
        return Err("Invalid package envelope collections or connections".to_string());
    }
    Ok(obj)
}

/// Encrypts a ConnectionPackage payload (`collections` + `connections`) with a passphrase
/// using RFC 7914 scrypt + AES-256-GCM matching `src/utils/connectionPackageCrypto.ts`.
pub fn encrypt_package(pkg: Value, passphrase: &str) -> Result<Value, String> {
    if passphrase.is_empty() {
        return Err("Passphrase is required".to_string());
    }
    if passphrase.chars().any(char::is_whitespace) {
        return Err("Passphrase cannot contain whitespace".to_string());
    }
    let obj = validate_plaintext_package_shape(&pkg)?;

    let mut salt = [0u8; SALT_BYTES];
    let mut iv = [0u8; IV_BYTES];
    let mut rng = rand::thread_rng();
    rng.fill_bytes(&mut salt);
    rng.fill_bytes(&mut iv);

    let key = scrypt(
        passphrase.as_bytes(),
        &salt,
        DEFAULT_SCRYPT_N,
        DEFAULT_SCRYPT_R,
        DEFAULT_SCRYPT_P,
        DEFAULT_SCRYPT_KEY_LENGTH,
    )?;

    let plaintext_obj = json!({
        "collections": obj.get("collections").cloned().unwrap_or_else(|| json!([])),
        "connections": obj.get("connections").cloned().unwrap_or_else(|| json!([])),
    });
    let plaintext = serde_json::to_vec(&plaintext_obj)
        .map_err(|err| format!("Failed to serialize package payload: {}", err))?;

    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|_| "Failed to initialize AES-256-GCM cipher".to_string())?;
    let nonce = Nonce::from_slice(&iv);
    let mut ciphertext_with_tag = cipher
        .encrypt(nonce, plaintext.as_ref())
        .map_err(|_| "Failed to encrypt package payload".to_string())?;

    if ciphertext_with_tag.len() < TAG_BYTES {
        return Err("Invalid encryption output".to_string());
    }
    let tag = ciphertext_with_tag.split_off(ciphertext_with_tag.len() - TAG_BYTES);

    let mut options = obj
        .get("options")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    options.insert("encrypted".to_string(), Value::Bool(true));

    Ok(json!({
        "format": CONNECTION_PACKAGE_FORMAT,
        "formatVersion": CONNECTION_PACKAGE_VERSION,
        "appVersion": obj.get("appVersion").cloned().unwrap_or_else(|| json!("")),
        "exportedAt": obj.get("exportedAt").cloned().unwrap_or_else(|| json!("")),
        "counts": obj.get("counts").cloned().unwrap_or_else(|| json!({})),
        "options": Value::Object(options),
        "encryption": {
            "scheme": "aes-256-gcm",
            "kdf": "scrypt",
            "kdfParams": {
                "N": DEFAULT_SCRYPT_N,
                "r": DEFAULT_SCRYPT_R,
                "p": DEFAULT_SCRYPT_P,
                "keyLength": DEFAULT_SCRYPT_KEY_LENGTH,
            },
            "salt": BASE64.encode(salt),
            "iv": BASE64.encode(iv),
            "tag": BASE64.encode(tag),
        },
        "payload": BASE64.encode(ciphertext_with_tag),
    }))
}

/// Decrypts an encrypted ConnectionPackage envelope using scrypt + AES-256-GCM.
pub fn decrypt_package(raw: Value, passphrase: &str) -> Result<Value, String> {
    if passphrase.is_empty() {
        return Err("Passphrase is required".to_string());
    }
    let obj = raw
        .as_object()
        .ok_or_else(|| "Encrypted package envelope must be an object".to_string())?;
    if obj.get("format").and_then(Value::as_str) != Some(CONNECTION_PACKAGE_FORMAT) {
        return Err("Unrecognized package format".to_string());
    }
    if obj.get("formatVersion").and_then(Value::as_u64) != Some(CONNECTION_PACKAGE_VERSION) {
        return Err(format!(
            "Unsupported connection package version: {}. Please upgrade MQTTX.",
            obj.get("formatVersion").unwrap_or(&Value::Null)
        ));
    }
    let options = obj
        .get("options")
        .and_then(Value::as_object)
        .ok_or_else(|| "Package envelope is not marked as encrypted".to_string())?;
    if options.get("encrypted").and_then(Value::as_bool) != Some(true) {
        return Err("Package is not marked as encrypted".to_string());
    }
    let payload_b64 = obj
        .get("payload")
        .and_then(Value::as_str)
        .ok_or_else(|| "Invalid encrypted payload envelope".to_string())?;
    if !is_strict_base64(payload_b64) {
        return Err("Invalid encrypted payload envelope".to_string());
    }

    let encryption = obj
        .get("encryption")
        .and_then(Value::as_object)
        .ok_or_else(|| "Missing encryption metadata in envelope".to_string())?;
    if encryption.get("scheme").and_then(Value::as_str) != Some("aes-256-gcm") {
        return Err(format!(
            "Unsupported encryption scheme in envelope: {}",
            encryption.get("scheme").unwrap_or(&Value::Null)
        ));
    }
    if encryption.get("kdf").and_then(Value::as_str) != Some("scrypt") {
        return Err(format!(
            "Unsupported KDF in envelope: {}",
            encryption.get("kdf").unwrap_or(&Value::Null)
        ));
    }
    let kdf_params = encryption
        .get("kdfParams")
        .and_then(Value::as_object)
        .ok_or_else(|| "Missing KDF parameters in envelope".to_string())?;
    let (n, r, p, key_length) = validate_kdf_params(kdf_params)?;

    let salt = validate_b64_bytes(encryption, "salt", SALT_BYTES)?;
    let iv = validate_b64_bytes(encryption, "iv", IV_BYTES)?;
    let tag = validate_b64_bytes(encryption, "tag", TAG_BYTES)?;
    let mut ciphertext = BASE64
        .decode(payload_b64.as_bytes())
        .map_err(|_| "Invalid encrypted payload envelope".to_string())?;
    ciphertext.extend_from_slice(&tag);

    let key = scrypt(passphrase.as_bytes(), &salt, n, r, p, key_length)?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|_| "Passphrase is incorrect or the file is corrupted".to_string())?;
    let nonce = Nonce::from_slice(&iv);
    let decrypted = cipher
        .decrypt(nonce, ciphertext.as_ref())
        .map_err(|_| "Passphrase is incorrect or the file is corrupted".to_string())?;

    let parsed: Value = serde_json::from_slice(&decrypted)
        .map_err(|_| "Passphrase is incorrect or the file is corrupted".to_string())?;
    let parsed_obj = parsed
        .as_object()
        .ok_or_else(|| "Decrypted payload structure is invalid".to_string())?;
    let collections = parsed_obj
        .get("collections")
        .filter(|v| v.is_array())
        .cloned()
        .ok_or_else(|| "Decrypted payload structure is invalid".to_string())?;
    let connections = parsed_obj
        .get("connections")
        .filter(|v| v.is_array())
        .cloned()
        .ok_or_else(|| "Decrypted payload structure is invalid".to_string())?;

    let result = json!({
        "format": CONNECTION_PACKAGE_FORMAT,
        "formatVersion": CONNECTION_PACKAGE_VERSION,
        "appVersion": obj.get("appVersion").cloned().unwrap_or_else(|| json!("")),
        "exportedAt": obj.get("exportedAt").cloned().unwrap_or_else(|| json!("")),
        "counts": obj.get("counts").cloned().unwrap_or_else(|| json!({})),
        "options": {
            "includesSecrets": options.get("includesSecrets").cloned().unwrap_or(Value::Bool(true)),
            "includesCertificates": options.get("includesCertificates").cloned().unwrap_or(Value::Bool(true)),
            "includesDrafts": options.get("includesDrafts").cloned().unwrap_or(Value::Bool(true)),
            "encrypted": false,
        },
        "collections": collections,
        "connections": connections,
    });
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_package() -> Value {
        json!({
            "format": "mqttx-connection-package",
            "formatVersion": 1,
            "appVersion": "1.13.3",
            "exportedAt": "2026-01-01T00:00:00.000Z",
            "counts": {
                "collections": 1,
                "connections": 1,
                "subscriptions": 1
            },
            "options": {
                "includesSecrets": true,
                "includesCertificates": false,
                "includesDrafts": true,
                "encrypted": false
            },
            "collections": [
                {
                    "id": "collection_1",
                    "name": "Group A",
                    "isCollection": true,
                    "parentId": null,
                    "orderId": 0
                }
            ],
            "connections": [
                {
                    "id": "conn_1",
                    "name": "Broker A",
                    "clientId": "mqttx_abc123",
                    "host": "broker.emqx.io",
                    "port": 1883,
                    "protocol": "mqtt",
                    "clean": true,
                    "keepalive": 60,
                    "connectTimeout": 10,
                    "reconnect": true,
                    "reconnectPeriod": 4000,
                    "ssl": false,
                    "certType": "",
                    "mqttVersion": "5.0",
                    "unreadMessageCount": 0,
                    "isCollection": false,
                    "parentId": "collection_1",
                    "password": "secret-password",
                    "ca": "",
                    "cert": "",
                    "key": "",
                    "subscriptions": [
                        {
                            "topic": "sensors/#",
                            "qos": 1
                        }
                    ]
                }
            ]
        })
    }

    #[test]
    fn rfc7914_scrypt_matches_official_vectors() {
        // Vector 1: password="", salt="", N=16, r=1, p=1, dkLen=64
        let dk1 = scrypt(b"", b"", 16, 1, 1, 64).expect("scrypt vec 1");
        assert_eq!(
            hex::encode(dk1),
            "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442\
             fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906"
        );

        // Vector 2: password="password", salt="NaCl", N=1024, r=8, p=16, dkLen=64
        let dk2 = scrypt(b"password", b"NaCl", 1024, 8, 16, 64).expect("scrypt vec 2");
        assert_eq!(
            hex::encode(dk2),
            "fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b373162\
             2eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640"
        );
    }

    #[test]
    fn scrypt_aes_gcm_round_trip_and_wrong_passphrase() {
        let pkg = sample_package();
        let encrypted = encrypt_package(pkg.clone(), "hunter2!").expect("encrypt");
        assert_eq!(encrypted["format"], "mqttx-connection-package");
        assert_eq!(encrypted["formatVersion"], 1);
        assert_eq!(encrypted["options"]["encrypted"], true);
        assert_eq!(encrypted["encryption"]["scheme"], "aes-256-gcm");
        assert_eq!(encrypted["encryption"]["kdf"], "scrypt");
        assert_eq!(encrypted["encryption"]["kdfParams"]["N"], 16384);
        assert_eq!(encrypted["encryption"]["kdfParams"]["r"], 8);
        assert_eq!(encrypted["encryption"]["kdfParams"]["p"], 1);
        assert_eq!(encrypted["encryption"]["kdfParams"]["keyLength"], 32);

        let decrypted = decrypt_package(encrypted.clone(), "hunter2!").expect("decrypt");
        assert_eq!(decrypted["options"]["encrypted"], false);
        assert_eq!(decrypted["collections"], pkg["collections"]);
        assert_eq!(decrypted["connections"], pkg["connections"]);

        let err = decrypt_package(encrypted.clone(), "wrong-pass").unwrap_err();
        assert!(err.contains("Passphrase is incorrect"));

        // Tampered tag must fail authentication.
        let mut tampered = encrypted.clone();
        let mut tag_bytes = BASE64
            .decode(tampered["encryption"]["tag"].as_str().unwrap())
            .unwrap();
        tag_bytes[0] ^= 0xff;
        tampered["encryption"]["tag"] = Value::String(BASE64.encode(tag_bytes));
        assert!(decrypt_package(tampered, "hunter2!").is_err());
    }

    #[test]
    fn validates_passphrase_and_envelope_params() {
        let pkg = sample_package();
        assert!(encrypt_package(pkg.clone(), "").is_err());
        assert!(encrypt_package(pkg.clone(), "has space").is_err());

        let mut env = encrypt_package(pkg, "secret").expect("encrypt");
        env["encryption"]["kdfParams"]["N"] = json!(1000); // not power of 2 / < 1024
        assert!(decrypt_package(env, "secret").is_err());
    }

    #[test]
    fn decrypts_node_crypto_generated_envelope() {
        // Cross-verify against Node's crypto.scryptSync + aes-256-gcm if node is installed.
        let pkg = sample_package();
        let script = r#"
const crypto = require('crypto');
const pkg = JSON.parse(process.argv[1]);
const pass = 'node-rust-cross-check';
const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const iv = Buffer.from('aabbccddeeff001122334455', 'hex');
const key = crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 });
const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
const pt = Buffer.from(JSON.stringify({ collections: pkg.collections, connections: pkg.connections }), 'utf8');
const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
const tag = cipher.getAuthTag();
console.log(JSON.stringify({
  format: pkg.format,
  formatVersion: pkg.formatVersion,
  appVersion: pkg.appVersion,
  exportedAt: pkg.exportedAt,
  counts: pkg.counts,
  options: { ...pkg.options, encrypted: true },
  encryption: {
    scheme: 'aes-256-gcm',
    kdf: 'scrypt',
    kdfParams: { N: 16384, r: 8, p: 1, keyLength: 32 },
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  },
  payload: ct.toString('base64'),
}));
"#;
        let output = match std::process::Command::new("node")
            .args(["-e", script, &pkg.to_string()])
            .output()
        {
            Ok(out) if out.status.success() => out,
            _ => return, // Skip gracefully if node is unavailable.
        };
        let env: Value = serde_json::from_slice(&output.stdout).expect("parse node envelope");
        let decrypted = decrypt_package(env, "node-rust-cross-check").expect("decrypt node envelope");
        assert_eq!(decrypted["connections"][0]["password"], "secret-password");
        assert_eq!(decrypted["collections"][0]["id"], "collection_1");

        // Also verify Node can decrypt an envelope produced by Rust encrypt_package.
        let rust_env = encrypt_package(pkg, "rust-to-node-pass").expect("rust encrypt");
        let dec_script = r#"
const crypto = require('crypto');
const env = JSON.parse(process.argv[1]);
const pass = 'rust-to-node-pass';
const { N, r, p, keyLength } = env.encryption.kdfParams;
const salt = Buffer.from(env.encryption.salt, 'base64');
const iv = Buffer.from(env.encryption.iv, 'base64');
const tag = Buffer.from(env.encryption.tag, 'base64');
const ct = Buffer.from(env.payload, 'base64');
const key = crypto.scryptSync(pass, salt, keyLength, { N, r, p, maxmem: 128 * N * r * 2 });
const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
decipher.setAuthTag(tag);
const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
const parsed = JSON.parse(pt.toString('utf8'));
console.log(parsed.connections[0].password);
"#;
        let out2 = std::process::Command::new("node")
            .args(["-e", dec_script, &rust_env.to_string()])
            .output()
            .expect("node decrypt rust envelope");
        assert!(out2.status.success(), "node stderr: {}", String::from_utf8_lossy(&out2.stderr));
        assert_eq!(String::from_utf8_lossy(&out2.stdout).trim(), "secret-password");
    }
}
