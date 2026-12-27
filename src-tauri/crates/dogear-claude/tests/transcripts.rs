//! All fixtures are invented text.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use dogear_claude::launch::encode_folder;
use dogear_claude::transcripts::{list_sessions, SessionCache, TitleFollower};
use serde_json::json;

const CWD: &str = "C:\\demo\\garden";

fn id(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

fn folder(claude: &Path) -> PathBuf {
    let dir = claude.join("projects").join(encode_folder(CWD));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn put(claude: &Path, n: u32, lines: &[String]) -> PathBuf {
    let path = folder(claude).join(format!("{}.jsonl", id(n)));
    fs::write(&path, lines.join("\n") + "\n").unwrap();
    path
}

fn user(text: &str, at: &str) -> String {
    json!({"type":"user","message":{"role":"user","content":text},"timestamp":at,"cwd":CWD,"entrypoint":"cli"})
        .to_string()
}

fn assistant(at: &str) -> String {
    json!({"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]},"timestamp":at,"cwd":CWD,"entrypoint":"cli"})
        .to_string()
}

fn custom(title: &str) -> String {
    json!({"type":"custom-title","customTitle":title}).to_string()
}

fn titles(claude: &Path) -> Vec<Option<String>> {
    list_sessions(claude, CWD, &mut SessionCache::default())
        .into_iter()
        .map(|s| s.title)
        .collect()
}

#[test]
fn title_precedence() {
    // (line type, key, value) of each title line.
    type Lines = &'static [(&'static str, &'static str, &'static str)];
    let cases: &[(Lines, &str)] = &[
        (
            &[("last-prompt", "lastPrompt", "plant beans")],
            "plant beans",
        ),
        (
            &[
                ("agent-name", "agentName", "gardener"),
                ("last-prompt", "lastPrompt", "x"),
            ],
            "gardener",
        ),
        (
            &[
                ("ai-title", "aiTitle", "Bean plan"),
                ("agent-name", "agentName", "x"),
            ],
            "Bean plan",
        ),
        (
            &[
                ("custom-title", "customTitle", "Mine"),
                ("ai-title", "aiTitle", "x"),
            ],
            "Mine",
        ),
        (
            &[
                ("custom-title", "customTitle", "old"),
                ("custom-title", "customTitle", "new"),
            ],
            "new",
        ),
        (&[], "first words"),
    ];
    for (lines, expected) in cases {
        let dir = tempfile::tempdir().unwrap();
        let mut all = vec![user("first words", "2026-01-01T10:00:00.000Z")];
        for (kind, key, value) in *lines {
            all.push(json!({"type": kind, *key: value}).to_string());
        }
        put(dir.path(), 1, &all);
        assert_eq!(titles(dir.path()), vec![Some(expected.to_string())]);
    }
}

#[test]
fn first_prompt_skips_what_is_not_typed_and_is_one_short_line() {
    let dir = tempfile::tempdir().unwrap();
    let long = format!("  water\nthe\t{}", "ș".repeat(400));
    put(
        dir.path(),
        1,
        &[
            json!({"type":"user","isMeta":true,"message":{"content":"meta"}}).to_string(),
            json!({"type":"user","isCompactSummary":true,"message":{"content":"summary"}}).to_string(),
            json!({"type":"user","isSidechain":true,"message":{"content":"side"}}).to_string(),
            json!({"type":"user","toolUseResult":{},"message":{"content":"tool"}}).to_string(),
            user("<command-name>x</command-name>", "2026-01-01T10:00:00Z"),
            user("[Request interrupted]", "2026-01-01T10:00:01Z"),
            json!({"type":"user","message":{"content":[{"type":"image"},{"type":"text","text":long}]}}).to_string(),
        ],
    );
    let title = titles(dir.path()).remove(0).unwrap();
    assert!(title.starts_with("water the ș"));
    assert_eq!(title.chars().count(), 200);
}

#[test]
fn what_clear_leaves_behind_is_not_a_session() {
    let dir = tempfile::tempdir().unwrap();
    let meta = json!({"type":"user","isMeta":true,"message":{"content":"<local-command-caveat>x</local-command-caveat>"},"timestamp":"2026-01-01T10:00:00Z","cwd":CWD,"entrypoint":"cli"})
        .to_string();
    let clear = user(
        "<command-name>/clear</command-name>\n<command-message>clear</command-message>",
        "2026-01-01T10:00:00Z",
    );
    put(dir.path(), 1, &[meta.clone(), clear.clone()]);
    assert_eq!(titles(dir.path()), vec![]);
    // A command that Claude answered is a conversation.
    put(
        dir.path(),
        2,
        &[meta, clear, assistant("2026-01-01T10:00:01Z")],
    );
    assert_eq!(titles(dir.path()), vec![None]);
}

#[test]
fn hidden_files_and_order() {
    let dir = tempfile::tempdir().unwrap();
    put(
        dir.path(),
        1,
        &[custom("older"), assistant("2026-01-01T10:00:00Z")],
    );
    put(
        dir.path(),
        2,
        &[custom("newer"), assistant("2026-03-01T10:00:00Z")],
    );
    put(dir.path(), 3, &[custom("metadata only")]);
    let sdk = |ep: &str| {
        json!({"type":"assistant","entrypoint":ep,"timestamp":"2026-02-01T00:00:00Z"}).to_string()
    };
    put(dir.path(), 4, &[sdk("sdk-cli"), sdk("sdk-py")]);
    put(dir.path(), 5, &[custom("mixed"), sdk("sdk-py"), sdk("cli")]);
    put(
        dir.path(),
        6,
        &[
            custom("continued"),
            assistant("2026-04-01T10:00:00Z"),
            json!({"type":"continued-in","continuedInSessionId":id(2)}).to_string(),
        ],
    );
    // Neither a session nor at depth one.
    fs::write(
        folder(dir.path()).join("notes.jsonl"),
        assistant("2026-05-01T00:00:00Z"),
    )
    .unwrap();
    let sub = folder(dir.path()).join(id(1)).join("subagents");
    fs::create_dir_all(&sub).unwrap();
    fs::write(
        sub.join(format!("{}.jsonl", id(9))),
        assistant("2026-05-01T00:00:00Z"),
    )
    .unwrap();

    let list = list_sessions(dir.path(), CWD, &mut SessionCache::default());
    let ids: Vec<&str> = list.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(ids, [id(6), id(2), id(5), id(1)]);
    assert_eq!(
        list[1].last_activity.as_deref(),
        Some("2026-03-01T10:00:00Z")
    );
}

#[test]
fn no_projects_folder() {
    let dir = tempfile::tempdir().unwrap();
    assert!(titles(dir.path()).is_empty());
}

#[test]
fn what_the_tail_lacks_comes_from_the_head() {
    let dir = tempfile::tempdir().unwrap();
    let filler = json!({"type":"progress","data":"z".repeat(1000)}).to_string();
    let mut lines = vec![user("the opening request", "2026-01-01T10:00:00Z")];
    lines.extend(std::iter::repeat_n(filler, 300));
    lines.push(user("a later message", "2026-01-02T10:00:00Z"));
    put(dir.path(), 1, &lines);
    assert_eq!(titles(dir.path()), vec![Some("the opening request".into())]);
}

#[test]
fn a_huge_last_line_and_invalid_utf8() {
    let dir = tempfile::tempdir().unwrap();
    let path = put(
        dir.path(),
        1,
        &[custom("kept"), assistant("2026-01-01T10:00:00Z")],
    );
    let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
    file.write_all(b"{\"type\":\"custom-title\",\"customTitle\":\"b\xffd\"}\n")
        .unwrap();
    let big = json!({"type":"progress","data":"z".repeat(3 << 20)}).to_string();
    writeln!(file, "{big}").unwrap();
    drop(file);
    let title = titles(dir.path()).remove(0).unwrap();
    assert_eq!(title, "b\u{fffd}d");
}

#[test]
fn the_cache_follows_size_and_date() {
    let dir = tempfile::tempdir().unwrap();
    let path = put(
        dir.path(),
        1,
        &[custom("one"), assistant("2026-01-01T10:00:00Z")],
    );
    let mut cache = SessionCache::default();
    let first = list_sessions(dir.path(), CWD, &mut cache);
    assert_eq!(first, list_sessions(dir.path(), CWD, &mut cache));
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    writeln!(file, "{}", custom("two")).unwrap();
    drop(file);
    assert_eq!(
        list_sessions(dir.path(), CWD, &mut cache)[0]
            .title
            .as_deref(),
        Some("two")
    );
    fs::remove_file(path).unwrap();
    assert!(list_sessions(dir.path(), CWD, &mut cache).is_empty());
}

#[test]
fn long_project_paths_check_the_recorded_cwd() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = format!("C:\\{}", "a".repeat(250));
    let prefix = &encode_folder(&cwd)[..200];
    for (n, recorded) in [(1, cwd.clone()), (2, format!("{cwd}-other"))] {
        let folder = dir.path().join("projects").join(format!("{prefix}-h{n}"));
        fs::create_dir_all(&folder).unwrap();
        let line = json!({"type":"assistant","cwd":recorded,"timestamp":"2026-01-01T00:00:00Z"});
        fs::write(folder.join(format!("{}.jsonl", id(n))), line.to_string()).unwrap();
    }
    let list = list_sessions(dir.path(), &cwd, &mut SessionCache::default());
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, id(1));
}

