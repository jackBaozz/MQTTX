use crate::mqtt::codec::{encode_packet, try_decode_packet, Packet, ProtocolVersion};
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::ring::default_provider;
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs1KeyDer, PrivatePkcs8KeyDer, PrivateSec1KeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
use rustls_platform_verifier::BuilderVerifierExt;
use std::sync::{Arc, Once};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadHalf, WriteHalf};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{client_async_tls_with_config, Connector, MaybeTlsStream, WebSocketStream};
use url::Url;

static INSTALL_CRYPTO_PROVIDER: Once = Once::new();

pub fn ensure_crypto_provider() {
    INSTALL_CRYPTO_PROVIDER.call_once(|| {
        let _ = default_provider().install_default();
    });
}

#[derive(Debug, Clone)]
pub struct TransportConfig {
    pub url: Url,
    pub protocol_version: ProtocolVersion,
    pub connect_timeout: Duration,
    pub reject_unauthorized: bool,
    pub alpn_protocols: Vec<String>,
    pub ca_pems: Vec<Vec<u8>>,
    pub client_cert_pem: Option<Vec<u8>>,
    pub client_key_pem: Option<Vec<u8>>,
    pub ws_headers: Vec<(String, String)>,
}

#[derive(Debug)]
struct NoCertificateVerification {
    provider: Arc<CryptoProvider>,
}

impl NoCertificateVerification {
    fn new() -> Self {
        Self {
            provider: Arc::new(default_provider()),
        }
    }
}

impl ServerCertVerifier for NoCertificateVerification {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn parse_certs(pem_bytes: &[u8]) -> Result<Vec<CertificateDer<'static>>, String> {
    let blocks = pem::parse_many(pem_bytes)
        .map_err(|e| format!("Failed to parse PEM certificate: {}", e))?;
    let mut certs = Vec::new();
    for block in blocks {
        if block.tag() == "CERTIFICATE" || block.tag() == "X509 CERTIFICATE" {
            certs.push(CertificateDer::from(block.contents().to_vec()));
        }
    }
    if certs.is_empty() {
        return Err("No CERTIFICATE block found in PEM data".to_string());
    }
    Ok(certs)
}

fn parse_private_key(pem_bytes: &[u8]) -> Result<PrivateKeyDer<'static>, String> {
    let blocks = pem::parse_many(pem_bytes)
        .map_err(|e| format!("Failed to parse PEM private key: {}", e))?;
    for block in blocks {
        match block.tag() {
            "PRIVATE KEY" => {
                return Ok(PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(
                    block.contents().to_vec(),
                )));
            }
            "RSA PRIVATE KEY" => {
                return Ok(PrivateKeyDer::Pkcs1(PrivatePkcs1KeyDer::from(
                    block.contents().to_vec(),
                )));
            }
            "EC PRIVATE KEY" => {
                return Ok(PrivateKeyDer::Sec1(PrivateSec1KeyDer::from(
                    block.contents().to_vec(),
                )));
            }
            _ => {}
        }
    }
    Err("No supported private key block (PRIVATE KEY, RSA PRIVATE KEY, EC PRIVATE KEY) found in PEM data".to_string())
}

pub fn build_tls_config(cfg: &TransportConfig) -> Result<ClientConfig, String> {
    ensure_crypto_provider();
    let builder = ClientConfig::builder();

    let wants_client_cert = if !cfg.reject_unauthorized {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(NoCertificateVerification::new()))
    } else if !cfg.ca_pems.is_empty() {
        let mut root_store = RootCertStore::empty();
        for ca_pem in &cfg.ca_pems {
            for cert in parse_certs(ca_pem)? {
                root_store
                    .add(cert)
                    .map_err(|e| format!("Failed to add CA certificate: {}", e))?;
            }
        }
        builder.with_root_certificates(root_store)
    } else {
        builder
            .with_platform_verifier()
            .map_err(|e| format!("Failed to initialize platform TLS verifier: {}", e))?
    };

    let mut tls_cfg = match (&cfg.client_cert_pem, &cfg.client_key_pem) {
        (Some(cert_pem), Some(key_pem)) => {
            let certs = parse_certs(cert_pem)?;
            let key = parse_private_key(key_pem)?;
            wants_client_cert
                .with_client_auth_cert(certs, key)
                .map_err(|e| format!("Failed to configure client TLS certificate/key: {}", e))?
        }
        (None, None) => wants_client_cert.with_no_client_auth(),
        _ => {
            return Err(
                "Both client certificate and private key must be provided for mTLS".to_string(),
            );
        }
    };

    if !cfg.alpn_protocols.is_empty() {
        tls_cfg.alpn_protocols = cfg
            .alpn_protocols
            .iter()
            .map(|s| s.as_bytes().to_vec())
            .collect();
    }

    Ok(tls_cfg)
}

