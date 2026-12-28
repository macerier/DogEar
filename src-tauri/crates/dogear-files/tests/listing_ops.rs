use std::fs;
use std::path::Path;
use std::process::Command;

use dogear_files::{create, dir_list, rename, EntryKind};

fn put(root: &Path, file: &str, text: &str) {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// `name`, `name/` for folders, `!` after what is ignored.
fn listed(root: &Path, dir: &str) -> Vec<String> {
    dir_list(root, &root.join(dir))
        .unwrap()
        .into_iter()
        .map(|e| {
            let folder = if e.kind == EntryKind::Dir { "/" } else { "" };
            let ignored = if e.ignored { "!" } else { "" };
            format!("{}{folder}{ignored}", e.name)
        })
        .collect()
}

fn junction(link: &Path, target: &Path) {
    let made = Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .args([link, target])
        .output()
        .unwrap();
    assert!(made.status.success());
}

#[test]
fn folders_come_first_in_natural_order_without_case() {
    let dir = tempfile::tempdir().unwrap();
    for file in ["b10.txt", "B2.txt", "a.txt", "Z/x", "c/x", "a007", "a8"] {
        put(dir.path(), file, "");
    }
    assert_eq!(
        listed(dir.path(), ""),
        ["c/", "Z/", "a.txt", "a007", "a8", "B2.txt", "b10.txt"]
    );
    let entry = &dir_list(dir.path(), dir.path()).unwrap()[0];
    assert_eq!(entry.path, dir.path().join("c").to_str().unwrap());
    let json = serde_json::to_value(entry).unwrap();
    assert_eq!(json["kind"], "dir");
}

#[test]
fn ignore_rules_of_the_whole_repository_apply_below_its_root() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path();
    put(repo, ".git/info/exclude", "secret\n");
    put(repo, ".gitignore", "*.log\nbuild/\n");
    put(repo, "app/.gitignore", "!keep.log\n/local\n");
    for file in [
        "app/keep.log",
        "app/other.log",
        "app/local",
        "app/secret",
        "app/build/keep.log",
        "app/sub/local",
        "app/main.rs",
    ] {
        put(repo, file, "");
    }
    // The project is a folder below the root of the repository.
    let app = repo.join("app");
    assert_eq!(
        listed(&app, ""),
        [
            "build/!",
            "sub/",
            ".gitignore",
            "keep.log",
            "local!",
            "main.rs",
            "other.log!",
            "secret!"
        ]
    );
    assert_eq!(listed(&app, "build"), ["keep.log!"]);
    assert_eq!(listed(&app, "sub"), ["local"]);
    assert_eq!(listed(repo, ""), [".git/!", "app/", ".gitignore"]);
}

#[test]
fn a_nested_repository_has_its_own_rules() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), ".gitignore", "*.txt\n");
    put(dir.path(), "inner/.git/info/exclude", "no\n");
    put(dir.path(), "inner/a.txt", "");
    put(dir.path(), "inner/no", "");
    assert_eq!(listed(dir.path(), "inner"), [".git/!", "a.txt", "no!"]);
}

#[test]
fn outside_a_repository_gitignore_still_counts() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), ".gitignore", "node_modules\n");
    put(dir.path(), "node_modules/x", "");
    assert_eq!(listed(dir.path(), ""), ["node_modules/!", ".gitignore"]);
}

#[test]
fn a_junction_loop_is_listed_one_folder_at_a_time() {
    let dir = tempfile::tempdir().unwrap();
    junction(&dir.path().join("loop"), dir.path());
    assert_eq!(listed(dir.path(), ""), ["loop/"]);
    assert_eq!(listed(dir.path(), "loop/loop"), ["loop/"]);
}