#[test]
fn a_session_of_another_path_with_the_same_folder_name_is_hidden() {
    let dir = tempfile::tempdir().unwrap();
    let (spaced, dashed) = ("C:\\my app", "C:\\my-app");
    assert_eq!(encode_folder(spaced), encode_folder(dashed));
    let shared = dir.path().join("projects").join(encode_folder(spaced));
    fs::create_dir_all(&shared).unwrap();
    let line = |cwd: &str, at: &str| {
        json!({"type":"user","message":{"content":cwd},"timestamp":at,"cwd":cwd}).to_string()
    };
    let write = |n: u32, lines: &[String]| {
        let path = shared.join(format!("{}.jsonl", id(n)));
        fs::write(path, lines.join("\n") + "\n").unwrap();
    };
    write(1, &[line(spaced, "2026-01-04")]);
    write(2, &[line(dashed, "2026-01-03")]);
    // Spelled differently, and a session that started in a folder inside the project.
    write(3, &[line("c:/MY APP/", "2026-01-02")]);
    write(4, &[line("C:\\my app\\docs", "2026-01-01")]);
    // Only the first folder counts, also when it is far from the end.
    let filler = json!({"type":"progress","data":"z".repeat(100 << 10)}).to_string();
    write(
        5,
        &[
            line(dashed, "2025-01-01"),
            filler,
            line(spaced, "2025-01-02"),
        ],
    );

    let ids = |cwd: &str| {
        list_sessions(dir.path(), cwd, &mut SessionCache::default())
            .into_iter()
            .map(|s| s.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(spaced), [id(1), id(3), id(4)]);
    assert_eq!(ids(dashed), [id(2), id(4), id(5)]);
}

fn append(path: &Path, bytes: &[u8]) {
    let mut file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)
        .unwrap();
    file.write_all(bytes).unwrap();
}

