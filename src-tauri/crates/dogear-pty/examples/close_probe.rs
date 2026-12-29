//! Test helper: a console program that notes, in the files it is given, that it runs and that
//! its console was closed.
//!
//!   close_probe <folder> leave|stay
//!
//! `ready` holds its pid. On the close `closed` appears at once. With `leave`, `left` appears
//! 700 ms later, after the shell is long gone, and the program exits; with `stay` it never does.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use windows_sys::Win32::System::Console::{SetConsoleCtrlHandler, CTRL_CLOSE_EVENT};

static GIVEN: OnceLock<(PathBuf, bool)> = OnceLock::new();

fn note(folder: &Path, name: &str, text: &str) {
    let partial = folder.join(format!("{name}.tmp"));
    if std::fs::write(&partial, text).is_ok() {
        let _ = std::fs::rename(partial, folder.join(name));
    }
}

unsafe extern "system" fn closed(event: u32) -> i32 {
    let Some((folder, stays)) = GIVEN.get() else {
        return 0;
    };
    if event != CTRL_CLOSE_EVENT {
        return 0;
    }
    note(folder, "closed", "");
    // Returning from the handler of a close ends the process.
    if *stays {
        std::thread::sleep(Duration::from_secs(60));
    } else {
        std::thread::sleep(Duration::from_millis(700));
        note(folder, "left", "");
    }
    std::process::exit(0)
}

fn main() {
    let mut args = std::env::args_os().skip(1);
    let folder = PathBuf::from(args.next().expect("folder"));
    let stays = args.next().is_some_and(|mode| mode == "stay");
    GIVEN.set((folder.clone(), stays)).unwrap();
    // SAFETY: the handler is a function that lives as long as the program.
    unsafe {
        // Ctrl handling may have been switched off by what started this.
        SetConsoleCtrlHandler(None, 0);
        SetConsoleCtrlHandler(Some(closed), 1);
    }
    note(&folder, "ready", &std::process::id().to_string());
    // Bounded, so a failed test cannot leave this running.
    std::thread::sleep(Duration::from_secs(60));
}
