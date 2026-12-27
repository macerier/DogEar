//! What the end of a transcript says about Claude Code's queue. The lines are those of
//! Claude Code 2.1.358, cut to the fields that matter, with invented text.

use std::fs;

use dogear_claude::transcripts::queue_was_empty;

/// `2026-12-27T10:00:00.000Z`; the times below are seconds after it.
const T0: u64 = 1_798_365_600_000;

fn ms(seconds: f64) -> u64 {
    T0 + (seconds * 1000.0).round() as u64
}

fn iso(seconds: f64) -> String {
    let millis = (seconds * 1000.0).round() as u64;
    format!(
        "2026-12-27T10:00:{:02}.{:03}Z",
        millis / 1000,
        millis % 1000
    )
}

fn operation(at: f64, name: &str) -> String {
    let at = iso(at);
    let more = match name {
        "enqueue" | "popAll" => r#","content":"invented""#,
        "remove" => r#","content":"invented","reason":"absorbed_mid_turn""#,
        _ => "",
    };
    format!(
        r#"{{"type":"queue-operation","operation":"{name}","timestamp":"{at}","sessionId":"s"{more}}}"#
    )
}

fn user(at: f64, content: &str) -> String {
    let at = iso(at);
    format!(
        r#"{{"type":"user","isSidechain":false,"message":{{"role":"user","content":{content}}},"timestamp":"{at}"}}"#
    )
}

fn said(at: f64) -> String {
    let at = iso(at);
    format!(
        r#"{{"type":"assistant","isSidechain":false,"message":{{"role":"assistant","content":[{{"type":"text","text":"invented"}}],"stop_reason":"end_turn"}},"timestamp":"{at}"}}"#
    )
}

fn summary(at: f64, errors: &str) -> String {
    let at = iso(at);
    format!(
        r#"{{"type":"system","subtype":"stop_hook_summary","isSidechain":false,"hookCount":1,"hookErrors":{errors},"preventedContinuation":false,"stopReason":"","timestamp":"{at}"}}"#
    )
}

fn interrupted(at: f64) -> String {
    user(
        at,
        r#"[{"type":"text","text":"[Request interrupted by user]"}]"#,
    )
}

/// Lines that carry no time, written among the others.
const NOTES: &str = r#"{"type":"last-prompt","lastPrompt":"invented","sessionId":"s"}"#;

struct Turn {
    queued: (f64, f64),
    end: f64,
    interrupted: bool,
}

/// A message sent at 1.0, the turn over at 11.7.
const STOPPED: Turn = Turn {
    queued: (1.0, 1.0),
    end: 11.7,
    interrupted: false,
};

fn empty(turn: &Turn, lines: &[String]) -> bool {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("t.jsonl");
    fs::write(&file, lines.join("\n") + "\n").unwrap();
    let queued = (ms(turn.queued.0), ms(turn.queued.1));
    queue_was_empty(&file, queued, ms(turn.end), turn.interrupted)
}

