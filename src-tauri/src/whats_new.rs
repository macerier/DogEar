//! Which version ran last, so that an update can be mentioned once.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use dogear_core::{write_atomic, RetryPolicy};

use crate::update::parse_version;

pub const FILE: &str = "last-version";

/// Records `current` and says whether to tell that the application was updated. `used_before`:
/// the folder already held a saved state, which stands for a version that did not write the file.
/// Nothing is told unless it could be recorded, so that it is never told twice.
pub fn note_due(folder: &Path, current: &str, used_before: bool) -> bool {
    let file = folder.join(FILE);
    let due = match fs::read_to_string(&file) {
        Ok(last) if last.trim() == current => return false,
        Ok(last) => matches!(
            (parse_version(last.trim()), parse_version(current)),
            (Some(last), Some(current)) if last < current
        ),
        Err(error) => error.kind() == ErrorKind::NotFound && used_before,
    };
    write_atomic(&file, current.as_bytes(), &RetryPolicy::default()).is_ok() && due
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recorded(folder: &Path) -> String {
        fs::read_to_string(folder.join(FILE)).unwrap()
    }

    #[test]
    fn a_new_installation_says_nothing() {
        let folder = tempfile::tempdir().unwrap();
        assert!(!note_due(folder.path(), "0.1.2", false));
        assert_eq!(recorded(folder.path()), "0.1.2");
        assert!(!note_due(folder.path(), "0.1.2", true));
    }

    #[test]
    fn an_update_is_told_once() {
        let folder = tempfile::tempdir().unwrap();
        // From a version that did not write the file.
        assert!(note_due(folder.path(), "0.1.2", true));
        assert!(!note_due(folder.path(), "0.1.2", true));
        // As numbers.
        fs::write(folder.path().join(FILE), "0.1.9\r\n").unwrap();
        assert!(note_due(folder.path(), "0.1.10", true));
        assert!(!note_due(folder.path(), "0.1.10", true));
    }

    #[test]
    fn an_older_version_than_the_last_says_nothing_and_is_recorded() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join(FILE), "0.2.0").unwrap();
        assert!(!note_due(folder.path(), "0.1.2", true));
        assert_eq!(recorded(folder.path()), "0.1.2");
    }

    #[test]
    fn a_damaged_file_says_nothing_and_is_replaced() {
        for damaged in [&b""[..], b"soon", b"\xff\xfe\0"] {
            let folder = tempfile::tempdir().unwrap();
            fs::write(folder.path().join(FILE), damaged).unwrap();
            assert!(!note_due(folder.path(), "0.1.2", true), "{damaged:?}");
            assert_eq!(recorded(folder.path()), "0.1.2");
        }
    }

    #[test]
    fn what_can_not_be_recorded_is_not_told() {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join(FILE)).unwrap();
        assert!(!note_due(folder.path(), "0.1.2", true));

        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join(FILE);
        fs::write(&file, "0.1.1").unwrap();
        let mut permissions = fs::metadata(&file).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&file, permissions.clone()).unwrap();
        assert!(!note_due(folder.path(), "0.1.2", true));
        assert_eq!(recorded(folder.path()), "0.1.1");
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        fs::set_permissions(&file, permissions).unwrap();
    }
}
