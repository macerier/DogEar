//! Shared harness: a fake terminal in front of real ConPTY sessions.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use dogear_pty::{PtyManager, StartRequest};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

pub const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Default)]
pub struct Seen {
    pub output: Vec<u8>,
    /// Exit code and the number of output bytes delivered before it.
    pub exits: Vec<(u32, usize)>,
    answered_cursor: usize,
    answered_attributes: usize,
}

#[derive(Clone)]
pub struct Term {
    pub manager: Arc<PtyManager>,
    pub tab: String,
    pub generation: u64,
    pub seen: Arc<Mutex<Seen>>,
}

pub fn request(tab: &str, generation: u64, cwd: &Path, shell: &str) -> StartRequest {
    StartRequest {
        tab_id: tab.into(),
        generation,
        cols: 120,
        rows: 30,
        cwd: cwd.to_path_buf(),
        shell: Some(shell.into()),
        command: None,
        own_shell: None,
        env: Vec::new(),
        state_dir: std::env::temp_dir(),
        session: None,
    }
}

fn count(haystack: &[u8], needle: &[u8]) -> usize {
    haystack
        .windows(needle.len())
        .filter(|w| *w == needle)
        .count()
}

impl Term {
    pub fn start(manager: &Arc<PtyManager>, request: StartRequest, ack: bool) -> Term {
        let term = Term {
            manager: manager.clone(),
            tab: request.tab_id.clone(),
            generation: request.generation,
            seen: Arc::default(),
        };
        let (seen, exits) = (term.seen.clone(), term.seen.clone());
        let weak = Arc::downgrade(manager);
        let (tab, generation) = (term.tab.clone(), term.generation);
        manager
            .start(
                request,
                move |bytes: Vec<u8>| {
                    let Some(manager) = weak.upgrade() else {
                        return;
                    };
                    let mut replies: Vec<&[u8]> = Vec::new();
                    {
                        let mut seen = seen.lock().unwrap();
                        seen.output.extend_from_slice(&bytes);
                        // ConPTY waits for the terminal to answer these.
                        let tail = seen.output.len().saturating_sub(bytes.len() + 8);
                        if seen.answered_cursor == 0 && count(&seen.output[tail..], b"\x1b[6n") > 0
                        {
                            seen.answered_cursor = 1;
                            replies.push(b"\x1b[1;1R");
                        }
                        if seen.answered_attributes == 0
                            && count(&seen.output[tail..], b"\x1b[c") > 0
                        {
                            seen.answered_attributes = 1;
                            replies.push(b"\x1b[?1;2c");
                        }
                    }
                    for reply in replies {
                        manager.write(&tab, generation, reply.to_vec());
                    }
                    if ack {
                        manager.ack(&tab, generation, bytes.len());
                    }
                },
                move |code| {
                    let mut seen = exits.lock().unwrap();
                    let delivered = seen.output.len();
                    seen.exits.push((code, delivered));
                },
            )
            .expect("start");
        term
    }

    /// Output without escape sequences.
    pub fn text(&self) -> String {
        strip(&String::from_utf8_lossy(&self.seen.lock().unwrap().output))
    }

    pub fn len(&self) -> usize {
        self.seen.lock().unwrap().output.len()
    }

    pub fn exits(&self) -> Vec<(u32, usize)> {
        self.seen.lock().unwrap().exits.clone()
    }

    pub fn line(&self, line: &str) {
        self.manager
            .write(&self.tab, self.generation, format!("{line}\r").into_bytes());
    }

    pub fn wait_text(&self, needle: &str) {
        wait_until(&format!("output {needle:?}"), || {
            self.text().contains(needle)
        });
    }

    pub fn names(&self) -> Vec<String> {
        self.manager
            .processes(&self.tab)
            .iter()
            .map(|p| p.name.to_ascii_lowercase())
            .collect()
    }

    pub fn handles(&self) -> Vec<Proc> {
        self.manager
            .processes(&self.tab)
            .iter()
            .filter_map(|p| Proc::open(p.pid))
            .collect()
    }
}

pub fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + TIMEOUT;
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn strip(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\x07' || (c == '\x1b' && chars.next().is_some()) {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// A handle on a process, so "it is gone" cannot be confused by PID reuse.
pub struct Proc(HANDLE);

impl Proc {
    pub fn open(pid: u32) -> Option<Proc> {
        // SAFETY: plain call; a null result is handled.
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        (!handle.is_null()).then_some(Proc(handle))
    }

    pub fn exits_within(&self, timeout: Duration) -> bool {
        // SAFETY: the handle is owned and open.
        unsafe { WaitForSingleObject(self.0, timeout.as_millis() as u32) == WAIT_OBJECT_0 }
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        // SAFETY: closed once.
        unsafe { CloseHandle(self.0) };
    }
}

/// Ends a process of a session started by the test.
pub fn terminate(pid: u32) {
    // SAFETY: plain calls; the handle is checked and closed.
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        assert!(!handle.is_null());
        TerminateProcess(handle, 3);
        CloseHandle(handle);
    }
}

pub fn assert_all_gone(processes: &[Proc]) {
    for process in processes {
        assert!(
            process.exits_within(Duration::from_secs(10)),
            "orphan process"
        );
    }
}

pub fn temp_dir() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_path_buf();
    (dir, path)
}

pub fn powershell() -> &'static str {
    let found = std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|d| d.join("pwsh.exe").is_file()));
    if found {
        "pwsh"
    } else {
        "powershell"
    }
}

/// A process started on behalf of the test, stopped through its handle when dropped.
pub struct Owned(HANDLE);

impl Owned {
    pub fn open(pid: u32) -> Option<Owned> {
        // SAFETY: plain call; a null result is handled.
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, 0, pid) };
        (!handle.is_null()).then_some(Owned(handle))
    }

    pub fn exits_within(&self, timeout: Duration) -> bool {
        // SAFETY: the handle is owned and open.
        unsafe { WaitForSingleObject(self.0, timeout.as_millis() as u32) == WAIT_OBJECT_0 }
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: the handle is owned; ending an ended process does nothing.
        unsafe {
            TerminateProcess(self.0, 1);
            WaitForSingleObject(self.0, 5000);
            CloseHandle(self.0);
        }
    }
}