/// The message taken into the running turn.
fn merged() -> Vec<String> {
    vec![
        user(0.0, r#""invented""#),
        operation(1.01, "enqueue"),
        operation(1.02, "dequeue"),
        user(1.03, r#""invented""#),
        said(11.69),
        summary(11.71, "[]"),
        NOTES.into(),
    ]
}

#[test]
fn a_message_taken_into_the_turn_left_the_queue_empty() {
    assert!(empty(&STOPPED, &merged()));

    let two = Turn {
        queued: (1.0, 2.0),
        ..STOPPED
    };
    let mut lines = merged();
    lines.insert(4, operation(2.0, "enqueue"));
    lines.insert(5, operation(2.0, "remove"));
    assert!(empty(&two, &lines));

    // Taken back into the input box with the Up arrow.
    let removed = [
        operation(1.0, "enqueue"),
        operation(2.0, "popAll"),
        said(11.69),
        summary(11.7, "[]"),
    ];
    assert!(empty(&STOPPED, &removed));

    // Taken in, then Esc.
    let esc = Turn {
        interrupted: true,
        ..STOPPED
    };
    let mut lines = merged();
    lines.truncate(4);
    lines.push(interrupted(11.68));
    assert!(empty(&esc, &lines));
}

/// A message from another session waits for a tool to end, and its hook runs only when
/// the turn takes it: long after the `enqueue`, with the `remove`.
#[test]
fn a_message_told_when_the_turn_takes_it_left_the_queue_empty() {
    let taken = Turn {
        queued: (6.0, 6.0),
        ..STOPPED
    };
    let lines = [
        user(0.0, r#""invented""#),
        operation(4.51, "enqueue"),
        operation(6.006, "remove"),
        said(11.69),
        summary(11.87, "[]"),
    ];
    assert!(empty(&taken, &lines));
    assert!(!empty(&taken, &lines[..4]), "the end is not written");

    // A typed one before it.
    let both = Turn {
        queued: (1.0, 6.0),
        ..STOPPED
    };
    let mut typed = lines.to_vec();
    typed.insert(1, operation(1.01, "enqueue"));
    assert!(!empty(&both, &typed), "the typed one still waits");
    typed.insert(3, operation(6.006, "remove"));
    assert!(empty(&both, &typed));

    // One typed just after it was taken, which runs after the turn.
    let after = Turn {
        queued: (6.0, 6.5),
        ..STOPPED
    };
    let mut typed = lines.to_vec();
    typed.insert(3, operation(6.51, "enqueue"));
    assert!(!empty(&after, &typed));
    typed.insert(5, operation(11.71, "dequeue"));
    assert!(!empty(&after, &typed));
}

#[test]
fn a_message_that_waited_or_still_waits_did_not() {
    // Taken out right after the turn, to run on its own.
    let queued = [
        operation(1.0, "enqueue"),
        said(11.69),
        operation(11.71, "dequeue"),
        summary(11.71, "[]"),
        user(11.73, r#""invented""#),
    ];
    assert!(!empty(&STOPPED, &queued));
    assert!(!empty(&STOPPED, &queued[..2]), "not written yet");

    let mut two = merged();
    two.insert(4, operation(2.0, "enqueue"));
    assert!(!empty(&STOPPED, &two), "one still in the queue");

    // Esc: the queued message is taken out a moment before the hook starts.
    let esc = Turn {
        interrupted: true,
        end: 4.99,
        ..STOPPED
    };
    let lines = [
        operation(1.0, "enqueue"),
        interrupted(4.97),
        operation(4.98, "dequeue"),
    ];
    assert!(!empty(&esc, &lines));
    assert!(!empty(&esc, &lines[..2]));
}

#[test]
fn a_slow_hook_does_not_hide_that_the_queued_message_runs() {
    // Esc with a message queued: it is taken out and runs at once.
    let lines = [
        operation(1.0, "enqueue"),
        interrupted(4.97),
        operation(4.98, "dequeue"),
        user(4.99, r#""invented""#),
    ];
    // How long after the `dequeue` the hook program reads the clock.
    for late in [0.01, 0.4, 0.48, 0.52, 0.62, 0.9, 1.1] {
        let esc = Turn {
            interrupted: true,
            end: 4.98 + late,
            ..STOPPED
        };
        assert!(!empty(&esc, &lines), "{late}");
        assert!(!empty(&esc, &lines[..3]), "{late}, no line of its own yet");
        // Taken into the turn before the Esc: that stays known however late.
        let mut merged = merged();
        merged.truncate(4);
        merged.push(interrupted(4.97));
        assert_eq!(empty(&esc, &merged), late < 1.0, "{late}");
    }
}

#[test]
fn only_positive_evidence_counts() {
    let without = |at: usize| {
        let mut lines = merged();
        lines.remove(at);
        lines
    };
    assert!(!empty(&STOPPED, &without(1)), "no enqueue of the message");
    assert!(
        !empty(&STOPPED, &without(5)),
        "the turn's end is not written"
    );
    // Another message than the one in the transcript.
    let later = Turn {
        queued: (1.0, 5.0),
        ..STOPPED
    };
    assert!(!empty(&later, &merged()));
    // Too close to the end to tell before from after.
    let close = Turn {
        end: 1.3,
        ..STOPPED
    };
    assert!(!empty(&close, &merged()));
    // The summary of the turn before.
    let after = Turn {
        end: 11.8,
        ..STOPPED
    };
    assert!(!empty(&after, &merged()));

    let with = |line: String| {
        let mut lines = merged();
        lines.push(line);
        lines
    };
    assert!(!empty(&STOPPED, &with(operation(2.0, "requeue"))));
    assert!(!empty(
        &STOPPED,
        &with(r#"{"type":"queue-operation"}"#.into())
    ));
    assert!(!empty(
        &STOPPED,
        &with(r#"{"type":"queue-operation"#.into())
    ));
    // Something happened after the turn.
    assert!(!empty(&STOPPED, &with(said(12.0))));
    // A Stop hook that sends Claude back to work.
    let blocked = [
        operation(1.0, "enqueue"),
        operation(1.0, "dequeue"),
        said(11.69),
        user(11.75, r#""Stop hook feedback: invented""#),
        summary(11.76, r#"["invented"]"#),
    ];
    assert!(!empty(&STOPPED, &blocked));
    assert!(!empty(
        &STOPPED,
        &[blocked[0].clone(), blocked[1].clone(), blocked[4].clone()]
    ));

    assert!(!queue_was_empty(
        std::path::Path::new("no such file"),
        (ms(1.0), ms(1.0)),
        ms(11.7),
        false
    ));
}

#[test]
fn only_the_end_of_a_long_transcript_is_read() {
    let filler = format!(r#"{{"type":"progress","data":"{}"}}"#, "z".repeat(1000));
    let mut lines = merged();
    for _ in 0..1500 {
        lines.insert(0, filler.clone());
    }
    assert!(empty(&STOPPED, &lines));
    // The enqueue is further back than what is read: nothing is known.
    for _ in 0..1500 {
        lines.insert(lines.len() - 4, filler.clone());
    }
    assert!(!empty(&STOPPED, &lines));
}
