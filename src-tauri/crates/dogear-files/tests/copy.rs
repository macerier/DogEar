use std::fs;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use dogear_files::{copy_check, copy_into, CopyReport, OnConflict};

fn put(root: &Path, file: &str, text: &str) {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn read(root: &Path, file: &str) -> String {
    fs::read_to_string(root.join(file)).unwrap()
}

fn junction(link: &Path, target: &Path) {
    let made = Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        // `cmd` reads a forward slash as the start of a switch.
        .args([link, target].map(|p| p.components().collect::<PathBuf>()))
        .output()
        .unwrap();
    assert!(made.status.success());
}

/// Every file and folder below `root`.
fn all(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let entry = entry.unwrap();
            let relative = entry.path().strip_prefix(root).unwrap().to_owned();
            out.push(relative.to_string_lossy().replace('\\', "/"));
            if entry.file_type().unwrap().is_dir() {
                folders.push(entry.path());
            }
        }
    }
    out.sort();
    out
}

fn copy(sources: &[PathBuf], dir: &Path, choice: OnConflict) -> CopyReport {
    let written = AtomicUsize::new(0);
    // The user is asked about what the check finds.
    let stop = AtomicBool::new(false);
    let asked = copy_check(sources, dir, &stop).unwrap().conflicts;
    let report = copy_into(sources, dir, choice, &asked, &stop, &written).unwrap();
    let files: usize = report.sources.iter().map(|s| s.files).sum();
    assert_eq!(written.load(Ordering::Relaxed), files);
    report
}

/// The message of the only failure, after checking that the check refuses the same.
fn refused(source: PathBuf, dir: &Path) -> String {
    let check = copy_check(std::slice::from_ref(&source), dir, &AtomicBool::new(false)).unwrap();
    let report = copy(&[source], dir, OnConflict::Replace);
    let done = &report.sources[0];
    assert_eq!((done.files, done.failed.len()), (0, 1), "{done:?}");
    assert_eq!(check.refused, done.failed);
    done.failed[0].message.clone()
}

#[test]
fn files_and_folders_are_copied_whole_and_left_where_they_were() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "from/a.txt", "a");
    put(root, "from/tree/deep/b.txt", "b");
    fs::create_dir_all(root.join("from/tree/empty")).unwrap();
    fs::create_dir_all(root.join("to")).unwrap();

    let report = copy(
        &[root.join("from/a.txt"), root.join("from/tree")],
        &root.join("to"),
        OnConflict::Skip,
    );
    assert!(!report.cancelled);
    assert_eq!(report.sources[0].files, 1);
    assert_eq!(report.sources[1].files, 1);
    assert!(report.sources.iter().all(|s| s.failed.is_empty()));
    let copied = [
        "a.txt",
        "tree",
        "tree/deep",
        "tree/deep/b.txt",
        "tree/empty",
    ];
    assert_eq!(all(&root.join("to")), copied);
    assert_eq!(all(&root.join("from")), copied);
}

#[test]
fn conflicts_are_told_beforehand_and_follow_the_choice() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "from/a.txt", "new");
    put(root, "from/tree/b.txt", "new");
    put(root, "from/tree/c.txt", "new");
    put(root, "to/A.TXT", "old");
    put(root, "to/tree/b.txt", "old");
    let sources = [root.join("from/a.txt"), root.join("from/tree")];
    let to = root.join("to");

    let check = copy_check(&sources, &to, &AtomicBool::new(false)).unwrap();
    assert_eq!(check.conflicts.len(), 2, "{check:?}");
    assert_eq!(check.merged.len(), 1);
    assert!(check.refused.is_empty());
    assert_eq!(all(&to), ["A.TXT", "tree", "tree/b.txt"]);

    let report = copy(&sources, &to, OnConflict::Skip);
    assert_eq!(report.sources[0].skipped.len(), 1);
    assert_eq!(report.sources[1].skipped.len(), 1);
    assert_eq!(read(&to, "a.txt"), "old");
    assert_eq!(read(&to, "tree/b.txt"), "old");
    assert_eq!(read(&to, "tree/c.txt"), "new");

    let report = copy(&sources, &to, OnConflict::Replace);
    assert_eq!(report.sources[0].replaced.len(), 1);
    assert_eq!(report.sources[1].files, 2);
    assert_eq!(read(&to, "a.txt"), "new");
    assert_eq!(read(&to, "tree/b.txt"), "new");
    // No temporary file is left.
    assert_eq!(all(&to).len(), 4);
}

