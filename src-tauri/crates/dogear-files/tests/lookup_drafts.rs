use std::fs;
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use dogear_files::{
    draft_delete, draft_load, draft_read, draft_save, drafts_prune, paths_resolve, DraftRead,
};
use dogear_files::{Draft, Encoding, EntryKind, Eol, TextFormat};

fn resolve(cwd: &Path, candidate: &str) -> Option<(String, EntryKind)> {
    paths_resolve(cwd.to_str().unwrap(), &[candidate.to_string()])
        .remove(0)
        .map(|r| (r.path, r.kind))
}

#[test]
fn every_form_of_a_path_gives_the_path_as_written_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root = root.to_str().unwrap().strip_prefix(r"\\?\").unwrap();
    let root = Path::new(root);
    fs::create_dir(root.join("Sub")).unwrap();
    fs::write(root.join("Sub").join("File.TXT"), "").unwrap();
    let file = root.join("Sub\\File.TXT").to_str().unwrap().to_string();
    let found = Some((file.clone(), EntryKind::File));

    let forward = file.replace('\\', "/").to_lowercase();
    let git_bash = format!("/{}{}", forward[..1].to_lowercase(), &forward[2..]);
    for candidate in [
        "sub/file.txt",
        ".\\SUB\\file.txt",
        "sub/../sub/file.txt",
        &forward,
        &git_bash,
    ] {
        assert_eq!(resolve(root, candidate), found, "{candidate}");
    }
    let folder = root.join("Sub").to_str().unwrap().to_string();
    assert_eq!(resolve(root, "sub/"), Some((folder, EntryKind::Dir)));
    assert_eq!(resolve(root, "none.txt"), None);

    let home = std::env::var("USERPROFILE").unwrap();
    let at_home = resolve(root, "~/").unwrap();
    assert_eq!(at_home.0.to_lowercase(), home.to_lowercase());
}

#[test]
fn network_device_and_odd_paths_are_not_looked_at() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("a"), "").unwrap();
    let local = dir.path().join("a");
    let local = local.to_str().unwrap();
    for candidate in [
        r"\\server\share\x",
        "//server/share/x",
        &format!(r"\\?\{local}"),
        &format!(r"\\.\{local}"),
        r"\??\C:\Windows",
        "nul",
        "CON",
        "sub/com1.txt",
        "a.",
        "a ",
        "a:stream",
        "C:a",
        "a*",
        "",
        "/etc/passwd",
    ] {
        assert_eq!(resolve(dir.path(), candidate), None, "{candidate:?}");
    }
    assert_eq!(resolve(Path::new(r"\\server\share"), "x"), None);
}

#[test]
fn a_link_is_followed_only_to_a_local_target() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("real")).unwrap();
    fs::write(dir.path().join("real").join("f"), "").unwrap();
    let made = Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .args([&dir.path().join("link"), &dir.path().join("real")])
        .output()
        .unwrap();
    assert!(made.status.success());
    let (path, kind) = resolve(dir.path(), "LINK/f").unwrap();
    assert!(path.ends_with("\\link\\f"), "{path}");
    assert_eq!(kind, EntryKind::File);

    // A link to a share: refused without contacting it.
    if std::os::windows::fs::symlink_dir(r"\\server.invalid\share", dir.path().join("net")).is_ok()
    {
        assert_eq!(resolve(dir.path(), "net/x"), None);
        assert_eq!(resolve(dir.path(), "net"), None);
    }
}

fn draft() -> Draft {
    Draft {
        path: r"C:\p\a.txt".into(),
        text: "unsaved\n".into(),
        format: TextFormat {
            encoding: Encoding::Utf8,
            eol: Eol::Crlf,
            odd_breaks: vec![(0, Eol::Lf)],
        },
        base: None,
    }
}

const TAB: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

#[test]
fn a_draft_is_saved_loaded_and_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("drafts");
    assert_eq!(draft_load(&folder, TAB).unwrap(), None);
    draft_delete(&folder, TAB).unwrap();
    draft_save(&folder, TAB, &draft()).unwrap();
    assert_eq!(draft_load(&folder, TAB).unwrap(), Some(draft()));
    let json: serde_json::Value =
        serde_json::from_slice(&fs::read(folder.join(format!("{TAB}.json"))).unwrap()).unwrap();
    assert!(json["base"].is_null() && json.get("base").is_some());
    draft_delete(&folder, TAB).unwrap();
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
}

