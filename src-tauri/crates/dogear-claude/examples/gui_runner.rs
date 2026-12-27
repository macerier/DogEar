//! Test helper: a GUI-subsystem program (no window) that runs the console
//! program it is given, as an editor runs its terminal. With `--as-app` first it
//! also names itself as the application.
#![windows_subsystem = "windows"]

use std::os::windows::process::CommandExt;
use std::process::Command;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn main() {
    let mut args = std::env::args_os().skip(1).peekable();
    let as_app = args.next_if(|a| a == "--as-app").is_some();
    let mut command = Command::new(args.next().expect("program"));
    command.args(args).creation_flags(CREATE_NO_WINDOW);
    if as_app {
        command.env("DOGEAR_PID", std::process::id().to_string());
    }
    let status = command.status().expect("run");
    std::process::exit(status.code().unwrap_or(1));
}
