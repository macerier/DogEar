mod common;

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use dogear_core::model::State;
use dogear_core::{load_state, Notice, RegistryError, StateStore, StoreOptions};

const NEVER: Duration = Duration::from_secs(600);

fn options(debounce: Duration, max_delay: Duration) -> StoreOptions {
    StoreOptions {
        debounce,
        max_delay,
        retry_delay: Duration::from_millis(10),
        write_retry: fast_retry(),
    }
}

fn open(dir: &Path, options: StoreOptions) -> (StateStore, Arc<Mutex<Vec<Notice>>>) {
    let errors = Arc::new(Mutex::new(Vec::new()));
    let sink = errors.clone();
    let store = StateStore::new(dir, load_state(dir), options, move |notice| {
        sink.lock().unwrap().push(notice)
    });
    (store, errors)
}

fn add(store: &StateStore, path: &str) {
    store
        .mutate(|_| false, |s| s.add_project(path).map(drop))
        .unwrap();
}

fn saved(dir: &Path) -> Option<State> {
    let bytes = fs::read(dir.join("state.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn saved_projects(dir: &Path) -> usize {
    saved(dir).map_or(0, |s| s.projects.len())
}

#[test]
fn mutate_returns_snapshots_with_growing_revisions() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(NEVER, NEVER));
    let start = store.snapshot(|_| false).revision;
    let one = store
        .mutate(|_| true, |s| s.add_project(r"C:\a").map(drop))
        .unwrap();
    let again = store
        .mutate(|_| false, |s| s.add_project(r"C:\a").map(drop))
        .unwrap();
    assert!(start < one.revision && one.revision < again.revision);
    assert!(one.projects[0].missing && !again.projects[0].missing);
}

#[test]
fn failed_mutation_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(NEVER, NEVER));
    let result = store.mutate(
        |_| false,
        |s| {
            s.add_project(r"C:\a")?;
            Err(RegistryError::EmptyName)
        },
    );
    assert_eq!(result.unwrap_err(), RegistryError::EmptyName);
    assert!(store.read(|s| s.projects.is_empty()));
    store.flush().unwrap();
    assert!(saved(dir.path()).is_none());
}

#[test]
fn nothing_is_written_without_a_change() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(Duration::ZERO, Duration::ZERO));
    store
        .mutate::<RegistryError>(|_| false, |_| Ok(()))
        .unwrap();
    store.flush().unwrap();
    drop(store);
    assert!(file_names(dir.path()).is_empty());
}

#[test]
fn waits_for_the_debounce_and_flushes_on_demand() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(NEVER, NEVER));
    add(&store, r"C:\a");
    std::thread::sleep(Duration::from_millis(30));
    assert!(saved(dir.path()).is_none());
    store.flush().unwrap();
    assert_eq!(saved_projects(dir.path()), 1);
}

#[test]
fn saves_in_the_background_after_the_debounce() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(Duration::from_millis(20), NEVER));
    add(&store, r"C:\a");
    assert!(wait_until(|| saved_projects(dir.path()) == 1));
    add(&store, r"C:\b");
    assert!(wait_until(|| saved_projects(dir.path()) == 2));
}

#[test]
fn continuous_changes_are_saved_within_the_maximum_delay() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(NEVER, Duration::from_millis(50)));
    let mut n = 0;
    assert!(wait_until(|| {
        n += 1;
        add(&store, &format!(r"C:\p{n}"));
        saved_projects(dir.path()) > 0
    }));
}

#[test]
fn dropping_the_store_saves() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(NEVER, NEVER));
    add(&store, r"C:\a");
    drop(store);
    assert_eq!(saved_projects(dir.path()), 1);
}

#[test]
fn failed_saves_are_retried_and_reported_once() {
    let dir = tempfile::tempdir().unwrap();
    let (store, errors) = open(dir.path(), options(Duration::ZERO, Duration::ZERO));
    let blocker = dir.path().join("state.json");
    fs::create_dir(&blocker).unwrap();
    add(&store, r"C:\a");
    assert!(wait_until(|| !errors.lock().unwrap().is_empty()));
    // Long enough for several retry cycles.
    std::thread::sleep(Duration::from_millis(80));
    assert!(store.flush().is_err());
    assert_eq!(errors.lock().unwrap().len(), 1);
    assert_eq!(errors.lock().unwrap()[0].code, "state_save_failed");
    fs::remove_dir(&blocker).unwrap();
    assert!(wait_until(|| saved_projects(dir.path()) == 1));
}

#[cfg(windows)]
#[test]
fn an_unreadable_state_is_never_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    fs::write(&path, "precious").unwrap();
    let lock = lock_exclusively(&path);
    let loaded = load_state(dir.path());
    drop(lock);
    let store = StateStore::new(
        dir.path(),
        loaded,
        options(Duration::ZERO, Duration::ZERO),
        |_| {},
    );
    assert!(!store.saving_enabled());
    add(&store, r"C:\a");
    store.flush().unwrap();
    drop(store);
    assert_eq!(fs::read(&path).unwrap(), b"precious");
}

#[test]
fn a_repaired_state_is_written_back() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(
        dir.path().join("state.json"),
        r#"{"projects":[{"path":"C:\\a"}]}"#,
    )
    .unwrap();
    let (store, _) = open(dir.path(), options(NEVER, NEVER));
    store.flush().unwrap();
    assert!(saved(dir.path()).unwrap().active_project_id.is_some());
}

#[test]
fn concurrent_flushes_never_leave_an_older_state() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(Duration::ZERO, Duration::ZERO));
    std::thread::scope(|scope| {
        for t in 0..4 {
            let store = &store;
            scope.spawn(move || {
                for n in 0..15 {
                    add(store, &format!(r"C:\p{t}-{n}"));
                    store.flush().unwrap();
                }
            });
        }
    });
    store.flush().unwrap();
    assert_eq!(saved_projects(dir.path()), 60);
}

#[cfg(windows)]
#[test]
fn the_last_save_waits_for_a_file_that_is_held_for_a_while() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    let (store, _) = open(dir.path(), options(NEVER, NEVER));
    add(&store, r"C:\a");
    store.flush().unwrap();
    add(&store, r"C:\b");
    let held = lock_exclusively(&path);
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(700));
        drop(held);
    });
    store.flush_patiently(Duration::from_secs(5)).unwrap();
    release.join().unwrap();
    assert_eq!(saved_projects(dir.path()), 2);
}

#[test]
fn the_last_save_gives_up_in_the_end() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = open(dir.path(), options(NEVER, NEVER));
    add(&store, r"C:\a");
    fs::create_dir_all(dir.path().join("state.json").join("in-the-way")).unwrap();
    let started = std::time::Instant::now();
    assert!(store.flush_patiently(Duration::from_millis(400)).is_err());
    assert!(started.elapsed() >= Duration::from_millis(400));
    assert!(started.elapsed() < Duration::from_secs(5));
}
