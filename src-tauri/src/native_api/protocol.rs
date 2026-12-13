//! The only WebView-to-upstream boundary. IPC uses the same rules as the
//! custom scheme, including origin checks and removal of private query keys.

use super::{NativeApi, MAX_REQUEST_BYTES, PRODUCTION_ORIGIN};
use reqwest::{Method, Url};
use std::time::Duration;
use tauri::http::{Request, Response, StatusCode};

#[derive(Debug)]
pub(super) struct AuthorizedRequest<'a> {
    pub target: Url,
    pub origin: Option<&'a str>,
    pub complete_media: bool,
}

pub(super) fn request_timeout(method: &Method, path: &str) -> Option<Duration> {
    if method != Method::GET {
        return None;
    }
    if path == "/api/events" {
        return Some(Duration::from_secs(32));
    }
    let history = path
        .strip_prefix("/api/chats/")
        .and_then(|value| value.strip_suffix("/messages"))
        .is_some_and(|value| !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()));
    (history || matches!(path, "/api/state" | "/api/session" | "/api/version"))
        .then(|| Duration::from_secs(20))
}

pub(crate) fn cancellable_sync_read(method: &str, path: &str) -> bool {
    method == "GET"
        && request_timeout(&Method::GET, path.split('?').next().unwrap_or(path)).is_some()
}
pub(super) const TOKEN_HEADER: &str = "x-takt-native-token";
pub(super) const TOKEN_QUERY: &str = "__takt_native_token";
const COMPLETE_MEDIA_QUERY: &str = "__takt_native_complete";
const LOCAL_ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
];
pub(super) const OPAQUE_WEBVIEW_ORIGIN: &str = "null";
pub(super) const FORWARDED_RESPONSE_HEADERS: &[&str] = &[
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "content-disposition",
    "cache-control",
    "etag",
    "last-modified",
];
pub(super) const FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "accept",
    "accept-language",
    "content-type",
    "range",
    "if-none-match",
    "if-modified-since",
    "x-csrf-token",
    "x-takt-device-id",
    "x-takt-device-label",
    "x-takt-device-key",
    "x-takt-features",
];

impl NativeApi {
    fn request_origin(request: &Request<Vec<u8>>) -> Option<&str> {
        request
            .headers()
            .get("origin")
            .and_then(|value| value.to_str().ok())
            .filter(|value| value.len() <= 256 && !value.chars().any(char::is_control))
    }