fn default_port(scheme: &str) -> Result<u16, String> {
    match scheme {
        "mqtt" | "tcp" => Ok(1883),
        "mqtts" | "ssl" | "tls" => Ok(8883),
        "ws" => Ok(80),
        "wss" => Ok(443),
        other => Err(format!("Unsupported MQTT protocol scheme '{}'", other)),
    }
}

fn strip_ipv6_brackets(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host)
}

type WsStream = WebSocketStream<MaybeTlsStream<TcpStream>>;

enum ReaderInner {
    Tcp(ReadHalf<TcpStream>),
    Tls(ReadHalf<TlsStream<TcpStream>>),
    Ws(SplitStream<WsStream>),
}

enum WriterInner {
    Tcp(WriteHalf<TcpStream>),
    Tls(WriteHalf<TlsStream<TcpStream>>),
    Ws(SplitSink<WsStream, Message>),
}

pub struct MqttReader {
    inner: ReaderInner,
    buf: Vec<u8>,
}

pub struct MqttWriter {
    inner: WriterInner,
}

pub async fn connect_transport(cfg: &TransportConfig) -> Result<(MqttReader, MqttWriter), String> {
    let scheme = cfg.url.scheme();
    let host_raw = cfg
        .url
        .host_str()
        .ok_or_else(|| "MQTT URL is missing a host".to_string())?;
    let host = strip_ipv6_brackets(host_raw);
    let port = cfg.url.port().unwrap_or(default_port(scheme)?);
    let addr = if host.contains(':') {
        format!("[{}]:{}", host, port)
    } else {
        format!("{}:{}", host, port)
    };
    let timeout = cfg.connect_timeout;

    match scheme {
        "mqtt" | "tcp" => {
            let stream = tokio::time::timeout(timeout, TcpStream::connect(&addr))
                .await
                .map_err(|_| format!("Connection timed out after {}ms", timeout.as_millis()))?
                .map_err(|e| format!("Failed to connect to {}: {}", addr, e))?;
            let _ = stream.set_nodelay(true);
            let (r, w) = tokio::io::split(stream);
            Ok((
                MqttReader {
                    inner: ReaderInner::Tcp(r),
                    buf: Vec::with_capacity(4096),
                },
                MqttWriter {
                    inner: WriterInner::Tcp(w),
                },
            ))
        }
        "mqtts" | "ssl" | "tls" => {
            let tls_cfg = build_tls_config(cfg)?;
            let server_name = ServerName::try_from(host.to_string())
                .map_err(|e| format!("Invalid TLS server name '{}': {}", host, e))?;
            let connector = TlsConnector::from(Arc::new(tls_cfg));
            let tls_stream = tokio::time::timeout(timeout, async {
                let tcp = TcpStream::connect(&addr)
                    .await
                    .map_err(|e| format!("Failed to connect to {}: {}", addr, e))?;
                let _ = tcp.set_nodelay(true);
                connector
                    .connect(server_name, tcp)
                    .await
                    .map_err(|e| format!("TLS handshake failed with {}: {}", addr, e))
            })
            .await
            .map_err(|_| format!("TLS connection timed out after {}ms", timeout.as_millis()))??;
            let (r, w) = tokio::io::split(tls_stream);
            Ok((
                MqttReader {
                    inner: ReaderInner::Tls(r),
                    buf: Vec::with_capacity(4096),
                },
                MqttWriter {
                    inner: WriterInner::Tls(w),
                },
            ))
        }
        "ws" | "wss" => {
            let is_wss = scheme == "wss";
            let connector = if is_wss {
                let tls_cfg = build_tls_config(cfg)?;
                Connector::Rustls(Arc::new(tls_cfg))
            } else {
                Connector::Plain
            };
            let mut request = cfg
                .url
                .as_str()
                .into_client_request()
                .map_err(|e| format!("Invalid WebSocket URL '{}': {}", cfg.url, e))?;
            let subproto = if cfg.protocol_version == ProtocolVersion::V3_1 {
                "mqttv3.1"
            } else {
                "mqtt"
            };
            request.headers_mut().insert(
                "Sec-WebSocket-Protocol",
                HeaderValue::from_static(subproto),
            );
            for (k, v) in &cfg.ws_headers {
                let name = http::header::HeaderName::from_bytes(k.as_bytes())
                    .map_err(|e| format!("Invalid WebSocket header name '{}': {}", k, e))?;
                let val = HeaderValue::from_str(v)
                    .map_err(|e| format!("Invalid WebSocket header value for '{}': {}", k, e))?;
                request.headers_mut().insert(name, val);
            }

            let ws_stream = tokio::time::timeout(timeout, async {
                let tcp = TcpStream::connect(&addr)
                    .await
                    .map_err(|e| format!("Failed to connect to {}: {}", addr, e))?;
                let _ = tcp.set_nodelay(true);
                let (ws, _resp) =
                    client_async_tls_with_config(request, tcp, None, Some(connector))
                        .await
                        .map_err(|e| format!("WebSocket handshake failed: {}", e))?;
                Ok::<_, String>(ws)
            })
            .await
            .map_err(|_| format!("WebSocket connection timed out after {}ms", timeout.as_millis()))??;

            let (sink, stream) = ws_stream.split();
            Ok((
                MqttReader {
                    inner: ReaderInner::Ws(stream),
                    buf: Vec::with_capacity(4096),
                },
                MqttWriter {
                    inner: WriterInner::Ws(sink),
                },
            ))
        }
        other => Err(format!("Unsupported MQTT protocol scheme '{}'", other)),
    }
}

