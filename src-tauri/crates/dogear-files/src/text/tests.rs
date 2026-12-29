use std::cell::RefCell;

use super::*;

type Hook = Box<dyn FnMut(&Step) -> Option<io::Result<()>>>;

thread_local! {
    static HOOK: RefCell<Option<Hook>> = RefCell::default();
}

pub(super) fn step(step: Step) -> Option<io::Result<()>> {
    HOOK.with_borrow_mut(|hook| hook.as_mut().and_then(|hook| hook(&step)))
}

fn hooked(hook: impl FnMut(&Step) -> Option<io::Result<()>> + 'static) {
    HOOK.set(Some(Box::new(hook)));
}

/// A file holding `old`, its folder and what a save expects of it.
fn old_file() -> (tempfile::TempDir, PathBuf, DiskStamp, TextFormat) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.txt");
    fs::write(&path, "old").unwrap();
    let Opened::Text(opened) = open(&path).unwrap() else {
        panic!("not text");
    };
    (dir, path, opened.stamp, opened.format)
}

fn names(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn a_write_made_while_the_temporary_file_is_written_is_not_lost() {
    let (dir, path, stamp, format) = old_file();
    let other = path.clone();
    hooked(move |step| {
        if matches!(step, Step::Written) {
            fs::write(&other, "theirs").unwrap();
        }
        None
    });
    let result = save(&path, "new", &format, Some(&stamp)).unwrap();
    assert_eq!(result, SaveResult::Changed);
    assert_eq!(fs::read(&path).unwrap(), b"theirs");
    assert_eq!(names(dir.path()), ["a.txt"]);
}

#[test]
fn writers_are_kept_out_between_the_comparison_and_the_replace() {
    let (dir, path, stamp, format) = old_file();
    let other = path.clone();
    let refused = std::rc::Rc::new(RefCell::new(None));
    let seen = refused.clone();
    hooked(move |step| {
        if matches!(step, Step::Compared) {
            let written = fs::write(&other, "theirs");
            *seen.borrow_mut() = Some(written.err().and_then(|e| e.raw_os_error()));
        }
        None
    });
    let result = save(&path, "new", &format, Some(&stamp)).unwrap();
    assert!(matches!(result, SaveResult::Saved { .. }), "{result:?}");
    assert_eq!(*refused.borrow(), Some(Some(32)));
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(names(dir.path()), ["a.txt"]);
}

#[test]
fn a_file_a_writer_holds_open_can_still_be_saved() {
    let (_dir, path, stamp, format) = old_file();
    let held = File::options().append(true).open(&path).unwrap();
    let result = save(&path, "new", &format, Some(&stamp)).unwrap();
    drop(held);
    assert!(matches!(result, SaveResult::Saved { .. }), "{result:?}");
    assert_eq!(fs::read(&path).unwrap(), b"new");
}

#[test]
fn a_file_renamed_over_the_target_after_the_comparison_is_put_back() {
    let (dir, path, stamp, format) = old_file();
    let (other, aside) = (path.clone(), dir.path().join("theirs.tmp"));
    let mut once = true;
    hooked(move |step| {
        if matches!(step, Step::Compared) && std::mem::take(&mut once) {
            fs::write(&aside, "theirs").unwrap();
            fs::rename(&aside, &other).unwrap();
        }
        None
    });
    let result = save(&path, "new", &format, Some(&stamp)).unwrap();
    assert_eq!(result, SaveResult::Changed);
    assert_eq!(fs::read(&path).unwrap(), b"theirs");
    assert_eq!(names(dir.path()), ["a.txt"]);
}

/// What a failing ReplaceFileW can leave behind.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Left {
    Untouched,
    TargetGone,
    TargetAside,
}

fn failing_replace(code: i32, left: Left, mut times: u32) {
    hooked(move |step| {
        let Step::Replace { target, backup, .. } = step else {
            return None;
        };
        if times == 0 {
            return None;
        }
        times -= 1;
        match (left, backup) {
            (Left::Untouched, _) => {}
            (Left::TargetAside, Some(backup)) => fs::rename(target, backup).unwrap(),
            _ => fs::remove_file(target).unwrap(),
        }
        Some(Err(io::Error::from_raw_os_error(code)))
    });
}

