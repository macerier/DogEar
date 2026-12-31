//! All fixtures are invented text.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};

use dogear_claude::launch::encode_folder;
use dogear_claude::search::{search, Found, Options, Project, Source, Span, Summary};
use serde_json::{json, Value};

const CWD: &str = "C:\\demo\\garden";

fn id(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

fn folder(claude: &Path, cwd: &str) -> PathBuf {
    let dir = claude.join("projects").join(encode_folder(cwd));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write(path: &Path, lines: &[Value]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    fs::write(path, text).unwrap();
}

/// A session changed `age` seconds ago.
fn put(claude: &Path, cwd: &str, n: u32, age: u64, lines: &[Value]) -> PathBuf {
    let path = folder(claude, cwd).join(format!("{}.jsonl", id(n)));
    write(&path, lines);
    set_age(&path, age);
    path
}

fn set_age(path: &Path, age: u64) {
    let file = fs::OpenOptions::new().write(true).open(path).unwrap();
    file.set_modified(SystemTime::now() - Duration::from_secs(age))
        .unwrap();
}

fn line(kind: &str, content: Value) -> Value {
    json!({"type":kind,"message":{"content":content},"cwd":CWD,"entrypoint":"cli",
           "timestamp":"2026-01-01T10:00:00.000Z"})
}

fn user(text: &str) -> Value {
    line("user", json!(text))
}

fn claude_says(text: &str) -> Value {
    line("assistant", json!([{"type":"text","text":text}]))
}

fn tool_use(input: Value) -> Value {
    line(
        "assistant",
        json!([{"type":"tool_use","id":"t1","name":"Write","input":input}]),
    )
}

fn tool_result(text: &str) -> Value {
    let mut line = line(
        "user",
        json!([{"type":"tool_result","tool_use_id":"t1","content":text}]),
    );
    line["toolUseResult"] = json!({"stdout": text});
    line
}

fn projects() -> Vec<Project> {
    vec![Project {
        id: "garden".into(),
        folder: CWD.into(),
    }]
}

fn go(claude: &Path, query: &str, tool_output: bool) -> (Vec<Found>, Summary) {
    let mut found = Vec::new();
    let options = Options {
        tool_output,
        threads: 3,
    };
    let cancel = AtomicBool::new(false);
    let end = search(claude, &projects(), query, options, &cancel, |f| {
        found.push(f)
    });
    (found, end)
}

fn ids(claude: &Path, query: &str, tool_output: bool) -> Vec<String> {
    go(claude, query, tool_output)
        .0
        .into_iter()
        .map(|f| f.session)
        .collect()
}

/// The part of a string a span names, read as JavaScript would.
fn slice(text: &str, span: Span) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16(&units[span.start as usize..span.end as usize]).unwrap()
}

#[test]
fn what_was_typed_and_answered_is_searched_and_tool_output_only_when_asked() {
    let dir = tempfile::tempdir().unwrap();
    let mut meta = user("zmeta");
    meta["isMeta"] = json!(true);
    let mut summary = user("zsummary");
    summary["isCompactSummary"] = json!(true);
    let mut side = user("zside");
    side["isSidechain"] = json!(true);
    put(
        dir.path(),
        CWD,
        1,
        0,
        &[
            user("ztyped"),
            line(
                "user",
                json!([{"type":"text","text":"<ide_opened_file>ztag</ide_opened_file>"},
                       {"type":"image","source":{"type":"base64","data":"zimage"}},
                       {"type":"text","text":"zsecond"}]),
            ),
            claude_says("zanswer"),
            line(
                "assistant",
                json!([{"type":"thinking","thinking":"zthought"}]),
            ),
            tool_use(json!({"content":"zwritten"})),
            tool_result("zoutput"),
            line(
                "user",
                json!([{"type":"tool_result","content":[{"type":"text","text":"zblock"}]}]),
            ),
            json!({"type":"attachment","attachment":{"type":"file","content":{"text":"zattached"}}}),
            meta,
            summary,
            side,
            json!({"type":"last-prompt","lastPrompt":"a title"}),
        ],
    );
    let has = |word: &str, tool: bool| !ids(dir.path(), word, tool).is_empty();
    for word in ["ztyped", "zsecond", "zanswer"] {
        assert!(has(word, false) && has(word, true), "{word}");
    }
    for word in ["zoutput", "zblock", "zwritten", "zattached"] {
        assert!(!has(word, false) && has(word, true), "{word}");
    }
    let never = ["zmeta", "zsummary", "zside", "ztag", "zthought", "zimage"];
    for word in never {
        assert!(!has(word, false) && !has(word, true), "{word}");
    }
}

#[test]
fn all_words_must_occur_somewhere_and_quotes_make_a_phrase() {
    let dir = tempfile::tempdir().unwrap();
    put(
        dir.path(),
        CWD,
        1,
        0,
        &[user("plant the beans"), claude_says("Water them\n  daily.")],
    );
    put(dir.path(), CWD, 2, 10, &[user("plant the peas")]);
    assert_eq!(ids(dir.path(), "plant daily", false), [id(1)]);
    assert_eq!(ids(dir.path(), "plant", false), [id(1), id(2)]);
    assert_eq!(ids(dir.path(), "plant carrots", false), [""; 0]);
    assert_eq!(ids(dir.path(), "\"the beans\"", false), [id(1)]);
    assert_eq!(ids(dir.path(), "\"them daily\"", false), [id(1)]);
    assert_eq!(ids(dir.path(), "\"beans the\"", false), [""; 0]);
    // A phrase does not run over two messages.
    assert_eq!(ids(dir.path(), "\"beans water\"", false), [""; 0]);
    assert_eq!(ids(dir.path(), "  \"\"  ", false), [""; 0]);
}

#[test]
fn a_result_carries_its_title_snippets_and_places_as_javascript_counts() {
    let dir = tempfile::tempdir().unwrap();
    let long = format!(
        "{}Ședința 😀 de\nmâine{}",
        "x😀 ".repeat(60),
        " y".repeat(200)
    );
    put(
        dir.path(),
        CWD,
        1,
        0,
        &[
            user(&long),
            claude_says("sedinta sedinta"),
            claude_says("sedinta"),
            claude_says("sedinta"),
            claude_says("the only zebra"),
            json!({"type":"custom-title","customTitle":"😀 Ședință lunară"}),
        ],
    );
    let (found, end) = go(dir.path(), "SEDINTA zebra", false);
    assert_eq!((end.results, end.sessions, end.cancelled), (1, 1, false));
    assert_eq!(
        end.bytes,
        fs::metadata(folder(dir.path(), CWD).join(format!("{}.jsonl", id(1))))
            .unwrap()
            .len()
    );
    let found = &found[0];
    assert_eq!(found.project, "garden");
    assert_eq!(found.title.as_deref(), Some("😀 Ședință lunară"));
    assert_eq!(slice("😀 Ședință lunară", found.title_spans[0]), "Ședință");
    assert_eq!(
        found.last_activity.as_deref(),
        Some("2026-01-01T10:00:00.000Z")
    );
    assert_eq!(found.matches, 6);
    assert_eq!(found.snippets.len(), 3);
    let first = &found.snippets[0];
    assert_eq!(first.source, Source::User);
    assert!(!first.text.contains('\n') && first.text.chars().count() <= 160);
    assert_eq!(slice(&first.text, first.spans[0]), "Ședința");
    assert_eq!(found.snippets[1].source, Source::Claude);
    assert_eq!(found.snippets[1].spans.len(), 2);
    // The term that no other snippet shows takes a place.
    let last = &found.snippets[2];
    assert_eq!(slice(&last.text, last.spans[0]), "zebra");
}

#[test]
fn the_title_alone_is_enough() {
    let dir = tempfile::tempdir().unwrap();
    put(
        dir.path(),
        CWD,
        1,
        0,
        &[
            user("hello"),
            json!({"type":"custom-title","customTitle":"Bean plan"}),
        ],
    );
    let (found, _) = go(dir.path(), "bean", false);
    assert_eq!((found[0].matches, found[0].snippets.len()), (0, 0));
}

#[test]
fn subagents_and_saved_output_count_for_their_session() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), CWD, 1, 100, &[user("main")]);
    put(dir.path(), CWD, 2, 50, &[user("main")]);
    let own = folder(dir.path(), CWD).join(id(1));
    let mut prompt = user("zbrief");
    prompt["isSidechain"] = json!(true);
    let mut answer = claude_says("zfindings");
    answer["isSidechain"] = json!(true);
    let agent = own.join("subagents").join("agent-a1.jsonl");
    write(&agent, &[prompt, answer]);
    fs::create_dir_all(own.join("tool-results")).unwrap();
    fs::write(own.join("tool-results").join("a.txt"), "one\nzsaved line\n").unwrap();

    assert_eq!(ids(dir.path(), "main zfindings", false), [id(1)]);
    // Claude wrote the subagent's prompt, not the user.
    assert_eq!(ids(dir.path(), "zbrief", false), [""; 0]);
    assert_eq!(ids(dir.path(), "zsaved", false), [""; 0]);
    assert_eq!(ids(dir.path(), "zsaved", true), [id(1)]);
    // A subagent that still writes makes its session the most recently changed.
    set_age(&agent, 0);
    assert_eq!(ids(dir.path(), "main", false), [id(1), id(2)]);
}

