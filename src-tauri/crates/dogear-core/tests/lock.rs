use dogear_core::{LockError, StateLock};

#[test]
fn only_one_holder_per_folder() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("state");
    let lock = StateLock::acquire(&folder).unwrap();
    assert!(matches!(StateLock::acquire(&folder), Err(LockError::Held)));
    drop(lock);
    StateLock::acquire(&folder).unwrap();
}
