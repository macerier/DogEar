//! Test helper: a GUI-subsystem program (no window) with a console child of its own.
//! Writes `<own pid> <child pid>` to the file it is given and waits to be stopped.
#![windows_subsystem = "windows"]

use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::Duration;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn main() {
    let file = std::path::PathBuf::from(std::env::args_os().nth(1).expect("pid file"));
    let mut child = Command::new("ping")
        .args(["-n", "60", "127.0.0.1"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .expect("ping");
    let partial = file.with_extension("tmp");
    std::fs::write(&partial, format!("{} {}", std::process::id(), child.id())).unwrap();
    std::fs::rename(partial, file).unwrap();
    // Bounded, so a failed test cannot leave this running.
    std::thread::sleep(Duration::from_secs(60));
    let _ = child.kill();
    let _ = child.wait();
}