#[test]
fn what_the_list_hides_is_not_searched() {
    let dir = tempfile::tempdir().unwrap();
    let mut sdk = user("zword");
    sdk["entrypoint"] = json!("sdk-cli");
    put(dir.path(), CWD, 1, 0, &[sdk]);
    // Another path with the same folder name.
    let mut other = user("zword");
    other["cwd"] = json!("C:\\demo-garden");
    put(dir.path(), CWD, 2, 0, &[other]);
    put(dir.path(), CWD, 3, 0, &[user("zword")]);
    fs::write(
        folder(dir.path(), CWD).join("notes.jsonl"),
        user("zword").to_string(),
    )
    .unwrap();
    assert_eq!(ids(dir.path(), "zword", false), [id(3)]);
}

#[test]
fn several_projects_newest_first() {
    let dir = tempfile::tempdir().unwrap();
    let other = "C:\\demo\\kitchen";
    let mut there = user("zword");
    there["cwd"] = json!(other);
    for n in 0..20 {
        put(dir.path(), CWD, n * 2, u64::from(n) * 100, &[user("zword")]);
        put(
            dir.path(),
            other,
            n * 2 + 1,
            u64::from(n) * 100 + 50,
            &[there.clone()],
        );
    }
    let mut all = projects();
    all.push(Project {
        id: "kitchen".into(),
        folder: other.into(),
    });
    let mut found = Vec::new();
    let cancel = AtomicBool::new(false);
    search(
        dir.path(),
        &all,
        "zword",
        Options::default(),
        &cancel,
        |f| found.push((f.session, f.project)),
    );
    let wanted: Vec<_> = (0..40)
        .map(|n| (id(n), ["garden", "kitchen"][n as usize % 2].to_string()))
        .collect();
    assert_eq!(found, wanted);
}

