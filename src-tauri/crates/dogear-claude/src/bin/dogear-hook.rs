//! Claude Code runs this on the events of every session. It must never print, fail or
//! wait: outside a tab of the application it does nothing.

use std::io::Read;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use dogear_claude::events::{self, Event};
use dogear_claude::{ancestry, launch::is_uuid, record};

/// A tool's answer can be large, and a lost event leaves a wrong state behind.
const STDIN_LIMIT: u64 = 32 << 20;

fn main() {
    // Silent and successful, whatever goes wrong.
    std::panic::set_hook(Box::new(|_| std::process::exit(0)));
    let _ = run();
}

fn run() -> Option<()> {
    let started = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    let started = started.as_millis() as u64;
    // The application's plugin says so; the hook in Claude's settings does not.
    let plugin = std::env::args_os().nth(1).is_some_and(|a| a == "--plugin");
    let tab = std::env::var("DOGEAR_TAB_ID")
        .ok()
        .filter(|tab| is_uuid(tab))?;
    let state = PathBuf::from(std::env::var_os("DOGEAR_STATE_DIR")?);
    if !state.is_absolute() || !state.is_dir() {
        return None;
    }
    // `claude -p` or the SDK started from inside a tab inherits its variables.
    if std::env::var("CLAUDE_CODE_ENTRYPOINT").is_ok_and(|e| e.starts_with("sdk")) {
        return None;
    }

    let mut input = Vec::new();
    std::io::stdin()
        .take(STDIN_LIMIT + 1)
        .read_to_end(&mut input)
        .ok()?;
    if input.len() as u64 > STDIN_LIMIT {
        return None;
    }
    #[cfg(debug_assertions)]
    if std::env::var_os("DOGEAR_HOOK_TEST_PANIC").is_some() {
        panic!("asked by a test");
    }
    let line = events::line(&input, started, plugin)?;
    // Only a start or an end changes which session the tab has, and only the events of
    // that session count. So only they pay for looking at the parent processes.
    if matches!(line.event, Event::Start { .. } | Event::End { .. }) {
        // An editor started from the tab has its variables too.
        let app = std::env::var("DOGEAR_PID")
            .ok()
            .and_then(|pid| pid.parse().ok());
        if app.is_some_and(|app| !ancestry::started_by_the_tab(app)) {
            return None;
        }
        // Read last: looking at the processes takes time, in which a later hook may write.
        let current = record::read(&state, &tab);
        let payload = serde_json::from_slice(&input).ok()?;
        if let Some(next) = record::next(&payload, current.as_ref(), started) {
            // Before the line, so that the record is there when the line is read.
            let _ = record::write(&state, &tab, &next);
        }
    }
    events::append(&state, &tab, &line).ok()
}