#[test]
fn nothing_is_copied_onto_or_into_itself() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "Long folder name/inner/f.txt", "f");
    let folder = root.join("Long folder name");

    assert!(refused(folder.join("inner/f.txt"), &folder.join("inner")).contains("onto itself"));
    assert!(refused(folder.clone(), root).contains("onto itself"));
    assert!(refused(folder.clone(), &folder).contains("into itself"));
    assert!(refused(folder.clone(), &folder.join("inner")).contains("into itself"));
    assert!(refused(folder.clone(), &root.join("LONG FOLDER NAME/INNER")).contains("into itself"));
    // Volumes may be without short names; then there is nothing to try.
    let short = root.join("LONGFO~1");
    if short.is_dir() {
        assert!(refused(folder.clone(), &short.join("inner")).contains("into itself"));
    }
    junction(&root.join("door"), &folder.join("inner"));
    assert!(refused(folder.clone(), &root.join("door")).contains("into itself"));
    assert!(refused(root.join("door/f.txt"), &folder.join("inner")).contains("onto itself"));

    fs::hard_link(folder.join("inner/f.txt"), root.join("f.txt")).unwrap();
    assert!(refused(folder.join("inner/f.txt"), root).contains("onto itself"));
    assert_eq!(read(&folder, "inner/f.txt"), "f");
    assert_eq!(all(&folder), ["inner", "inner/f.txt"]);
}

#[test]
fn a_folder_that_holds_a_source_is_not_written_over() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "a/a/a", "inner");
    put(root, "a/a/x", "x");
    assert!(refused(root.join("a/a"), root).contains("holds what is being copied"));
    assert_eq!(all(&root.join("a")), ["a", "a/a", "a/x"]);

    put(root, "other/a/a/a", "other");
    let report = copy(
        &[root.join("other/a"), root.join("a/a/x")],
        root,
        OnConflict::Replace,
    );
    assert_eq!(report.sources[0].failed.len(), 1);
    assert_eq!(read(root, "a/a/a"), "inner");
}

#[test]
fn a_file_and_a_folder_never_replace_each_other() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "from/x", "file");
    put(root, "from/y/in", "in");
    put(root, "to/x/kept", "kept");
    put(root, "to/y", "kept");
    let to = root.join("to");
    assert!(refused(root.join("from/x"), &to).contains("replace each other"));
    assert!(refused(root.join("from/y"), &to).contains("replace each other"));
    assert_eq!(all(&to), ["x", "x/kept", "y"]);
}

#[test]
fn links_are_left_out_and_never_written_through() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "from/tree/f", "f");
    put(root, "from/tree/sub/g", "new");
    put(root, "elsewhere/g", "outside");
    fs::create_dir_all(root.join("to/tree")).unwrap();
    junction(&root.join("from/tree/loop"), &root.join("from"));
    junction(&root.join("to/tree/sub"), &root.join("elsewhere"));

    let report = copy(
        &[root.join("from/tree")],
        &root.join("to"),
        OnConflict::Replace,
    );
    let done = &report.sources[0];
    assert_eq!(done.files, 1);
    assert_eq!(done.links.len(), 1);
    assert!(done.failed[0].message.contains("is a link there"));
    assert_eq!(read(root, "elsewhere/g"), "outside");

    let report = copy(
        &[root.join("from/tree/loop")],
        &root.join("to"),
        OnConflict::Replace,
    );
    assert_eq!(
        (report.sources[0].files, report.sources[0].links.len()),
        (0, 1)
    );
    assert!(!root.join("to/loop").exists());
}