#[test]
fn a_line_over_the_limit_is_passed_over_and_a_half_written_one_is_harmless() {
    let dir = tempfile::tempdir().unwrap();
    let path = put(
        dir.path(),
        CWD,
        1,
        0,
        &[
            user("zfirst"),
            user(&format!("zhuge {}", "a".repeat(9 << 20))),
            user(&format!("{} zbig", "a".repeat(3 << 20))),
        ],
    );
    let mut text = fs::read(&path).unwrap();
    // Claude Code is writing this one, and then a lone surrogate it cut.
    text.extend_from_slice(
        b"{\"type\":\"assistant\",\"message\":{\"content\":\"zcut \\ud83d\"}}\n",
    );
    text.extend_from_slice(b"{\"type\":\"user\",\"message\":{\"content\":\"zhalf");
    fs::write(&path, text).unwrap();
    let (found, end) = go(dir.path(), "zfirst zbig zcut", false);
    assert_eq!((found.len(), end.long_lines, end.unreadable), (1, 1, 0));
    assert_eq!(ids(dir.path(), "zhuge", false), [""; 0]);
    assert_eq!(ids(dir.path(), "zhalf", false), [""; 0]);
}

#[test]
fn a_file_being_read_can_still_be_written_and_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let path = put(dir.path(), CWD, 1, 10, &[user("zword")]);
    put(dir.path(), CWD, 2, 0, &[user("zword")]);
    let cancel = AtomicBool::new(false);
    let options = Options {
        tool_output: false,
        threads: 1,
    };
    search(dir.path(), &projects(), "zword", options, &cancel, |f| {
        if f.session == id(2) {
            write(&path, &[user("zword again")]);
        }
    });
    fs::remove_file(path).unwrap();
}

