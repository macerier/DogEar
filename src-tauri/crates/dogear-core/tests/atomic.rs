mod common;

use std::fs::{self, File};
use std::time::{Duration, SystemTime};

use common::*;
use dogear_core::{write_atomic, RetryPolicy};

#[test]
fn creates_and_replaces_the_target_and_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("nested").join("state.json");
    write_atomic(&target, b"one", &fast_retry()).unwrap();
    write_atomic(&target, b"two", &fast_retry()).unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"two");
    assert_eq!(file_names(target.parent().unwrap()), ["state.json"]);
}

#[test]
fn removes_old_temp_files_of_its_own_target_only() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("state.json");
    let old = SystemTime::now() - Duration::from_secs(120);
    for name in [
        "state.json.0.7.tmp",
        "other.json.0.7.tmp",
        "state.json.notes.tmp",
    ] {
        let file = File::create(dir.path().join(name)).unwrap();
        file.set_modified(old).unwrap();
    }
    // Another process may be writing this one right now.
    fs::write(dir.path().join("state.json.0.8.tmp"), "half").unwrap();
    write_atomic(&target, b"new", &fast_retry()).unwrap();
    assert_eq!(
        file_names(dir.path()),
        [
            "other.json.0.7.tmp",
            "state.json",
            "state.json.0.8.tmp",
            "state.json.notes.tmp"
        ]
    );
}

#[cfg(windows)]
#[test]
fn locked_target_keeps_its_content() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("state.json");
    fs::write(&target, "good").unwrap();
    let lock = lock_exclusively(&target);
    assert!(write_atomic(&target, b"new", &fast_retry()).is_err());
    drop(lock);
    assert_eq!(fs::read(&target).unwrap(), b"good");
    assert_eq!(file_names(dir.path()), ["state.json"]);
}

#[cfg(windows)]
#[test]
fn retries_until_the_target_is_released() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("state.json");
    fs::write(&target, "good").unwrap();
    let lock = lock_exclusively(&target);
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(40));
        drop(lock);
    });
    let patient = RetryPolicy {
        attempts: 200,
        delay: Duration::from_millis(5),
    };
    write_atomic(&target, b"new", &patient).unwrap();
    release.join().unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"new");
}