async fn read_more_stream<S: AsyncRead + Unpin>(
    stream: &mut S,
    buf: &mut Vec<u8>,
) -> Result<usize, String> {
    let mut tmp = [0u8; 4096];
    let n = stream
        .read(&mut tmp)
        .await
        .map_err(|e| format!("Socket read error: {}", e))?;
    if n > 0 {
        buf.extend_from_slice(&tmp[..n]);
    }
    Ok(n)
}

async fn write_all_stream<S: AsyncWrite + Unpin>(
    stream: &mut S,
    bytes: &[u8],
) -> Result<(), String> {
    stream
        .write_all(bytes)
        .await
        .map_err(|e| format!("Socket write error: {}", e))?;
    stream
        .flush()
        .await
        .map_err(|e| format!("Socket flush error: {}", e))
}

impl MqttReader {
    /// Reads the next complete MQTT packet. Returns `Ok(None)` on clean EOF.
    pub async fn read_packet(
        &mut self,
        version: ProtocolVersion,
        max_packet_size: Option<usize>,
    ) -> Result<Option<Packet>, String> {
        loop {
            if let Some((packet, consumed)) =
                try_decode_packet(&self.buf, version, max_packet_size)
                    .map_err(|e| format!("MQTT decode error: {}", e))?
            {
                self.buf.drain(..consumed);
                return Ok(Some(packet));
            }
            match &mut self.inner {
                ReaderInner::Tcp(s) => {
                    if read_more_stream(s, &mut self.buf).await? == 0 {
                        return Ok(None);
                    }
                }
                ReaderInner::Tls(s) => {
                    if read_more_stream(s, &mut self.buf).await? == 0 {
                        return Ok(None);
                    }
                }
                ReaderInner::Ws(stream) => match stream.next().await {
                    Some(Ok(Message::Binary(data))) => {
                        self.buf.extend_from_slice(&data);
                    }
                    Some(Ok(Message::Close(_))) | None => return Ok(None),
                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                    Some(Ok(Message::Text(text))) => {
                        self.buf.extend_from_slice(text.as_bytes());
                    }
                    Some(Err(e)) => return Err(format!("WebSocket read error: {}", e)),
                },
            }
        }
    }
}

impl MqttWriter {
    pub async fn write_packet(
        &mut self,
        packet: &Packet,
        version: ProtocolVersion,
        max_packet_size: Option<usize>,
    ) -> Result<(), String> {
        let bytes = encode_packet(packet, version).map_err(|e| format!("MQTT encode error: {}", e))?;
        if let Some(max_size) = max_packet_size {
            if max_size > 0 && bytes.len() > max_size {
                return Err(format!(
                    "Packet size {} exceeds broker maximumPacketSize {}",
                    bytes.len(),
                    max_size
                ));
            }
        }
        match &mut self.inner {
            WriterInner::Tcp(s) => write_all_stream(s, &bytes).await,
            WriterInner::Tls(s) => write_all_stream(s, &bytes).await,
            WriterInner::Ws(sink) => sink
                .send(Message::Binary(bytes.into()))
                .await
                .map_err(|e| format!("WebSocket write error: {}", e)),
        }
    }

    pub async fn close(&mut self) {
        match &mut self.inner {
            WriterInner::Tcp(s) => {
                let _ = s.shutdown().await;
            }
            WriterInner::Tls(s) => {
                let _ = s.shutdown().await;
            }
            WriterInner::Ws(sink) => {
                let _ = sink.close().await;
            }
        }
    }
}
