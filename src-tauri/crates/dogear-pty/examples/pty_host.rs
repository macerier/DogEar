//! Helper for the host-death test: runs one terminal with a grandchild, then waits to be killed.

use std::sync::Arc;
use std::time::{Duration, Instant};

use dogear_pty::{PtyManager, StartRequest};

fn main() {
    let manager = Arc::new(PtyManager::new());
    let weak = Arc::downgrade(&manager);
    let request = StartRequest {
        tab_id: "host".into(),
        generation: 1,
        cols: 80,
        rows: 24,
        cwd: std::env::temp_dir(),
        shell: Some("cmd".into()),
        command: Some("cmd /c ping -n 40 127.0.0.1 >nul".into()),
        own_shell: None,
        env: Vec::new(),
        state_dir: std::env::temp_dir(),
        session: None,
    };
    manager
        .start(
            request,
            move |bytes| {
                let Some(manager) = weak.upgrade() else {
                    return;
                };
                if bytes.windows(4).any(|w| w == b"\x1b[6n") {
                    manager.write("host", 1, b"\x1b[1;1R".to_vec());
                }
                manager.ack("host", 1, bytes.len());
            },
            |_| {},
        )
        .expect("start");

    let deadline = Instant::now() + Duration::from_secs(15);
    while !manager
        .processes("host")
        .iter()
        .any(|p| p.name.eq_ignore_ascii_case("ping.exe"))
    {
        if Instant::now() > deadline {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    println!("READY");
    // Bounded, so a failed test cannot leave this running.
    std::thread::sleep(Duration::from_secs(30));
}