#[test]
fn no_failure_of_the_replace_leaves_neither_text_on_disk() {
    for code in [5, 1175, 1176, 1177, 1] {
        for left in [Left::Untouched, Left::TargetGone, Left::TargetAside] {
            for times in [1, u32::MAX] {
                let (dir, path, stamp, format) = old_file();
                failing_replace(code, left, times);
                let result = save(&path, "new", &format, Some(&stamp));
                let case = format!("{code} {left:?} {times}: {result:?}");
                let disk = fs::read_to_string(&path).expect(&case);
                match result {
                    Ok(SaveResult::Saved { .. }) => assert_eq!(disk, "new", "{case}"),
                    Ok(other) => panic!("{other:?}: {case}"),
                    Err(_) => assert_eq!(disk, "old", "{case}"),
                }
                assert_eq!(names(dir.path()), ["a.txt"], "{case}");
            }
        }
    }
}

#[test]
fn when_nothing_can_be_put_back_both_texts_are_kept_and_named() {
    let (dir, path, stamp, format) = old_file();
    hooked(|step| match step {
        Step::Replace { target, backup, .. } => {
            fs::rename(target, backup.expect("a backup name")).unwrap();
            Some(Err(io::Error::from_raw_os_error(1177)))
        }
        Step::PutBack => Some(Err(io::Error::from_raw_os_error(5))),
        _ => None,
    });
    let error = save(&path, "new", &format, Some(&stamp)).unwrap_err();
    assert!(matches!(error, FilesError::Stranded(_)), "{error:?}");
    let kept = names(dir.path());
    assert_eq!(kept.len(), 2, "{kept:?}");
    let mut texts = Vec::new();
    for name in &kept {
        assert!(name.starts_with(".dogear-kept-"), "{name}");
        assert!(error.to_string().contains(name.as_str()), "{error}");
        texts.push(fs::read_to_string(dir.path().join(name)).unwrap());
    }
    texts.sort();
    assert_eq!(texts, ["new", "old"]);
}

#[test]
fn leftovers_of_dead_processes_go_with_the_next_save() {
    let mut child = std::process::Command::new("cmd")
        .args(["/c", "exit"])
        .spawn()
        .unwrap();
    child.wait().unwrap();
    let dead = child.id();
    // Ours, so it lives: the parent of the tests would do as well.
    let live = std::process::id();
    let now = UNIX_EPOCH.elapsed().unwrap().as_secs();
    let old = now - 2 * 24 * 3600;
    let dir = tempfile::tempdir().unwrap();
    let gone = [
        format!(".dogear-save-{dead}-0-{old}.tmp"),
        format!(".dogear-copy-{dead}-0-{old}.tmp"),
    ];
    let kept = [
        format!(".dogear-save-{dead}-1-{old}.bak"),
        format!(".dogear-save-{dead}-2-{now}.tmp"),
        format!(".dogear-save-{live}-3-{old}.tmp"),
        format!(".dogear-kept-{dead}-4-{old}.bak"),
        format!(".dogear-save-{dead}-5-{old}.txt"),
        ".dogear-save-notes.tmp".to_string(),
        format!(".dogear-copy-{live}-6-{old}.tmp"),
        format!(".dogear-copy-{dead}-7-{now}.tmp"),
        format!(".dogear-copy-{dead}-8-{old}"),
        ".dogear-copy-notes.tmp".to_string(),
    ];
    for name in gone.iter().chain(&kept) {
        fs::write(dir.path().join(name), "x").unwrap();
    }
    // As a copy of a read-only file is.
    let copied = dir.path().join(&gone[1]);
    let mut permissions = fs::metadata(&copied).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&copied, permissions).unwrap();
    let path = dir.path().join("a.txt");
    let format = TextFormat {
        encoding: Encoding::Utf8,
        eol: Eol::Lf,
        odd_breaks: vec![],
    };
    save(&path, "a", &format, None).unwrap();
    let mut expected = kept.to_vec();
    expected.push("a.txt".into());
    expected.sort();
    assert_eq!(names(dir.path()), expected);
}

#[test]
fn a_save_that_expects_no_file_replaces_none() {
    let (dir, path, _, format) = old_file();
    let result = save(&path, "new", &format, None).unwrap();
    assert_eq!(result, SaveResult::Changed);
    assert_eq!(fs::read(&path).unwrap(), b"old");
    assert_eq!(names(dir.path()), ["a.txt"]);
}

#[test]
fn a_file_that_appears_while_a_new_one_is_saved_stays() {
    let (dir, path, _, format) = old_file();
    fs::remove_file(&path).unwrap();
    let other = path.clone();
    hooked(move |step| {
        if matches!(step, Step::Compared) {
            fs::write(&other, "theirs").unwrap();
        }
        None
    });
    let result = save(&path, "new", &format, None).unwrap();
    assert_eq!(result, SaveResult::Changed);
    assert_eq!(fs::read(&path).unwrap(), b"theirs");
    assert_eq!(names(dir.path()), ["a.txt"]);
}