#[test]
fn an_unreadable_folder_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    assert!(dir_list(dir.path(), &dir.path().join("none")).is_err());

    let closed = dir.path().join("closed");
    fs::create_dir(&closed).unwrap();
    let icacls = |args: &[&str]| {
        let mut command = Command::new("icacls");
        assert!(command
            .arg(&closed)
            .args(args)
            .output()
            .unwrap()
            .status
            .success());
    };
    icacls(&["/deny", "*S-1-1-0:(RD)"]);
    let result = dir_list(dir.path(), &closed);
    icacls(&["/remove:d", "*S-1-1-0"]);
    assert!(!result.unwrap_err().to_string().is_empty());
}

#[test]
fn create_makes_folders_and_never_replaces() {
    let dir = tempfile::tempdir().unwrap();
    // The folder may be given by a short name (`RUNNER~1`); the answer is as written on disk.
    let real = dir.path().canonicalize().unwrap();
    let real = real.to_str().unwrap().strip_prefix(r"\\?\").unwrap();
    let made = create(dir.path(), "a/b\\c.txt").unwrap();
    assert_eq!(made, format!("{real}\\a\\b\\c.txt"));
    assert_eq!(fs::read(&made).unwrap(), b"");
    fs::write(&made, "x").unwrap();
    assert!(create(dir.path(), "a/b/c.txt").is_err());
    let folder = create(dir.path(), "a/b").unwrap_err();
    assert!(folder.to_string().contains("already exists"), "{folder}");
    assert_eq!(fs::read(&made).unwrap(), b"x");
}

#[test]
fn create_refuses_names_that_windows_would_change_or_that_leave_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    for name in [
        "", "/a", "\\a", "C:\\a", "C:a", "..", "a/../b", ".", "a/", "a//b", "nul", "Con.txt",
        "a/com1", "LPT9.a.b", "aux .x", "a<b", "a>b", "a:b", "a\"b", "a|b", "a?b", "a*b", "a\tb",
        "dot.", "space ", "dir./a",
    ] {
        assert!(create(dir.path(), name).is_err(), "{name:?}");
    }
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn rename_changes_case_and_never_overwrites() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "a.txt", "a");
    put(dir.path(), "b.txt", "b");
    let a = dir.path().join("a.txt");

    let renamed = rename(&a, "A.TXT").unwrap();
    assert!(renamed.ends_with("\\A.TXT"));
    assert_eq!(listed(dir.path(), ""), ["A.TXT", "b.txt"]);

    assert!(rename(&a, "b.txt").is_err());
    assert!(rename(&a, "B.TXT").is_err());
    assert!(rename(&a, "x/y").is_err());
    assert!(rename(&a, "nul").is_err());
    assert_eq!(fs::read(dir.path().join("b.txt")).unwrap(), b"b");

    put(dir.path(), "folder/in", "");
    rename(&dir.path().join("folder"), "Folder2").unwrap();
    assert!(dir.path().join("Folder2/in").exists());
}

#[test]
fn a_root_ignored_from_above_is_not_ignored_itself() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), ".git/info/exclude", "");
    put(dir.path(), ".gitignore", "/out/\n*.log\n");
    put(dir.path(), "out/app/x.log", "");
    put(dir.path(), "out/app/sub/a.rs", "");
    let root = dir.path().join("out").join("app");
    assert_eq!(listed(&root, ""), ["sub/", "x.log!"]);
    assert_eq!(listed(&root, "sub"), ["a.rs"]);

    let go = std::sync::atomic::AtomicBool::new(false);
    let index = dogear_files::QuickIndex::build(&root, 10, &go)
        .unwrap()
        .unwrap();
    let found: Vec<_> = index
        .query("", 10)
        .into_iter()
        .map(|m| m.relative)
        .collect();
    assert_eq!(found, ["sub/a.rs"]);
}

#[test]
fn a_drive_letter_alone_means_its_root() {
    let drive = std::env::var("SystemDrive").unwrap();
    let entries = dir_list(Path::new(&drive), Path::new(&drive)).unwrap();
    let root = format!("{drive}\\");
    assert!(!entries.is_empty());
    for entry in entries {
        assert_eq!(entry.path, format!("{root}{}", entry.name));
    }
}
