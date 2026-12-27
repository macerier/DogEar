//! Test helper: starts a console program on a hidden console of its own, detached from the
//! terminal, writes its pid to the file it is given and leaves.

use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// Leaving the child behind is the point.
#[allow(clippy::zombie_processes)]
fn main() {
    let file = std::path::PathBuf::from(std::env::args_os().nth(1).expect("pid file"));
    let child = Command::new("ping")
        .args(["-n", "60", "127.0.0.1"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .expect("ping");
    let partial = file.with_extension("tmp");
    std::fs::write(&partial, child.id().to_string()).unwrap();
    std::fs::rename(partial, file).unwrap();
}
