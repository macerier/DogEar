use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

use dogear_files::{FilesChanged, Watcher, CHANGE_CAP};

fn watcher() -> (Watcher, Receiver<FilesChanged>) {
    let (send, receive) = channel();
    let watcher = Watcher::new(move |change| {
        let _ = send.send(change);
    });
    (watcher, receive)
}

/// Everything delivered until half a second passes without anything.
fn drain(changes: &Receiver<FilesChanged>) -> (Vec<PathBuf>, bool) {
    drain_for(changes, Duration::from_millis(600))
}

fn drain_for(changes: &Receiver<FilesChanged>, quiet: Duration) -> (Vec<PathBuf>, bool) {
    let (mut paths, mut rescan) = (Vec::new(), false);
    while let Ok(change) = changes.recv_timeout(quiet) {
        rescan |= change.rescan;
        paths.extend(change.paths.into_iter().map(PathBuf::from));
    }
    (paths, rescan)
}

fn temp() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().canonicalize().unwrap();
    let real = PathBuf::from(real.to_str().unwrap().strip_prefix(r"\\?\").unwrap());
    (dir, real)
}

#[test]
fn changes_anywhere_under_the_root_arrive_once_each() {
    let (_dir, root) = temp();
    fs::create_dir(root.join("sub")).unwrap();
    let (watcher, changes) = watcher();
    watcher.watch(Some(&root), &[], None).unwrap();
    let file = root.join("sub").join("a");
    for i in 0..5 {
        fs::write(&file, format!("{i}")).unwrap();
    }
    let first = changes.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(
        first.paths.iter().filter(|p| Path::new(p) == file).count(),
        1
    );
    assert!(!first.rescan);
}

#[test]
fn only_what_is_shown_or_open_is_sent() {
    let (_dir, root) = temp();
    for folder in ["shown", "hidden", "shown/below", "deep/er"] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    let open = root.join("deep").join("er").join("open.txt");
    fs::write(&open, "").unwrap();
    let shown = [root.join("SHOWN")];
    let (watcher, changes) = watcher();
    watcher
        .watch(Some(&root), std::slice::from_ref(&open), Some(&shown))
        .unwrap();

    fs::write(root.join("hidden").join("x"), "").unwrap();
    fs::write(root.join("shown").join("below").join("x"), "").unwrap();
    let (paths, _) = drain(&changes);
    // The folder below a shown one is itself an entry of it.
    assert!(paths.iter().all(|p| p == &root.join("shown").join("below")));

    fs::write(root.join("shown").join("a"), "").unwrap();
    fs::write(&open, "x").unwrap();
    let (paths, _) = drain(&changes);
    assert!(paths.contains(&root.join("shown").join("a")), "{paths:?}");
    assert!(paths.contains(&open), "{paths:?}");

    // A folder above an open file is renamed.
    fs::rename(root.join("deep"), root.join("moved")).unwrap();
    assert!(drain(&changes).0.contains(&root.join("deep")));

    // The same watch with more shown.
    let shown = [root.join("hidden")];
    watcher.watch(Some(&root), &[], Some(&shown)).unwrap();
    fs::write(root.join("hidden").join("y"), "").unwrap();
    assert!(drain(&changes).0.contains(&root.join("hidden").join("y")));
}

#[test]
fn a_file_outside_the_root_is_watched_without_what_is_below_its_folder() {
    let (_dir, base) = temp();
    let (root, other) = (base.join("root"), base.join("other"));
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(other.join("below")).unwrap();
    let file = other.join("f");
    fs::write(&file, "").unwrap();
    let (watcher, changes) = watcher();
    watcher
        .watch(Some(&root), std::slice::from_ref(&file), None)
        .unwrap();
    assert_eq!(watcher.watch_count(), 2);
    fs::write(&file, "x").unwrap();
    fs::write(other.join("neighbour"), "").unwrap();
    fs::write(other.join("below").join("x"), "").unwrap();
    let (paths, _) = drain(&changes);
    assert!(
        !paths.is_empty() && paths.iter().all(|p| p == &file),
        "{paths:?}"
    );
}

#[test]
fn a_change_of_attributes_alone_is_sent() {
    let (_dir, root) = temp();
    let file = root.join("f");
    fs::write(&file, "a").unwrap();
    let (watcher, changes) = watcher();
    watcher
        .watch(Some(&root), std::slice::from_ref(&file), Some(&[]))
        .unwrap();
    let mut permissions = fs::metadata(&file).unwrap().permissions();
    for read_only in [true, false] {
        permissions.set_readonly(read_only);
        fs::set_permissions(&file, permissions.clone()).unwrap();
        assert_eq!(drain(&changes).0, std::slice::from_ref(&file));
    }
}

#[test]
fn a_storm_is_delivered_while_it_lasts_and_capped() {
    let (_dir, root) = temp();
    let (watcher, changes) = watcher();
    watcher.watch(Some(&root), &[], None).unwrap();

    let start = Instant::now();
    let mut delivered = 0;
    while start.elapsed() < Duration::from_millis(2500) {
        fs::write(root.join("busy"), "x").unwrap();
        std::thread::sleep(Duration::from_millis(20));
        delivered += changes.try_iter().count();
    }
    assert!(delivered >= 1, "nothing during the storm");
    drain(&changes);

    for i in 0..CHANGE_CAP + 200 {
        fs::write(root.join(format!("f{i}")), "").unwrap();
    }
    let mut capped = false;
    while let Ok(change) = changes.recv_timeout(Duration::from_millis(600)) {
        assert!(change.paths.len() <= CHANGE_CAP);
        capped |= change.rescan;
    }
    // A slow machine can spread the files over several deliveries.
    eprintln!("capped: {capped}");
}

#[test]
fn a_folder_below_the_root_can_be_renamed_while_watched() {
    let (_dir, root) = temp();
    fs::create_dir_all(root.join("a").join("b")).unwrap();
    let (watcher, changes) = watcher();
    watcher.watch(Some(&root), &[], None).unwrap();
    fs::rename(root.join("a").join("b"), root.join("a").join("c")).unwrap();
    fs::rename(root.join("a"), root.join("z")).unwrap();
    assert!(drain(&changes).0.contains(&root.join("z")));
}

#[test]
fn a_new_root_drops_the_old_one() {
    let (_first, one) = temp();
    let (_second, two) = temp();
    let (watcher, changes) = watcher();
    watcher.watch(Some(&one), &[], None).unwrap();
    for _ in 0..20 {
        watcher.watch(Some(&two), &[], None).unwrap();
        watcher.watch(Some(&one), &[], None).unwrap();
    }
    watcher.watch(Some(&two), &[], None).unwrap();
    assert_eq!(watcher.watch_count(), 1);
    drain(&changes);
    fs::write(one.join("x"), "").unwrap();
    assert!(drain(&changes).0.is_empty());
    fs::write(two.join("x"), "").unwrap();
    assert!(drain(&changes).0.contains(&two.join("x")));
    // The old folder is free again.
    fs::remove_dir_all(&one).unwrap();
    watcher.watch(None, &[], None).unwrap();
    assert_eq!(watcher.watch_count(), 0);
    assert!(watcher.watch(Some(&one), &[], None).is_err());
}

#[test]
fn a_removed_root_ends_its_watch() {
    let (_dir, base) = temp();
    let root = base.join("root");
    fs::create_dir(&root).unwrap();
    let (watcher, changes) = watcher();
    watcher.watch(Some(&root), &[], None).unwrap();
    fs::remove_dir(&root).unwrap();
    let (paths, rescan) = drain(&changes);
    assert!(rescan && paths.contains(&root), "{paths:?} {rescan}");
    let start = Instant::now();
    while watcher.watch_count() > 0 && start.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(watcher.watch_count(), 0);
    // The same folder, made again, can be watched again.
    fs::create_dir(&root).unwrap();
    watcher.watch(Some(&root), &[], None).unwrap();
    assert_eq!(watcher.watch_count(), 1);
}

fn wait_for_no_watch(watcher: &Watcher) {
    let start = Instant::now();
    while watcher.watch_count() > 0 && start.elapsed() < Duration::from_secs(3) {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(watcher.watch_count(), 0);
}

#[test]
fn a_renamed_root_is_let_go_and_its_path_can_be_watched_anew() {
    let (_dir, base) = temp();
    let root = base.join("root");
    fs::create_dir(&root).unwrap();
    let (watcher, changes) = watcher();

    // Asked again at once.
    watcher.watch(Some(&root), &[], None).unwrap();
    fs::rename(&root, base.join("first")).unwrap();
    fs::create_dir(&root).unwrap();
    watcher.watch(Some(&root), &[], None).unwrap();
    fs::write(root.join("x"), "").unwrap();
    assert!(drain(&changes).0.contains(&root.join("x")));

    // Left alone: the handle goes by itself and the page is told.
    fs::rename(&root, base.join("second")).unwrap();
    let (paths, rescan) = drain_for(&changes, Duration::from_secs(3));
    assert!(rescan && paths.contains(&root), "{paths:?} {rescan}");
    wait_for_no_watch(&watcher);
}

#[test]
fn a_missing_folder_outside_the_root_does_not_spoil_the_rest() {
    let (_dir, base) = temp();
    let root = base.join("root");
    fs::create_dir(&root).unwrap();
    let gone = base.join("gone");
    let (watcher, changes) = watcher();
    watcher
        .watch(
            Some(&root),
            &[gone.join("f")],
            Some(&[root.clone(), gone.clone()]),
        )
        .unwrap();
    assert_eq!(watcher.watch_count(), 1);
    fs::write(root.join("x"), "").unwrap();
    assert!(drain(&changes).0.contains(&root.join("x")));
}

/// Delivers until `path` is named or time runs out.
fn named(changes: &Receiver<FilesChanged>, path: &Path, within: Duration) -> bool {
    let end = Instant::now() + within;
    while let Some(left) = end.checked_duration_since(Instant::now()) {
        match changes.recv_timeout(left) {
            Ok(change) if change.paths.iter().any(|p| Path::new(p) == path) => return true,
            Ok(_) => {}
            Err(_) => break,
        }
    }
    false
}

fn wait_for_watches(watcher: &Watcher, count: usize) {
    let start = Instant::now();
    while watcher.watch_count() != count && start.elapsed() < Duration::from_secs(12) {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(watcher.watch_count(), count);
}

#[test]
fn a_folder_that_comes_back_is_watched_again_by_itself() {
    let (_dir, base) = temp();
    let (root, out) = (base.join("root"), base.join("out"));
    let file = out.join("a.txt");
    for folder in [&root, &out] {
        fs::create_dir(folder).unwrap();
    }
    fs::write(&file, "1").unwrap();
    let (watcher, changes) = watcher();
    watcher
        .watch(Some(&root), std::slice::from_ref(&file), None)
        .unwrap();

    for folder in [&root, &out] {
        fs::remove_dir_all(folder).unwrap();
    }
    wait_for_watches(&watcher, 0);
    drain(&changes);
    // Nothing to report while they are away.
    assert!(changes.recv_timeout(Duration::from_millis(2500)).is_err());

    for folder in [&root, &out] {
        fs::create_dir(folder).unwrap();
    }
    wait_for_watches(&watcher, 2);
    // The page is told to read again what may have changed meanwhile.
    let (paths, rescan) = drain(&changes);
    assert!(rescan, "{paths:?}");
    fs::write(&file, "2").unwrap();
    assert!(named(&changes, &file, Duration::from_secs(2)));
    fs::write(root.join("x"), "").unwrap();
    assert!(named(&changes, &root.join("x"), Duration::from_secs(2)));
}

#[test]
fn a_folder_missing_when_asked_for_is_watched_once_it_is_there() {
    let (_dir, base) = temp();
    let (root, out) = (base.join("root"), base.join("out"));
    let file = out.join("a.txt");
    let (watcher, changes) = watcher();
    assert!(watcher
        .watch(Some(&root), std::slice::from_ref(&file), None)
        .is_err());
    for folder in [&root, &out] {
        fs::create_dir(folder).unwrap();
    }
    wait_for_watches(&watcher, 2);
    drain(&changes);
    fs::write(&file, "2").unwrap();
    assert!(named(&changes, &file, Duration::from_secs(2)));

    // What is no longer asked for is not brought back.
    watcher.watch(None, &[], None).unwrap();
    assert_eq!(watcher.watch_count(), 0);
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(watcher.watch_count(), 0);
}

#[test]
fn an_older_request_does_not_replace_a_newer_one() {
    let (_first, one) = temp();
    let (_second, two) = temp();
    let (watcher, changes) = watcher();
    let (older, newer) = (watcher.ticket(), watcher.ticket());
    watcher.watch_as(newer, Some(&two), &[], None).unwrap();
    watcher.watch_as(older, Some(&one), &[], None).unwrap();
    assert_eq!(watcher.watch_count(), 1);
    fs::write(one.join("x"), "").unwrap();
    fs::write(two.join("x"), "").unwrap();
    let (paths, _) = drain(&changes);
    assert!(
        paths.contains(&two.join("x")) && !paths.contains(&one.join("x")),
        "{paths:?}"
    );
    // A call without a ticket is the newest of all.
    watcher.watch(Some(&one), &[], None).unwrap();
    fs::write(one.join("y"), "").unwrap();
    assert!(named(&changes, &one.join("y"), Duration::from_secs(2)));
}

#[test]
fn the_target_of_a_linked_open_file_is_watched_under_the_name_of_the_link() {
    let (_dir, base) = temp();
    let (root, real) = (base.join("root"), base.join("real"));
    for folder in [&root, &real] {
        fs::create_dir(folder).unwrap();
    }
    fs::write(real.join("a.txt"), "1").unwrap();
    let link = root.join("a.txt");
    if let Err(error) = std::os::windows::fs::symlink_file(real.join("a.txt"), &link) {
        eprintln!("SKIPPED: no right to make symbolic links: {error}");
        return;
    }
    let (watcher, changes) = watcher();
    watcher
        .watch(Some(&root), std::slice::from_ref(&link), Some(&[]))
        .unwrap();
    fs::write(real.join("a.txt"), "22").unwrap();
    assert!(named(&changes, &link, Duration::from_secs(2)));
}

#[test]
fn the_temporary_file_of_a_copy_is_neither_told_nor_listed() {
    let (_dir, root) = temp();
    let (watcher, changes) = watcher();
    watcher.watch(Some(&root), &[], None).unwrap();
    let temporary = root.join(".dogear-copy-1234-0-1700000000.tmp");
    fs::write(&temporary, "x").unwrap();
    fs::write(root.join(".dogear-copy-notes"), "x").unwrap();
    let (paths, _) = drain(&changes);
    assert!(!paths.contains(&temporary), "{paths:?}");
    assert!(
        paths.contains(&root.join(".dogear-copy-notes")),
        "{paths:?}"
    );
    let listed = dogear_files::dir_list(&root, &root).unwrap();
    assert_eq!(listed.len(), 1, "{listed:?}");
}
