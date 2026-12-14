//! Cancellable synchronization runs on the async client. Blocking uploads
//! and media reads retain their original streaming and range contracts.

use super::{
    protocol::{request_timeout, AuthorizedRequest, FORWARDED_REQUEST_HEADERS},
    NativeApi, MAX_RESPONSE_BYTES,
};
use reqwest::Method;
use std::{
    io::Read,
    sync::{atomic::Ordering, Arc},
};
use tauri::http::{Request, Response, StatusCode};

impl NativeApi {
    // Avoid repeated reallocations for ordinary previews and range chunks.
    // Untrusted, very large Content-Length values never force a full reservation.
    fn response_buffer(size: Option<u64>) -> Option<Vec<u8>> {
        let length = size.unwrap_or_default();
        if length > MAX_RESPONSE_BYTES as u64 {
            return None;
        }
        let initial = (length as usize).min(2 * 1024 * 1024);
        Some(Vec::with_capacity(initial))
    }

    pub(crate) async fn handle_sync_read(
        self: &Arc<Self>,
        request: Request<Vec<u8>>,
    ) -> Response<Vec<u8>> {
        let route = match self.authorize(&request, request.body().len(), false) {
            Ok(route) => route,
            Err(response) => return response,
        };
        self.send_sync_read(&request, route).await
    }