    fn local_referrer(request: &Request<Vec<u8>>) -> bool {
        request
            .headers()
            .get("referer")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                LOCAL_ORIGINS.iter().any(|origin| {
                    value
                        .strip_prefix(origin)
                        .is_some_and(|tail| tail.is_empty() || tail.starts_with('/'))
                })
            })
    }

    /// Parse the URI once. Query tokens are required by WebKit when it drops
    /// custom headers. A conflicting header always wins, even if it is invalid.
    pub(super) fn authorize<'a>(
        &self,
        request: &'a Request<Vec<u8>>,
        body_len: usize,
        allow_preflight: bool,
    ) -> Result<AuthorizedRequest<'a>, Response<Vec<u8>>> {
        let incoming = Url::parse(&request.uri().to_string());
        let header = request
            .headers()
            .get(TOKEN_HEADER)
            .and_then(|value| value.to_str().ok());
        let origin = Self::request_origin(request);
        let local =
            origin.filter(|value| LOCAL_ORIGINS.contains(value) || *value == OPAQUE_WEBVIEW_ORIGIN);
        let mut supplied_query_token = None;
        let mut complete_media = false;
        let mut target = Url::parse(PRODUCTION_ORIGIN).map_err(|_| {
            Self::response(StatusCode::INTERNAL_SERVER_ERROR, "Invalid upstream", local)
        })?;
        if let Ok(url) = incoming.as_ref() {
            target.set_path(url.path());
            let mut query = target.query_pairs_mut();
            for (key, value) in url.query_pairs() {
                match key.as_ref() {
                    TOKEN_QUERY => {
                        supplied_query_token.get_or_insert(value == self.token);
                    }
                    COMPLETE_MEDIA_QUERY => complete_media |= value == "1",
                    _ => {
                        query.append_pair(&key, &value);
                    }
                }
            }
        }
        let query_authorized = supplied_query_token.unwrap_or(false);
        let local_origin = if query_authorized { origin } else { local };
        if allow_preflight && request.method() == Method::OPTIONS {
            return Err(Self::preflight(local_origin));
        }
        if !header.map_or(query_authorized, |value| value == self.token) {
            return Err(Self::response(
                StatusCode::UNAUTHORIZED,
                "Unauthorized",
                local_origin,
            ));
        }
        if local_origin.is_none() && !query_authorized && !Self::local_referrer(request) {
            return Err(Self::response(StatusCode::FORBIDDEN, "Forbidden", None));
        }
        if body_len > MAX_REQUEST_BYTES {
            return Err(Self::response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Request is too large",
                local_origin,
            ));
        }
        let incoming = incoming
            .map_err(|_| Self::response(StatusCode::BAD_REQUEST, "Invalid URL", local_origin))?;
        let path = incoming.path();
        if !path.starts_with("/api/") && path != "/api" {
            return Err(Self::response(
                StatusCode::NOT_FOUND,
                "Not found",
                local_origin,
            ));
        }
        Ok(AuthorizedRequest {
            target,
            origin: local_origin,
            complete_media,
        })
    }

    fn preflight(local_origin: Option<&str>) -> Response<Vec<u8>> {
        let Some(origin) = local_origin else {
            return Self::response(StatusCode::FORBIDDEN, "Forbidden", None);
        };
        Response::builder()
                .status(StatusCode::NO_CONTENT)
                .header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true")
                .header(
                    "access-control-allow-methods",
                    "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
                )
                .header(
                    "access-control-allow-headers",
                    "Content-Type, X-CSRF-Token, X-Takt-Device-Id, X-Takt-Device-Label, X-Takt-Device-Key, X-Takt-Features, X-Takt-Native-Token",
                )
                .header("access-control-max-age", "600")
                .header("vary", "origin")
                .body(Vec::new())
                .expect("static native API preflight response")
    }
    pub(super) fn response(
        status: StatusCode,
        body: impl Into<Vec<u8>>,
        origin: Option<&str>,
    ) -> Response<Vec<u8>> {
        let mut builder = Response::builder()
            .status(status)
            .header("content-type", "text/plain; charset=utf-8")
            .header("cache-control", "no-store")
            .header("x-content-type-options", "nosniff");
        if let Some(origin) = origin {
            builder = builder
                .header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true")
                .header("vary", "origin");
        }
        builder
            .body(body.into())
            .expect("static native API response")
    }

    pub(super) fn transport_failure(
        error: &reqwest::Error,
        local_origin: Option<&str>,
    ) -> Response<Vec<u8>> {
        let kind = if error.is_timeout() {
            "timeout"
        } else if error.is_connect() {
            "connect"
        } else {
            "network"
        };
        let mut response = Self::response(
            StatusCode::BAD_GATEWAY,
            "Upstream unavailable",
            local_origin,
        );
        response.headers_mut().insert(
            "x-takt-transport-error",
            tauri::http::HeaderValue::from_static(kind),
        );
        response
    }

    pub(super) fn upstream_response(
        status: StatusCode,
        headers: &reqwest::header::HeaderMap,
        body: Vec<u8>,
        local_origin: Option<&str>,
    ) -> Response<Vec<u8>> {
        let mut response = Response::builder().status(status);
        for name in FORWARDED_RESPONSE_HEADERS {
            if let Some(value) = headers.get(*name) {
                if let Ok(value) = tauri::http::HeaderValue::from_bytes(value.as_bytes()) {
                    response = response.header(*name, value);
                }
            }
        }
        if let Some(origin) = local_origin {
            response = response
                .header("access-control-allow-origin", origin)
                .header("access-control-allow-credentials", "true")
                .header("vary", "origin");
        }
        response
            .header("x-content-type-options", "nosniff")
            .body(body)
            .unwrap_or_else(|_| {
                Self::response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Invalid upstream response",
                    local_origin,
                )
            })
    }
}