#[test]
fn cancelling_stops_soon_also_inside_a_big_file() {
    let dir = tempfile::tempdir().unwrap();
    // Every line holds the word, so each one is parsed.
    let lines: Vec<Value> = (0..150_000)
        .map(|_| user(&format!("zword {}", "ș ".repeat(100))))
        .collect();
    put(dir.path(), CWD, 1, 0, &lines);
    put(dir.path(), CWD, 2, 10, &[user("zword")]);
    let cancel = AtomicBool::new(false);
    let mut found = 0;
    let (end, late) = std::thread::scope(|scope| {
        let stopper = scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(100));
            cancel.store(true, Ordering::Relaxed);
            Instant::now()
        });
        let options = Options {
            tool_output: false,
            threads: 1,
        };
        let end = search(dir.path(), &projects(), "zword", options, &cancel, |_| {
            found += 1
        });
        let done = Instant::now();
        (end, done.saturating_duration_since(stopper.join().unwrap()))
    });
    assert!(end.cancelled);
    assert_eq!(found, 0);
    // Some tens of milliseconds, with room for a loaded machine.
    assert!(late < Duration::from_millis(200), "{late:?}");

    let end = search(
        dir.path(),
        &projects(),
        "zword",
        Options::default(),
        &cancel,
        |_| panic!("cancelled before it began"),
    );
    assert!(end.cancelled);
    assert_eq!(end.sessions, 0);
}

