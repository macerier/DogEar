use std::time::Duration;

use dogear_claude::resume_watch::{ResumeWatch, WatchEvent};

/// Feeds one observation per second and returns the events with their second.
fn run(
    watch: &mut ResumeWatch,
    seconds: std::ops::RangeInclusive<u64>,
    child: bool,
    started: bool,
) -> Vec<(u64, WatchEvent)> {
    seconds
        .filter_map(|s| {
            watch
                .observe(Duration::from_secs(s), child, started)
                .map(|e| (s, e))
        })
        .collect()
}

#[test]
fn a_process_that_leaves_fails_after_five_seconds() {
    let mut watch = ResumeWatch::new();
    assert!(run(&mut watch, 0..=2, true, false).is_empty());
    assert_eq!(
        run(&mut watch, 3..=30, false, false),
        vec![(8, WatchEvent::Failed)]
    );
    assert!(!watch.finished());
}

#[test]
fn no_process_at_all_fails_after_twenty_seconds() {
    let mut watch = ResumeWatch::new();
    assert_eq!(
        run(&mut watch, 0..=40, false, false),
        vec![(20, WatchEvent::Failed)]
    );
}

#[test]
fn a_session_start_ends_the_watch() {
    let mut watch = ResumeWatch::new();
    assert!(run(&mut watch, 0..=2, true, false).is_empty());
    assert!(run(&mut watch, 3..=3, true, true).is_empty());
    assert!(watch.finished());
    assert!(run(&mut watch, 4..=60, false, false).is_empty());
}

#[test]
fn sixty_seconds_of_process_ends_the_watch() {
    let mut watch = ResumeWatch::new();
    assert!(run(&mut watch, 1..=60, true, false).is_empty());
    assert!(!watch.finished());
    assert!(run(&mut watch, 61..=61, true, false).is_empty());
    assert!(watch.finished());
    assert!(run(&mut watch, 62..=90, false, false).is_empty());
}

#[test]
fn a_short_gap_is_forgiven_and_restarts_the_sixty_seconds() {
    let mut watch = ResumeWatch::new();
    assert!(run(&mut watch, 0..=30, true, false).is_empty());
    assert!(run(&mut watch, 31..=34, false, false).is_empty());
    assert!(run(&mut watch, 35..=90, true, false).is_empty());
    assert!(!watch.finished());
    assert!(run(&mut watch, 91..=95, true, false).is_empty());
    assert!(watch.finished());
}

#[test]
fn a_late_session_start_withdraws_the_failure() {
    let mut watch = ResumeWatch::new();
    run(&mut watch, 0..=25, false, false);
    assert_eq!(
        run(&mut watch, 26..=30, true, true),
        vec![(26, WatchEvent::Withdrawn)]
    );
    assert!(watch.finished());
}