#[test]
fn a_replacement_that_fails_keeps_the_old_file_and_the_others_go_on() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for name in ["locked", "readonly", "unreadable", "fine"] {
        put(root, &format!("from/{name}"), "new");
        put(root, &format!("to/{name}"), "old");
    }
    let to = root.join("to");
    // Shared for reading only, so it cannot be renamed over.
    let held = fs::File::options()
        .read(true)
        .share_mode(1)
        .open(to.join("locked"))
        .unwrap();
    let mut permissions = fs::metadata(to.join("readonly")).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(to.join("readonly"), permissions.clone()).unwrap();
    let closed = fs::File::options()
        .read(true)
        .share_mode(0)
        .open(root.join("from/unreadable"))
        .unwrap();

    let mut sources: Vec<_> = ["locked", "readonly", "unreadable", "missing", "fine"]
        .iter()
        .map(|name| root.join("from").join(name))
        .collect();
    sources.push(root.join("from/fine."));
    let report = copy(&sources, &to, OnConflict::Replace);
    drop((held, closed));

    let failed: Vec<_> = report.sources.iter().map(|s| s.failed.len()).collect();
    assert_eq!(failed, [1, 1, 1, 1, 0, 1], "{report:?}");
    assert_eq!(report.sources[1].failed[0].message, "the file is read-only");
    for name in ["locked", "readonly", "unreadable"] {
        assert_eq!(read(&to, name), "old", "{name}");
    }
    assert_eq!(read(&to, "fine"), "new");
    assert_eq!(all(&to).len(), 4);
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(to.join("readonly"), permissions).unwrap();
}

#[test]
fn two_sources_of_one_name_do_not_overwrite_each_other() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "one/f", "1");
    put(root, "two/F", "2");
    fs::create_dir_all(root.join("to")).unwrap();
    let report = copy(
        &[root.join("one/f"), root.join("two/F")],
        &root.join("to"),
        OnConflict::Replace,
    );
    assert_eq!(report.sources[1].failed.len(), 1);
    assert_eq!(read(root, "to/f"), "1");
}

#[test]
fn a_cancelled_copy_writes_nothing_more_and_a_bad_folder_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "from/f", "f");
    fs::create_dir_all(root.join("to")).unwrap();
    let stop = AtomicBool::new(true);
    let sources = [root.join("from")];
    let report = copy_into(
        &sources,
        &root.join("to"),
        OnConflict::Replace,
        &[],
        &stop,
        &AtomicUsize::new(0),
    )
    .unwrap();
    assert!(report.cancelled && report.sources.is_empty());
    assert!(
        copy_check(&sources, &root.join("to"), &stop)
            .unwrap()
            .cancelled
    );
    assert!(all(&root.join("to")).is_empty());

    let go = AtomicBool::new(false);
    for bad in ["nowhere", "from/f", "to."] {
        assert!(copy_check(&sources, &root.join(bad), &go).is_err(), "{bad}");
    }
}

#[test]
fn a_file_that_appears_after_the_check_is_not_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "from/t/asked", "new");
    put(root, "from/t/sub/b", "new");
    put(root, "to/t/asked", "old");
    put(root, "to/t/sub/other", "old");
    let sources = [root.join("from/t")];
    let stop = AtomicBool::new(false);
    for choice in [OnConflict::Replace, OnConflict::Skip] {
        put(root, "to/t/asked", "old");
        let _ = fs::remove_file(root.join("to/t/sub/b"));
        let check = copy_check(&sources, &root.join("to"), &stop).unwrap();
        assert_eq!(check.conflicts.len(), 1);
        put(root, "to/t/sub/b", "came meanwhile");
        let written = AtomicUsize::new(0);
        let to = root.join("to");
        let report = copy_into(&sources, &to, choice, &check.conflicts, &stop, &written).unwrap();
        let done = &report.sources[0];
        assert_eq!(read(root, "to/t/sub/b"), "came meanwhile", "{choice:?}");
        assert_eq!(done.failed.len(), 1, "{done:?}");
        assert!(done.failed[0].path.ends_with("b"));
        assert_eq!(done.failed[0].message, "\"b\" already exists");
        let asked = if choice == OnConflict::Replace {
            "new"
        } else {
            "old"
        };
        assert_eq!(read(root, "to/t/asked"), asked);
    }
}

#[test]
fn a_short_name_does_not_reach_the_file_behind_it() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "to/long file name.txt", "old");
    // Not every volume keeps short names.
    if !root.join("to/LONGFI~1.TXT").exists() {
        return;
    }
    put(root, "from/LONGFI~1.TXT", "new");
    let source = root.join("from/LONGFI~1.TXT");
    let message = refused(source, &root.join("to"));
    assert!(message.contains("long file name.txt"), "{message}");
    assert_eq!(read(root, "to/long file name.txt"), "old");
}