/// Lines as Claude Code 2.1.358 writes them.
fn samples() -> Vec<Value> {
    r#"
{"type":"user","message":{"role":"user","content":"where is the quince ledger"},"origin":{"kind":"human"},"promptSource":"typed","isSidechain":false}
{"type":"queue-operation","operation":"enqueue","content":"also check the medlar column"}
{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","commandMode":"prompt","origin":{"kind":"human"},"humanTurn":true,"prompt":"also check the medlar column"}}
{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","commandMode":"prompt","origin":{"kind":"human"},"prompt":[{"type":"text","text":"this shows the quillwort [Image #1]"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}}
{"type":"user","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":"<command-message>tidy</command-message>\n<command-name>/tidy</command-name>\n<command-args>only the elderberry notes</command-args>"}}
{"type":"user","isSidechain":false,"message":{"role":"user","content":"<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args>keep the part about lanterns</command-args>"}}
{"type":"system","subtype":"local_command","isMeta":false,"content":"<command-name>/rename</command-name>\n            <command-message>rename</command-message>\n            <command-args>orchard audit</command-args>"}
{"type":"user","isSidechain":false,"message":{"role":"user","content":"<bash-input>echo tamarind</bash-input>"}}
{"type":"user","isSidechain":false,"message":{"role":"user","content":"<bash-stdout>damson</bash-stdout><bash-stderr>sloe</bash-stderr>"}}
{"type":"user","isMeta":true,"origin":{"kind":"peer","name":"orchard helper","body":"the kumquat list is ready"},"message":{"role":"user","content":"Another Claude session sent a message:\n<cross-session-message from=\"invented\">\nthe kumquat list is ready\n</cross-session-message>"}}
{"type":"attachment","attachment":{"type":"file","filename":"C:\\work\\orchard\\notes.txt","displayPath":"notes.txt","content":{"type":"text","file":{"filePath":"C:\\work\\orchard\\notes.txt","content":"pimpernel rows\n","numLines":2,"startLine":1,"totalLines":2}}}}
{"type":"attachment","attachment":{"type":"skill_listing","content":"zskill"}}
{"type":"attachment","attachment":{"type":"prompt_snapshot","systemPrompt":"zsystem","tools":[{"description":"ztooltext"}]}}
{"type":"attachment","attachment":{"type":"queued_command","origin":{"kind":"task-notification"},"prompt":"znotice"}}
{"type":"attachment","attachment":{"type":"queued_command","prompt":"zunsigned"}}
{"type":"attachment","attachment":{"type":"file","content":{"type":"image","file":{"base64":"zpicture","type":"image/png"}}}}
{"type":"system","subtype":"informational","content":"zinformation"}
{"type":"attachment"}
{"type":"user","origin":"peer","message":null}
"#
    .lines()
    .filter(|line| !line.is_empty())
    .map(|line| serde_json::from_str(line).unwrap())
    .collect()
}

#[test]
fn the_users_words_are_found_in_every_shape_and_claude_codes_notes_never() {
    let dir = tempfile::tempdir().unwrap();
    let mut lines = vec![user("start")];
    lines.extend(samples());
    put(dir.path(), CWD, 1, 0, &lines);
    let has = |word: &str, tool: bool| !ids(dir.path(), word, tool).is_empty();
    let typed = [
        "quince",
        "medlar",
        "quillwort",
        "elderberry",
        "lanterns",
        "\"orchard audit\"",
        "tamarind",
        "/tidy",
        "\"/tidy only the\"",
        "/compact",
    ];
    for word in typed {
        assert!(has(word, false) && has(word, true), "{word}");
    }
    for word in ["damson", "sloe", "kumquat", "pimpernel", "notes.txt"] {
        assert!(!has(word, false) && has(word, true), "{word}");
    }
    let never = [
        "zskill",
        "zsystem",
        "ztooltext",
        "znotice",
        "zunsigned",
        "zpicture",
        "zinformation",
        "iVBORw0KGgo",
        "command-args",
        "bash-input",
        "\"another claude session\"",
    ];
    for word in never {
        assert!(!has(word, false) && !has(word, true), "{word}");
    }
    let (found, _) = go(dir.path(), "medlar", true);
    assert_eq!(found[0].matches, 1);
    assert_eq!(found[0].snippets[0].source, Source::User);
    let (found, _) = go(dir.path(), "kumquat", true);
    assert_eq!(found[0].matches, 1);
    assert_eq!(found[0].snippets[0].source, Source::Tool);
}

#[test]
fn a_queued_message_kept_twice_counts_once() {
    let dir = tempfile::tempdir().unwrap();
    let queued = json!({"type":"attachment","attachment":
        {"type":"queued_command","origin":{"kind":"human"},"prompt":"zagain"}});
    let mut repeat = user("zagain");
    repeat["promptSource"] = json!("queued");
    put(
        dir.path(),
        CWD,
        1,
        0,
        &[
            user("start"),
            queued,
            repeat.clone(),
            repeat,
            user("zagain"),
        ],
    );
    // The first repeat is the queued message itself; the others were typed anew.
    assert_eq!(go(dir.path(), "zagain", false).0[0].matches, 3);
}

#[test]
fn a_message_that_starts_with_markup_of_the_users_own_is_found() {
    let dir = tempfile::tempdir().unwrap();
    let typed = [
        "<div class=\"row\">\n</div>\nwhy is zmarkup so wide?",
        "<p>zparagraph",
        "<config>zconfig</config>",
        "<command-line>zlookalike",
        "[Request for review] zreview",
        "[Request interrupted by user] is what zquoting printed",
    ];
    let written = [
        "<system-reminder>zreminder</system-reminder>",
        "<task-notification>\n<task-id>ztask</task-id>\n</task-notification>",
        "<local-command-caveat>zcaveat</local-command-caveat>",
        "<local-command-stdout>zstdout</local-command-stdout>",
        "<ide_selection>zselection</ide_selection>",
        "<ide_opened_file>zopened</ide_opened_file>",
        "[Request interrupted by user]",
        "[Request interrupted by user for tool use]",
    ];
    let mut lines = vec![user("start")];
    lines.extend(typed.iter().chain(&written).map(|text| user(text)));
    put(dir.path(), CWD, 1, 0, &lines);
    let has = |word: &str| !ids(dir.path(), word, false).is_empty();
    for word in [
        "zmarkup",
        "zparagraph",
        "zconfig",
        "zlookalike",
        "zreview",
        "zquoting",
    ] {
        assert!(has(word), "{word}");
    }
    for word in [
        "zreminder",
        "ztask",
        "zcaveat",
        "zstdout",
        "zselection",
        "zopened",
        "\"interrupted by user for tool\"",
    ] {
        assert!(!has(word), "{word}");
    }
}

#[test]
fn a_phrase_runs_over_the_lines_of_saved_output() {
    let dir = tempfile::tempdir().unwrap();
    let path = put(dir.path(), CWD, 1, 0, &[user("start")]);
    let saved = path.with_extension("").join("tool-results").join("a.txt");
    fs::create_dir_all(saved.parent().unwrap()).unwrap();
    let filler = "a line of nothing\n".repeat(600_000);
    let giant = "a".repeat(9 << 20);
    let text = format!("zpurple\r\nzloosestrife\n{filler}zfar\nzaway\n{giant}\nzafter\n");
    fs::write(&saved, text).unwrap();
    for phrase in ["\"zpurple zloosestrife\"", "\"zfar zaway\""] {
        let (found, end) = go(dir.path(), phrase, true);
        assert_eq!(found.len(), 1, "{phrase}");
        assert_eq!((found[0].matches, end.long_lines), (1, 1), "{phrase}");
        assert!(found[0].snippets[0]
            .text
            .contains(&phrase[1..phrase.len() - 1]));
    }
    // A line that is passed over is not stepped across.
    assert_eq!(ids(dir.path(), "\"zaway zafter\"", true), [""; 0]);
    assert_eq!(ids(dir.path(), "zafter", true), [id(1)]);
}

#[test]
fn a_snippet_is_never_long_whatever_a_match_covers() {
    let dir = tempfile::tempdir().unwrap();
    let marks = "\u{301}".repeat(2_000_000);
    put(
        dir.path(),
        CWD,
        1,
        0,
        &[user(&format!("zmarked{marks} end"))],
    );
    let (found, _) = go(dir.path(), "zmarked", false);
    let snippet = &found[0].snippets[0];
    assert!(
        snippet.text.chars().count() <= 400,
        "{}",
        snippet.text.len()
    );
    assert_eq!(snippet.spans, [Span { start: 0, end: 400 }]);
}

#[test]
fn a_folder_that_cannot_be_listed_is_counted() {
    let dir = tempfile::tempdir().unwrap();
    let path = put(dir.path(), CWD, 1, 0, &[user("zword")]);
    let (_, end) = go(dir.path(), "zword", true);
    assert_eq!((end.unreadable, end.unreadable_folders), (0, 0));
    // A file where a folder should be: listing it fails, and not for want of it.
    fs::create_dir_all(path.with_extension("")).unwrap();
    fs::write(path.with_extension("").join("tool-results"), "not a folder").unwrap();
    let (found, end) = go(dir.path(), "zword", true);
    assert_eq!(found.len(), 1);
    assert_eq!((end.unreadable, end.unreadable_folders), (0, 1));
}
