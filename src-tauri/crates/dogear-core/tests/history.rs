use std::fs::{self, File};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use dogear_core::{
    clear_history, end_history, keep_history_of, load_history, remove_history, save_history,
    HISTORY_DIR, HISTORY_MAX_BYTES,
};
use uuid::Uuid;

fn ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

#[test]
fn a_tab_keeps_its_text_and_the_time_its_session_ended() {
    let dir = tempfile::tempdir().unwrap();
    let tab = Uuid::new_v4();
    assert!(load_history(dir.path(), tab).unwrap().is_none());
    save_history(dir.path(), tab, "one".as_bytes()).unwrap();
    save_history(dir.path(), tab, "two".as_bytes()).unwrap();
    let file = dir.path().join(HISTORY_DIR).join(format!("{tab}.ans"));
    let before = SystemTime::now() - Duration::from_secs(3600);
    File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(before)
        .unwrap();
    let saved = load_history(dir.path(), tab).unwrap().unwrap();
    assert_eq!((saved.text.as_str(), saved.saved_at), ("two", ms(before)));
    end_history(dir.path(), tab).unwrap();
    assert!(load_history(dir.path(), tab).unwrap().unwrap().saved_at > ms(before) + 3_000_000);
    assert_eq!(fs::read_dir(file.parent().unwrap()).unwrap().count(), 1);
}

#[test]
fn a_file_beyond_the_limit_is_not_written() {
    let dir = tempfile::tempdir().unwrap();
    let tab = Uuid::new_v4();
    let text = vec![b'x'; HISTORY_MAX_BYTES + 1];
    assert!(save_history(dir.path(), tab, &text).is_err());
    assert!(load_history(dir.path(), tab).unwrap().is_none());
}

#[test]
fn closed_tabs_orphans_and_left_over_temp_files_are_removed() {
    let dir = tempfile::tempdir().unwrap();
    let [a, b, c] = [(); 3].map(|()| Uuid::new_v4());
    let names = || {
        let mut names: Vec<String> = fs::read_dir(dir.path().join(HISTORY_DIR))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    };
    // Nothing to remove before anything was saved.
    remove_history(dir.path(), a).unwrap();
    clear_history(dir.path()).unwrap();
    keep_history_of(dir.path(), &[]).unwrap();

    for tab in [a, b, c] {
        save_history(dir.path(), tab, b"text").unwrap();
    }
    let temp = |tab| {
        dir.path()
            .join(HISTORY_DIR)
            .join(format!("{tab}.ans.1.0.tmp"))
    };
    fs::write(temp(a), "half").unwrap();
    fs::write(temp(b), "half").unwrap();

    remove_history(dir.path(), a).unwrap();
    assert!(load_history(dir.path(), a).unwrap().is_none() && !temp(a).exists());

    keep_history_of(dir.path(), &[b]).unwrap();
    assert_eq!(names(), [format!("{b}.ans")]);

    clear_history(dir.path()).unwrap();
    assert!(names().is_empty());
}

/// Held as a scanner holds it: nobody else may open it meanwhile.
#[cfg(windows)]
#[test]
fn a_file_that_cannot_be_read_is_not_taken_for_a_missing_one() {
    use std::os::windows::fs::OpenOptionsExt;

    let dir = tempfile::tempdir().unwrap();
    let tab = Uuid::new_v4();
    save_history(dir.path(), tab, b"kept").unwrap();
    let file = dir.path().join("history").join(format!("{tab}.ans"));
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(file)
        .unwrap();
    assert!(load_history(dir.path(), tab).is_err());
    drop(held);
    assert_eq!(load_history(dir.path(), tab).unwrap().unwrap().text, "kept");
}