    async fn send_sync_read(
        self: &Arc<Self>,
        request: &Request<Vec<u8>>,
        route: AuthorizedRequest<'_>,
    ) -> Response<Vec<u8>> {
        let AuthorizedRequest {
            target,
            origin: local_origin,
            ..
        } = route;
        let Some(timeout) = request_timeout(request.method(), target.path()) else {
            return Self::response(
                StatusCode::BAD_REQUEST,
                "Not a synchronization request",
                local_origin,
            );
        };
        let mut upstream = self.sync_client.get(target).timeout(timeout);
        for name in FORWARDED_REQUEST_HEADERS {
            if let Some(value) = request.headers().get(*name) {
                upstream = upstream.header(*name, value);
            }
        }
        // This future owns the network request. Aborting its task drops both
        // the headers/body future and connection; no blocking worker survives.
        let mut upstream = match upstream.send().await {
            Ok(response) => response,
            Err(error) => return Self::transport_failure(&error, local_origin),
        };
        let Some(mut body) = Self::response_buffer(upstream.content_length()) else {
            return Self::response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Response is too large",
                local_origin,
            );
        };
        if upstream.headers().contains_key(reqwest::header::SET_COOKIE) {
            let api = self.clone();
            if !matches!(
                tauri::async_runtime::spawn_blocking(move || api.persist_cookies()).await,
                Ok(Ok(()))
            ) {
                return Self::response(
                    StatusCode::INSUFFICIENT_STORAGE,
                    "Could not persist native session",
                    local_origin,
                );
            }
        }
        loop {
            match upstream.chunk().await {
                Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_RESPONSE_BYTES => {
                    body.extend_from_slice(&chunk)
                }
                Ok(Some(_)) => {
                    return Self::response(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "Response is too large",
                        local_origin,
                    )
                }
                Ok(None) => break,
                Err(error) => return Self::transport_failure(&error, local_origin),
            }
        }
        Self::upstream_response(upstream.status(), upstream.headers(), body, local_origin)
    }

    #[cfg(test)]
    pub(crate) async fn handle_test_sync_read(
        self: &Arc<Self>,
        request: Request<Vec<u8>>,
        origin: &str,
    ) -> Response<Vec<u8>> {
        let mut route = match self.authorize(&request, request.body().len(), false) {
            Ok(route) => route,
            Err(response) => return response,
        };
        let origin = reqwest::Url::parse(origin).unwrap();
        let target = &mut route.target;
        target.set_scheme(origin.scheme()).unwrap();
        target.set_host(origin.host_str()).unwrap();
        target.set_port(origin.port()).unwrap();
        self.send_sync_read(&request, route).await
    }

    pub(crate) fn handle_stream(
        self: &Arc<Self>,
        mut request: Request<Vec<u8>>,
        body: Option<reqwest::blocking::Body>,
    ) -> Response<Vec<u8>> {
        let cache_generation = self.cache_generation.load(Ordering::Acquire);
        // The buffered body moves into reqwest; streaming bodies remain lazy.
        let buffered = std::mem::take(request.body_mut());
        let AuthorizedRequest {
            target,
            origin: local_origin,
            complete_media,
        } = match self.authorize(&request, buffered.len(), true) {
            Ok(route) => route,
            Err(response) => return response,
        };
        let method = request.method().clone();
        let clears_resource_cache = method == Method::POST
            && matches!(target.path(), "/api/auth/logout" | "/api/cache/clear");
        // A complete macOS playback file must never reuse the cached first
        // range chunk that shares the same upstream URL after private query
        // parameters are stripped.
        let cache_identity = if complete_media {
            None
        } else {
            self.resource_cache_key(&request, &target, &method)
        };
        let resource_lock = match cache_identity
            .as_ref()
            .map(|identity| self.resource_lock(&identity.id))
        {
            Some(Ok(lock)) => Some(lock),
            Some(Err(error)) => {
                return Self::response(StatusCode::INTERNAL_SERVER_ERROR, error, local_origin);
            }
            None => None,
        };
        let _resource_guard = match resource_lock.as_ref().map(|lock| lock.lock()) {
            Some(Ok(guard)) => Some(guard),
            Some(Err(_)) => {
                return Self::response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Native resource lock is poisoned",
                    local_origin,
                );
            }
            None => None,
        };
        if let Some(identity) = cache_identity.as_ref() {
            if let Some(resource) = self.cached_resource(&identity.id) {
                return Self::resource_response(resource, local_origin);
            }
            if let Some(resource) = self.load_disk_resource(identity) {
                self.cache_resource_at_generation(
                    identity.id.clone(),
                    resource.clone(),
                    cache_generation,
                );
                return Self::resource_response(resource, local_origin);
            }
        }
        let bounded_range = Self::bounded_media_range(&request, &target, complete_media);
        let timeout = request_timeout(&method, target.path());
        let mut upstream = self.client.request(method, target);
        if let Some(timeout) = timeout {
            // A cancelled blocking reqwest call cannot be interrupted from the
            // WebView. Bound long polls close to the JS watchdog so broken
            // links cannot occupy all native request slots for five minutes.
            upstream = upstream.timeout(timeout);
        }
        for name in FORWARDED_REQUEST_HEADERS {
            if *name == "range" && bounded_range.is_some() {
                continue;
            }
            if let Some(value) = request.headers().get(*name) {
                upstream = upstream.header(*name, value);
            }
        }
        if let Some(range) = bounded_range {
            upstream = upstream.header("range", range);
        }
        if let Some(body) = body {
            upstream = upstream.body(body);
        } else if !buffered.is_empty() {
            upstream = upstream.body(buffered);
        }
        let mut upstream = match upstream.send() {
            Ok(response) => response,
            Err(error) => return Self::transport_failure(&error, local_origin),
        };
        let Some(mut body) = Self::response_buffer(upstream.content_length()) else {
            return Self::response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Response is too large",
                local_origin,
            );
        };
        let status = upstream.status();
        if upstream.headers().contains_key(reqwest::header::SET_COOKIE) {
            if self.persist_cookies().is_err() {
                return Self::response(
                    StatusCode::INSUFFICIENT_STORAGE,
                    "Could not persist native session",
                    local_origin,
                );
            }
        }
        match upstream
            .by_ref()
            .take((MAX_RESPONSE_BYTES + 1) as u64)
            .read_to_end(&mut body)
        {
            Ok(_) if body.len() <= MAX_RESPONSE_BYTES => {}
            _ => {
                return Self::response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Response is too large",
                    local_origin,
                );
            }
        }

        if let Some(identity) = cache_identity {
            self.remember_media_response(
                identity,
                status,
                upstream.headers(),
                &body,
                cache_generation,
            );
        }
        if clears_resource_cache && status.is_success() {
            self.clear_resource_cache();
        }
        Self::upstream_response(status, upstream.headers(), body, local_origin)
    }

    pub fn handle(self: &Arc<Self>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        self.handle_stream(request, None)
    }
}
