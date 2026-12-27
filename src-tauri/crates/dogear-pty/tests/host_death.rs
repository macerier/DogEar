//! The hosting process dies without any cleanup.

mod support;

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::mpsc;

use support::*;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};

fn descendants(root: u32) -> Vec<u32> {
    let mut pairs = Vec::new();
    // SAFETY: the snapshot handle is checked and closed; `entry` is sized as required.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        assert!(!snapshot.is_null());
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            pairs.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot, &mut entry);
        }
        windows_sys::Win32::Foundation::CloseHandle(snapshot);
    }
    let mut found = vec![root];
    let mut index = 0;
    while index < found.len() {
        let parent = found[index];
        for (pid, ppid) in &pairs {
            if *ppid == parent && !found.contains(pid) {
                found.push(*pid);
            }
        }
        index += 1;
    }
    found.split_off(1)
}

#[test]
fn abrupt_death_of_the_host_leaves_nothing() {
    // Examples are built by `cargo test` into the profile folder, above the test binary.
    let helper = std::env::current_exe()
        .unwrap()
        .ancestors()
        .map(|dir| dir.join("examples").join("pty_host.exe"))
        .find(|path| path.is_file())
        .expect("helper not built");
    let mut child = Command::new(helper)
        .stdout(Stdio::piped())
        .spawn()
        .expect("helper");
    let stdout = child.stdout.take().unwrap();
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = BufReader::new(stdout).read_line(&mut line);
        let _ = send.send(line);
    });
    let line = receive.recv_timeout(TIMEOUT);
    let processes: Vec<Proc> = descendants(child.id())
        .into_iter()
        .filter_map(Proc::open)
        .collect();
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(line.unwrap().trim(), "READY");
    assert!(processes.len() >= 3, "shell, grandchild and console host");
    assert_all_gone(&processes);
}
