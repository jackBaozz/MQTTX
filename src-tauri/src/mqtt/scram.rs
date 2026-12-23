use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::RngCore;
use ring::{hmac, pbkdf2};
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};
use std::collections::HashMap;
use std::num::NonZeroU32;

const MAX_ITERATIONS: u32 = 2_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScramAlgorithm {
    Sha1,
    Sha256,
    Sha512,
}

impl ScramAlgorithm {
    pub fn from_method(method: &str) -> Option<Self> {
        match method {
            "SCRAM-SHA-1" => Some(Self::Sha1),
            "SCRAM-SHA-256" => Some(Self::Sha256),
            "SCRAM-SHA-512" => Some(Self::Sha512),
            _ => None,
        }
    }

    pub fn method_name(self) -> &'static str {
        match self {
            Self::Sha1 => "SCRAM-SHA-1",
            Self::Sha256 => "SCRAM-SHA-256",
            Self::Sha512 => "SCRAM-SHA-512",
        }
    }

    fn pbkdf2_alg(self) -> pbkdf2::Algorithm {
        match self {
            Self::Sha1 => pbkdf2::PBKDF2_HMAC_SHA1,
            Self::Sha256 => pbkdf2::PBKDF2_HMAC_SHA256,
            Self::Sha512 => pbkdf2::PBKDF2_HMAC_SHA512,
        }
    }

    fn hmac_alg(self) -> hmac::Algorithm {
        match self {
            Self::Sha1 => hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
            Self::Sha256 => hmac::HMAC_SHA256,
            Self::Sha512 => hmac::HMAC_SHA512,
        }
    }

    fn hash_len(self) -> usize {
        match self {
            Self::Sha1 => 20,
            Self::Sha256 => 32,
            Self::Sha512 => 64,
        }
    }

    fn hash(self, data: &[u8]) -> Vec<u8> {
        match self {
            Self::Sha1 => Sha1::digest(data).to_vec(),
            Self::Sha256 => Sha256::digest(data).to_vec(),
            Self::Sha512 => Sha512::digest(data).to_vec(),
        }
    }

    fn hmac_sign(self, key: &[u8], data: &[u8]) -> Vec<u8> {
        let k = hmac::Key::new(self.hmac_alg(), key);
        hmac::sign(&k, data).as_ref().to_vec()
    }
}

fn sasl_escape(s: &str) -> String {
    s.replace('=', "=3D").replace(',', "=2C")
}

fn parse_scram_attributes(raw: &str) -> Result<HashMap<&str, &str>, String> {
    let mut map = HashMap::new();
    for part in raw.split(',') {
        let Some((k, v)) = part.split_once('=') else {
            return Err(format!("Malformed SCRAM attribute: '{}'", part));
        };
        if k.is_empty() {
            return Err("Empty SCRAM attribute name".to_string());
        }
        map.insert(k, v);
    }
    Ok(map)
}

pub struct ScramClient {
    username: String,
    password: String,
    algorithm: ScramAlgorithm,
    client_nonce: String,
    client_first_bare: String,
    expected_server_sig: Option<Vec<u8>>,
}

impl ScramClient {
    pub fn new(username: String, password: String, algorithm: ScramAlgorithm) -> Self {
        let mut nonce_bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        Self::with_nonce(username, password, algorithm, BASE64.encode(nonce_bytes))
    }

    pub fn with_nonce(
        username: String,
        password: String,
        algorithm: ScramAlgorithm,
        client_nonce: String,
    ) -> Self {
        Self {
            username,
            password,
            algorithm,
            client_nonce,
            client_first_bare: String::new(),
            expected_server_sig: None,
        }
    }

