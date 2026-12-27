//! Optional SwiftUI static library. Native callers own a single opaque handle
//! on one serial queue. No subprocess, environment values, WebView or IPC.
#![deny(unsafe_op_in_unsafe_fn)]
#[cfg(not(feature = "integration-fixture"))]
#[path = "../../../src-tauri/src/private_transport.rs"]
mod transport;
#[cfg(feature = "integration-fixture")]
#[path = "fixture.rs"]
mod transport;

use serde_json::{json, Value};
use std::{
    ffi::{c_char, CStr},
    panic::{catch_unwind, AssertUnwindSafe},
    path::PathBuf,
    ptr, slice,
};
use takt_private::{bridge::Bridge, Error};
use transport::PrivateRelay;
use zeroize::Zeroize;

// Base64url of a 64 MiB archive, plus bounded JSON metadata.
const LIMIT: usize = 90 * 1024 * 1024;

pub struct Handle {
    root: PathBuf,
    relay: PrivateRelay,
    bridge: Bridge,
}

impl Handle {
    fn run(&mut self, bytes: &[u8]) -> Value {
        let result = serde_json::from_slice(bytes)
            .map_err(|_| Error::Invalid)
            .and_then(|request| self.bridge.run(&self.root, &self.relay, request));
        match result {
            Ok(value) => json!({"result":value}),
            Err(error) => json!({"error":error}),
        }
    }
}

/// # Safety
/// The caller supplies a valid, null-terminated UTF-8 application support
/// path. Every non-null result must be released exactly once with close.
#[no_mangle]
pub unsafe extern "C" fn takt_rooms_new(path: *const c_char) -> *mut Handle {
    if path.is_null() {
        return ptr::null_mut();
    }
    catch_unwind(|| {
        let path = unsafe { CStr::from_ptr(path) }.to_str().ok()?;
        let root = PathBuf::from(path);
        if !root.is_absolute() || !root.ends_with("private-rooms-v1") {
            return None;
        }
        let relay = PrivateRelay::new().ok()?;
        Some(Box::into_raw(Box::new(Handle {
            root,
            relay,
            bridge: Bridge::default(),
        })))
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

/// # Safety
/// Handle and output length require exclusive access. Input is a readable
/// buffer of len bytes. Each returned buffer belongs to takt_rooms_free.
#[no_mangle]
pub unsafe extern "C" fn takt_rooms_run(
    handle: *mut Handle,
    input: *const u8,
    len: usize,
    size: *mut usize,
) -> *mut u8 {
    if size.is_null() {
        return ptr::null_mut();
    }
    unsafe {
        *size = 0;
    }
    if handle.is_null() || input.is_null() || len == 0 || len > LIMIT {
        return ptr::null_mut();
    }
    let state = unsafe { &mut *handle };
    let result = catch_unwind(AssertUnwindSafe(|| {
        let data = unsafe { slice::from_raw_parts(input, len) };
        serde_json::to_vec(&state.run(data)).ok()
    }));
    let Ok(Some(mut bytes)) = result else {
        state.bridge.lock();
        return ptr::null_mut();
    };
    if bytes.len() > LIMIT {
        bytes.zeroize();
        state.bridge.lock();
        return ptr::null_mut();
    }
    unsafe {
        *size = bytes.len();
    }
    Box::into_raw(bytes.into_boxed_slice()).cast::<u8>()
}

/// # Safety
/// Buffer and size must be exactly those returned by takt_rooms_run, once.
#[no_mangle]
pub unsafe extern "C" fn takt_rooms_free(buffer: *mut u8, size: usize) {
    if !buffer.is_null() {
        let mut data = unsafe { Box::from_raw(ptr::slice_from_raw_parts_mut(buffer, size)) };
        data.zeroize();
    }
}

/// # Safety
/// Handle must be from takt_rooms_new. No other references may survive.
#[no_mangle]
pub unsafe extern "C" fn takt_rooms_close(handle: *mut Handle) {
    if !handle.is_null() {
        drop(unsafe { Box::from_raw(handle) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;
    #[test]
    fn only_valid_lengths_and_absolute_private_roots_are_accepted() {
        unsafe {
            let bad = CString::new("relative/private-rooms-v1").unwrap();
            assert!(takt_rooms_new(bad.as_ptr()).is_null());
            let path = CString::new("/tmp/unused/private-rooms-v1").unwrap();
            let state = takt_rooms_new(path.as_ptr());
            assert!(!state.is_null());
            let mut len = 123;
            let input = b"{}";
            assert!(takt_rooms_run(state, ptr::null(), 0, &mut len).is_null());
            assert_eq!(len, 0);
            let output = takt_rooms_run(state, input.as_ptr(), input.len(), &mut len);
            assert!(!output.is_null());
            assert_eq!(
                slice::from_raw_parts(output, len),
                br#"{"error":"invalid"}"#
            );
            takt_rooms_free(output, len);
            takt_rooms_close(state);
        }
    }
}

#[no_mangle]
pub extern "C" fn takt_rooms_is_test() -> i32 {
    i32::from(cfg!(feature = "integration-fixture"))
}