#[test]
fn follows_the_title() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.jsonl");
    let mut follow = TitleFollower::default();
    assert!(follow.read(&path).is_err());

    append(
        &path,
        format!("{}\n{}\n", custom("one"), custom("two")).as_bytes(),
    );
    assert_eq!(follow.read(&path).unwrap().as_deref(), Some("two"));
    assert_eq!(follow.read(&path).unwrap(), None);
    assert_eq!(follow.offset(), fs::metadata(&path).unwrap().len());

    // Half a line is left for later.
    let line = custom("three");
    let (a, b) = line.split_at(20);
    append(&path, a.as_bytes());
    assert_eq!(follow.read(&path).unwrap(), None);
    append(&path, format!("{b}\n").as_bytes());
    assert_eq!(follow.read(&path).unwrap().as_deref(), Some("three"));

    // Truncated.
    fs::write(&path, format!("{}\n", custom("cut"))).unwrap();
    assert_eq!(follow.read(&path).unwrap().as_deref(), Some("cut"));

    // Replaced by a longer file.
    let filler = json!({"type":"x","d":"y".repeat(500)}).to_string();
    fs::write(&path, format!("{}\n{filler}\n", custom("replaced"))).unwrap();
    assert_eq!(follow.read(&path).unwrap().as_deref(), Some("replaced"));

    // Huge line and invalid UTF-8 between two reads.
    append(&path, "q".repeat(20 << 20).as_bytes());
    append(&path, b"\n\xff\xfe custom-title\n");
    append(&path, format!("{}\n", custom("after")).as_bytes());
    assert_eq!(follow.read(&path).unwrap().as_deref(), Some("after"));
}

#[test]
fn the_first_read_of_a_big_file_looks_at_its_end() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.jsonl");
    let filler = json!({"type":"x","d":"y".repeat(1000)}).to_string() + "\n";
    append(&path, filler.repeat(3000).as_bytes());
    append(&path, format!("{}\n", custom("late")).as_bytes());
    assert_eq!(
        TitleFollower::default().read(&path).unwrap().as_deref(),
        Some("late")
    );
}
