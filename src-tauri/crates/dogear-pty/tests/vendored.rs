//! The tests, like the application, run on the vendored ConPTY and not on the one of Windows.

#![cfg(all(windows, target_arch = "x86_64"))]

use dogear_pty::PtyManager;
use windows_sys::Win32::System::LibraryLoader::{GetModuleFileNameW, GetModuleHandleW};

mod support;
use support::{request, Term};

fn loaded_from() -> Option<String> {
    let name: Vec<u16> = "conpty.dll\0".encode_utf16().collect();
    // SAFETY: a terminated name.
    let module = unsafe { GetModuleHandleW(name.as_ptr()) };
    if module.is_null() {
        return None;
    }
    let mut path = [0u16; 1024];
    // SAFETY: the buffer is as long as stated.
    let length = unsafe { GetModuleFileNameW(module, path.as_mut_ptr(), path.len() as u32) };
    Some(String::from_utf16_lossy(&path[..length as usize]))
}

#[test]
fn a_session_runs_on_the_vendored_conpty() {
    let manager = std::sync::Arc::new(PtyManager::new());
    let dir = tempfile::tempdir().unwrap();
    let _term = Term::start(&manager, request("tab", 1, dir.path(), "cmd"), true);
    let path = loaded_from().expect("conpty.dll was not loaded");
    let target = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|crates| crates.parent())
        .unwrap()
        .join("target");
    assert!(
        path.to_lowercase()
            .starts_with(&target.to_string_lossy().to_lowercase()),
        "loaded {path}"
    );
}