    pub fn method_name(&self) -> &'static str {
        self.algorithm.method_name()
    }

    pub fn client_first(&mut self) -> Vec<u8> {
        let user = sasl_escape(&self.username);
        self.client_first_bare = format!("n={},r={}", user, self.client_nonce);
        format!("n,,{}", self.client_first_bare).into_bytes()
    }

    pub fn client_final(&mut self, server_first_bytes: &[u8]) -> Result<Vec<u8>, String> {
        if self.client_first_bare.is_empty() {
            return Err("SCRAM client_first must be called before client_final".to_string());
        }
        let server_first = std::str::from_utf8(server_first_bytes)
            .map_err(|_| "SCRAM server-first message is not valid UTF-8".to_string())?;
        let params = parse_scram_attributes(server_first)?;
        if params.contains_key("m") {
            return Err("Unsupported mandatory SCRAM extension in server-first message".to_string());
        }
        let full_nonce = params
            .get("r")
            .copied()
            .ok_or_else(|| "Missing nonce (r) in SCRAM server-first message".to_string())?;
        if !full_nonce.starts_with(&self.client_nonce) {
            return Err("Invalid server nonce in SCRAM server-first message".to_string());
        }
        let salt_b64 = params
            .get("s")
            .copied()
            .ok_or_else(|| "Missing salt (s) in SCRAM server-first message".to_string())?;
        let salt = BASE64
            .decode(salt_b64)
            .map_err(|e| format!("Invalid base64 salt in SCRAM server-first message: {}", e))?;
        let iter_str = params
            .get("i")
            .copied()
            .ok_or_else(|| "Missing iteration count (i) in SCRAM server-first message".to_string())?;
        let iterations: u32 = iter_str
            .parse()
            .map_err(|_| "Invalid iteration count in SCRAM server-first message".to_string())?;
        if iterations == 0 || iterations > MAX_ITERATIONS {
            return Err(format!(
                "SCRAM iteration count {} out of supported range 1..={}",
                iterations, MAX_ITERATIONS
            ));
        }

        let password_prep = sasl_escape(&self.password);
        let mut salted_password = vec![0u8; self.algorithm.hash_len()];
        pbkdf2::derive(
            self.algorithm.pbkdf2_alg(),
            NonZeroU32::new(iterations).unwrap(),
            &salt,
            password_prep.as_bytes(),
            &mut salted_password,
        );

        let client_key = self.algorithm.hmac_sign(&salted_password, b"Client Key");
        let stored_key = self.algorithm.hash(&client_key);
        let server_key = self.algorithm.hmac_sign(&salted_password, b"Server Key");

        let client_final_without_proof = format!("c=biws,r={}", full_nonce);
        let auth_message = format!(
            "{},{},{}",
            self.client_first_bare, server_first, client_final_without_proof
        );

        let client_signature = self.algorithm.hmac_sign(&stored_key, auth_message.as_bytes());
        let client_proof: Vec<u8> = client_key
            .iter()
            .zip(client_signature.iter())
            .map(|(a, b)| a ^ b)
            .collect();
        let server_signature = self.algorithm.hmac_sign(&server_key, auth_message.as_bytes());
        self.expected_server_sig = Some(server_signature);

        Ok(format!("{},p={}", client_final_without_proof, BASE64.encode(client_proof)).into_bytes())
    }

    pub fn verify_server_final(&self, server_final_bytes: &[u8]) -> Result<(), String> {
        let expected = self
            .expected_server_sig
            .as_deref()
            .ok_or_else(|| "SCRAM client_final was not completed".to_string())?;
        let server_final = std::str::from_utf8(server_final_bytes)
            .map_err(|_| "SCRAM server-final message is not valid UTF-8".to_string())?;
        let params = parse_scram_attributes(server_final)?;
        if let Some(err) = params.get("e") {
            return Err(format!("SCRAM authentication failed: {}", err));
        }
        let verifier_b64 = params
            .get("v")
            .copied()
            .ok_or_else(|| "Missing server signature (v) in SCRAM server-final message".to_string())?;
        let verifier = BASE64
            .decode(verifier_b64)
            .map_err(|e| format!("Invalid base64 server signature: {}", e))?;
        if verifier.len() != expected.len()
            || verifier
                .iter()
                .zip(expected.iter())
                .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                != 0
        {
            return Err("SCRAM server signature verification failed".to_string());
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod test_helpers {
    use super::*;

    pub struct MockScramServer {
        algorithm: ScramAlgorithm,
        stored_key: Vec<u8>,
        server_key: Vec<u8>,
        salt_b64: String,
        iterations: u32,
        server_nonce: String,
        client_first_bare: String,
        server_first: String,
    }

    impl MockScramServer {
        pub fn new(password: &str, algorithm: ScramAlgorithm, salt: &[u8], iterations: u32) -> Self {
            let mut salted = vec![0u8; algorithm.hash_len()];
            pbkdf2::derive(
                algorithm.pbkdf2_alg(),
                NonZeroU32::new(iterations).unwrap(),
                salt,
                sasl_escape(password).as_bytes(),
                &mut salted,
            );
            let client_key = algorithm.hmac_sign(&salted, b"Client Key");
            let stored_key = algorithm.hash(&client_key);
            let server_key = algorithm.hmac_sign(&salted, b"Server Key");
            Self {
                algorithm,
                stored_key,
                server_key,
                salt_b64: BASE64.encode(salt),
                iterations,
                server_nonce: "srvnonce42".to_string(),
                client_first_bare: String::new(),
                server_first: String::new(),
            }
        }

        pub fn handle_client_first(&mut self, data: &[u8]) -> Result<Vec<u8>, String> {
            let msg = std::str::from_utf8(data).map_err(|e| e.to_string())?;
            let bare = msg
                .strip_prefix("n,,")
                .ok_or_else(|| "missing gs2 header".to_string())?;
            let params = parse_scram_attributes(bare)?;
            let cnonce = params.get("r").ok_or_else(|| "missing client nonce".to_string())?;
            self.client_first_bare = bare.to_string();
            self.server_first = format!(
                "r={}{},s={},i={}",
                cnonce, self.server_nonce, self.salt_b64, self.iterations
            );
            Ok(self.server_first.as_bytes().to_vec())
        }

        pub fn handle_client_final(&self, data: &[u8]) -> Result<Vec<u8>, String> {
            let msg = std::str::from_utf8(data).map_err(|e| e.to_string())?;
            let idx = msg.rfind(",p=").ok_or_else(|| "missing proof".to_string())?;
            let without_proof = &msg[..idx];
            let proof = BASE64
                .decode(&msg[idx + 3..])
                .map_err(|e| e.to_string())?;
            let auth_msg = format!(
                "{},{},{}",
                self.client_first_bare, self.server_first, without_proof
            );
            let client_sig = self
                .algorithm
                .hmac_sign(&self.stored_key, auth_msg.as_bytes());
            let recovered_key: Vec<u8> = proof
                .iter()
                .zip(client_sig.iter())
                .map(|(a, b)| a ^ b)
                .collect();
            if self.algorithm.hash(&recovered_key) != self.stored_key {
                return Ok(b"e=invalid-proof".to_vec());
            }
            let server_sig = self
                .algorithm
                .hmac_sign(&self.server_key, auth_msg.as_bytes());
            Ok(format!("v={}", BASE64.encode(server_sig)).into_bytes())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_helpers::MockScramServer;
    use super::*;

    #[test]
    fn scram_roundtrip_all_algorithms() {
        for alg in [
            ScramAlgorithm::Sha1,
            ScramAlgorithm::Sha256,
            ScramAlgorithm::Sha512,
        ] {
            assert_eq!(ScramAlgorithm::from_method(alg.method_name()), Some(alg));
            let mut client = ScramClient::with_nonce(
                "user=1,a".into(),
                "p=a,ss".into(),
                alg,
                "clinonce123".into(),
            );
            let mut server = MockScramServer::new("p=a,ss", alg, b"random-salt-bytes", 1024);

            let c_first = client.client_first();
            assert_eq!(
                std::str::from_utf8(&c_first).unwrap(),
                "n,,n=user=3D1=2Ca,r=clinonce123"
            );
            let s_first = server.handle_client_first(&c_first).unwrap();
            let c_final = client.client_final(&s_first).unwrap();
            let s_final = server.handle_client_final(&c_final).unwrap();
            client.verify_server_final(&s_final).unwrap();
        }
    }

    #[test]
    fn scram_rejects_bad_nonce_wrong_password_and_tampered_sig() {
        let mut client = ScramClient::with_nonce(
            "alice".into(),
            "correct".into(),
            ScramAlgorithm::Sha256,
            "abc".into(),
        );
        let c_first = client.client_first();
        assert!(client
            .client_final(b"r=wrongprefix,s=AAAA,i=1")
            .unwrap_err()
            .contains("nonce"));

        let mut bad_server = MockScramServer::new("wrong", ScramAlgorithm::Sha256, b"salt", 10);
        let s_first = bad_server.handle_client_first(&c_first).unwrap();
        let c_final = client.client_final(&s_first).unwrap();
        let s_final = bad_server.handle_client_final(&c_final).unwrap();
        assert_eq!(s_final, b"e=invalid-proof");
        assert!(client
            .verify_server_final(&s_final)
            .unwrap_err()
            .contains("invalid-proof"));

        let mut good_client = ScramClient::with_nonce(
            "alice".into(),
            "correct".into(),
            ScramAlgorithm::Sha256,
            "abc".into(),
        );
        let mut good_server =
            MockScramServer::new("correct", ScramAlgorithm::Sha256, b"salt", 10);
        let s_first = good_server
            .handle_client_first(&good_client.client_first())
            .unwrap();
        let c_final = good_client.client_final(&s_first).unwrap();
        let _ = good_server.handle_client_final(&c_final).unwrap();
        assert!(good_client
            .verify_server_final(b"v=AAAA")
            .unwrap_err()
            .contains("verification failed"));
    }
}
