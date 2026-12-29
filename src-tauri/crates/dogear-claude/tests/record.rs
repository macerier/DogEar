use dogear_claude::record::{self, SessionRecord};
use serde_json::{json, Value};

const TAB: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const A: &str = "11111111-1111-4111-8111-111111111111";
const B: &str = "22222222-2222-4222-8222-222222222222";

fn start(id: &str, source: &str) -> Value {
    json!({
        "session_id": id,
        "transcript_path": "C:\\t\\x.jsonl",
        "cwd": "C:\\work",
        "hook_event_name": "SessionStart",
        "source": source,
        "model": "some-model",
        "unknown_future_field": {"a": 1}
    })
}

fn end(id: &str, reason: &str) -> Value {
    json!({"session_id": id, "cwd": "C:\\work", "hook_event_name": "SessionEnd", "reason": reason})
}

#[test]
fn every_session_start_source_records_the_id() {
    for source in ["startup", "resume", "clear", "compact", "something-new"] {
        let next = record::next(&start(A, source), None, 42, None).unwrap();
        assert_eq!(next.session_id.as_deref(), Some(A));
        assert_eq!(next.source.as_deref(), Some(source));
        assert_eq!(next.transcript_path.as_deref(), Some("C:\\t\\x.jsonl"));
        assert_eq!(
            (next.version, next.at, next.event.as_str()),
            (1, 42, "SessionStart")
        );
        assert_eq!(next.cwd, "C:\\work");
    }
}

#[test]
fn exit_at_the_prompt_clears_only_the_same_id() {
    let current = record::next(&start(A, "startup"), None, 1, None).unwrap();
    let cleared = record::next(&end(A, "prompt_input_exit"), Some(&current), 2, None).unwrap();
    assert_eq!(cleared.session_id, None);
    assert_eq!(cleared.transcript_path, None);
    assert_eq!((cleared.event.as_str(), cleared.at), ("SessionEnd", 2));

    assert!(record::next(&end(B, "prompt_input_exit"), Some(&current), 2, None).is_none());
    assert!(record::next(&end(A, "prompt_input_exit"), None, 2, None).is_none());
    assert!(record::next(&end(A, "prompt_input_exit"), Some(&cleared), 3, None).is_none());
}

#[test]
fn other_end_reasons_change_nothing() {
    let current = record::next(&start(A, "startup"), None, 1, None).unwrap();
    for reason in ["other", "clear", "logout", ""] {
        assert!(record::next(&end(A, reason), Some(&current), 2, None).is_none());
    }
}

#[test]
fn bad_payloads_change_nothing() {
    for payload in [
        json!(null),
        json!([1]),
        json!({}),
        json!({"hook_event_name": "SessionStart"}),
        json!({"hook_event_name": "SessionStart", "session_id": "not-a-uuid"}),
        json!({"hook_event_name": "SessionStart", "session_id": 7}),
        json!({"hook_event_name": "Stop", "session_id": A}),
    ] {
        assert!(record::next(&payload, None, 1, None).is_none(), "{payload}");
    }
}

#[test]
fn round_trip_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(record::read(dir.path(), TAB), None);
    let value = record::next(&start(A, "startup"), None, 5, None).unwrap();
    record::write(dir.path(), TAB, &value).unwrap();
    assert_eq!(record::read(dir.path(), TAB), Some(value));
    let text =
        std::fs::read_to_string(dir.path().join("sessions").join(format!("{TAB}.json"))).unwrap();
    let json: Value = serde_json::from_str(&text).unwrap();
    for key in [
        "version",
        "sessionId",
        "transcriptPath",
        "cwd",
        "event",
        "source",
        "at",
    ] {
        assert!(json.get(key).is_some(), "{key}");
    }
    record::remove(dir.path(), TAB).unwrap();
    record::remove(dir.path(), TAB).unwrap();
    assert_eq!(record::read(dir.path(), TAB), None);
}

#[test]
fn a_tab_id_that_is_not_a_uuid_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let value = record::next(&start(A, "startup"), None, 5, None).unwrap();
    for tab in ["..\\..\\evil", "../evil", "", "abc"] {
        assert!(record::write(dir.path(), tab, &value).is_err());
        assert_eq!(record::read(dir.path(), tab), None);
    }
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn a_newer_or_broken_file_reads_as_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let path = record::path(dir.path(), TAB).unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    for text in [
        "",
        "{",
        r#"{"version":2,"cwd":"","event":"SessionStart","at":1}"#,
    ] {
        std::fs::write(&path, text).unwrap();
        assert_eq!(record::read(dir.path(), TAB), None::<SessionRecord>);
    }
}

#[test]
fn written_since_launch() {
    let value = record::next(&start(A, "resume"), None, 100, None).unwrap();
    assert!(value.written_since(100));
    assert!(!value.written_since(101));
}

#[test]
fn a_hook_that_was_held_up_does_not_undo_a_newer_event() {
    // `claude --resume A` started after `/exit`, before the end hook got to run.
    let newer = record::next(&start(A, "resume"), None, 5_000, None).unwrap();
    let late = end(A, "prompt_input_exit");
    assert_eq!(record::next(&late, Some(&newer), 4_000, None), None);
    assert_eq!(
        record::next(&start(B, "startup"), Some(&newer), 4_000, None),
        None
    );
    assert!(record::next(&late, Some(&newer), 5_000, None).is_some());
}

#[test]
fn a_clock_set_back_does_not_stop_the_recording() {
    let before = record::next(&start(A, "startup"), None, 3_600_000, None).unwrap();
    let after = record::next(&start(B, "clear"), Some(&before), 1_000, None).unwrap();
    assert_eq!(after.session_id.as_deref(), Some(B));
}

#[test]
fn writers_of_the_same_record_do_not_disturb_each_other() {
    let dir = tempfile::tempdir().unwrap();
    let record = record::next(&start(A, "startup"), None, 1, None).unwrap();
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for _ in 0..25 {
                    record::write(dir.path(), TAB, &record).unwrap();
                }
            });
        }
    });
    assert_eq!(record::read(dir.path(), TAB), Some(record));
}