#[test]
fn a_tab_id_that_is_not_a_uuid_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    for id in [
        "",
        "..\\x",
        "a/b",
        "0f8fad5bd9cb469fa16570867728950e",
        "nul",
    ] {
        assert!(draft_save(dir.path(), id, &draft()).is_err(), "{id}");
        assert!(draft_load(dir.path(), id).is_err(), "{id}");
        assert!(draft_delete(dir.path(), id).is_err(), "{id}");
    }
}

#[test]
fn a_corrupt_draft_is_moved_aside() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(format!("{TAB}.json"));
    fs::write(&file, "{ not json").unwrap();
    let DraftRead::SetAside(aside) = draft_read(dir.path(), TAB).unwrap() else {
        panic!("not set aside");
    };
    assert!(!file.exists());
    assert_eq!(fs::read(aside).unwrap(), b"{ not json");
    assert_eq!(draft_load(dir.path(), TAB).unwrap(), None);
}

/// Opens `file` so that nobody else can, and lets go after `time`.
fn hold_for(file: &Path, time: Duration) -> std::thread::JoinHandle<()> {
    let held = fs::File::options()
        .read(true)
        .share_mode(0)
        .open(file)
        .unwrap();
    std::thread::spawn(move || {
        std::thread::sleep(time);
        drop(held);
    })
}

#[test]
fn a_draft_held_for_a_moment_is_read_and_replaced() {
    let dir = tempfile::tempdir().unwrap();
    draft_save(dir.path(), TAB, &draft()).unwrap();
    let file = dir.path().join(format!("{TAB}.json"));

    let held = hold_for(&file, Duration::from_millis(100));
    assert_eq!(draft_load(dir.path(), TAB).unwrap(), Some(draft()));
    held.join().unwrap();

    let held = hold_for(&file, Duration::from_millis(100));
    draft_save(dir.path(), TAB, &draft()).unwrap();
    held.join().unwrap();
}

#[test]
fn a_draft_held_on_is_an_error_and_not_no_draft() {
    let dir = tempfile::tempdir().unwrap();
    draft_save(dir.path(), TAB, &draft()).unwrap();
    let file = dir.path().join(format!("{TAB}.json"));
    let held = fs::File::options()
        .read(true)
        .share_mode(0)
        .open(&file)
        .unwrap();
    assert!(draft_load(dir.path(), TAB).is_err());
    assert!(draft_save(dir.path(), TAB, &draft()).is_err());
    drop(held);
    assert_eq!(draft_load(dir.path(), TAB).unwrap(), Some(draft()));
}

fn tab(n: usize) -> String {
    format!("00000000-0000-0000-0000-{n:012}")
}

fn names(folder: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn drafts_of_no_tab_are_moved_aside() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("drafts");
    drafts_prune(&folder, &[]).unwrap();
    draft_save(&folder, TAB, &draft()).unwrap();
    draft_save(&folder, &tab(1), &draft()).unwrap();
    fs::write(folder.join("notes.json"), "").unwrap();
    drafts_prune(&folder, &[TAB.to_uppercase(), "not a tab".into()]).unwrap();

    assert_eq!(
        names(&folder),
        [format!("{TAB}.json"), "notes.json".into(), "orphans".into()]
    );
    let aside = names(&folder.join("orphans"));
    assert_eq!(aside.len(), 1);
    assert!(aside[0].starts_with(&tab(1)), "{aside:?}");
    assert_eq!(draft_load(&folder, &tab(1)).unwrap(), None);
}

#[test]
fn drafts_moved_aside_are_dropped_by_age_and_by_count() {
    let dir = tempfile::tempdir().unwrap();
    let aside = dir.path().join("orphans");
    fs::create_dir(&aside).unwrap();
    let now = std::time::UNIX_EPOCH.elapsed().unwrap().as_secs();
    let month = 30 * 24 * 3600;
    let old = format!("{}.{}.json", tab(0), now - month - 60);
    fs::write(aside.join(&old), "x").unwrap();
    fs::write(aside.join("notes.txt"), "x").unwrap();
    for n in 1..=55 {
        let name = format!("{}.{}.json", tab(n), now - 1000 + n as u64);
        fs::write(aside.join(name), "x").unwrap();
    }
    drafts_prune(dir.path(), &[]).unwrap();
    let left = names(&aside);
    // The newest 50 and the file that is not ours.
    assert_eq!(left.len(), 51, "{left:?}");
    assert!(!left.contains(&old));
    assert!(left.iter().all(|n| !n.starts_with(&tab(5))));
    assert!(left.iter().any(|n| n.starts_with(&tab(6))));
}
