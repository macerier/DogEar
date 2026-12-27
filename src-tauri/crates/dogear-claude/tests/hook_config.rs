//! Temp folders only: nothing here may touch a real Claude folder.

use std::fs;
use std::path::PathBuf;

use dogear_claude::hook_config::*;
use serde_json::{json, Value};

struct Env {
    _root: tempfile::TempDir,
    paths: HookPaths,
}

fn env() -> Env {
    let root = tempfile::tempdir().unwrap();
    let claude_dir = root.path().join("claude");
    let state_dir = root.path().join("state");
    let bundled_exe = root.path().join("app").join("dogear-hook.exe");
    for dir in [&claude_dir, &state_dir, bundled_exe.parent().unwrap()] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(&bundled_exe, b"hook v1").unwrap();
    Env {
        paths: HookPaths {
            claude_dir,
            state_dir,
            bundled_exe,
        },
        _root: root,
    }
}

impl Env {
    fn settings(&self) -> PathBuf {
        self.paths.claude_dir.join("settings.json")
    }
    fn put(&self, text: &str) {
        fs::write(self.settings(), text).unwrap();
    }
    fn get(&self) -> String {
        fs::read_to_string(self.settings()).unwrap()
    }
    fn exe(&self) -> PathBuf {
        self.paths.state_dir.join("hook").join("dogear-hook.exe")
    }
    fn command(&self) -> String {
        self.exe().to_str().unwrap().replace('\\', "/")
    }
    fn run(&self, action: HookAction) -> Result<HookApplied, HookError> {
        let preview = preview(&self.paths, action)?;
        apply(&self.paths, action, &preview.fingerprint)
    }
    fn install(&self) -> HookApplied {
        self.run(HookAction::Install).unwrap()
    }
    fn uninstall(&self) -> HookApplied {
        self.run(HookAction::Uninstall).unwrap()
    }
    fn state(&self) -> HookState {
        status(&self.paths).state
    }
    fn backups(&self) -> Vec<PathBuf> {
        fs::read_dir(&self.paths.claude_dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.to_string_lossy().contains("dogear-backup"))
            .collect()
    }
}

/// Parses JSON with comments and trailing commas, independently of the crate.
fn loose(text: &str) -> Value {
    let chars: Vec<char> = text.trim_start_matches('\u{feff}').chars().collect();
    let mut out = String::new();
    let mut i = 0;
    let mut string = false;
    while i < chars.len() {
        let c = chars[i];
        if string {
            out.push(c);
            if c == '\\' {
                i += 1;
                out.push(chars[i]);
            } else if c == '"' {
                string = false;
            }
        } else if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        } else if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 1;
        } else {
            if c == '}' || c == ']' {
                let kept = out.trim_end().len();
                if out[..kept].ends_with(',') {
                    out.truncate(kept - 1);
                }
            }
            string = c == '"';
            out.push(c);
        }
        i += 1;
    }
    serde_json::from_str(&out).unwrap_or_else(|e| panic!("{e}: {out}"))
}

fn ours(value: &Value, event: &str) -> Vec<Value> {
    value["hooks"][event]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|g| g["hooks"].as_array().cloned().unwrap_or_default())
        .filter(|h| {
            h["command"]
                .as_str()
                .is_some_and(|c| c.ends_with("dogear-hook.exe"))
        })
        .collect()
}

/// Documents without entries of ours.
fn corpus() -> Vec<String> {
    let user_hook = r#"{ "type": "command", "command": "my-hook.cmd" }"#;
    let mut all: Vec<String> = [
        "{}",
        "{}\n",
        "{ }",
        "{\n}",
        "{\r\n}\r\n",
        "{\n  // only a comment\n}\n",
        "{ /* only a comment */ }",
        r#"{"model":"x"}"#,
        r#"{"model":"x","env":{"A":"1"}}"#,
        "{\n  \"model\": \"x\"\n}\n",
        "{\n    \"model\": \"x\",\n    \"env\": {}\n}",
        "{\n\t\"model\": \"x\"\n}\n",
        "{\r\n  \"model\": \"x\"\r\n}\r\n",
        "\u{feff}{\n  \"model\": \"x\"\n}\n",
        "{\n  \"model\": \"x\" // trailing\n}\n",
        "{\n  \"model\": \"x\", // trailing\n}\n",
        "{\n  \"model\": \"x\", /* a */ /* b\n  */\n}\n",
        "{ \"model\": \"x\" /* a */ }",
        "// head\n{\n  /* before */\n  \"model\": \"x\"\n  // after\n}\n// foot\n",
        "{\n  \"model\": \"x\"\n  ,\n}\n",
        "{\n  \"a\": \"} ] { [ \\\"hooks\\\": // /* \",\n  \"hooks \": 1\n}\n",
        "{\n  \"name\": \"ăîșț 😀 \\u0103\"\n}\n",
        "{\"a\":1,\"a\":2}",
        "{\n  \"hooks\": {}\n}\n",
        "{\"hooks\":{}}",
        "{\"hooks\": { }}",
        "{\n  \"hooks\": {\n  }\n}\n",
        "{\n  \"hooks\": {\n    // nothing yet\n  }\n}\n",
        "{\"hooks\":{\"SessionStart\":[]}}",
        "{\"hooks\":{\"SessionStart\":[ ],\"SessionEnd\":[]}}",
        "{\n  \"hooks\": {\n    \"SessionStart\": [\n    ],\n    \"SessionEnd\": []\n  }\n}\n",
        "{\"hooks\":{\"SessionStart\":[/* c */]}}",
        "{\n  \"disableAllHooks\": true\n}\n",
    ]
    .map(String::from)
    .to_vec();
    let other = format!(
        "{{\n  \"hooks\": {{\n    \"PreToolUse\": [\n      {{ \"matcher\": \"Bash\", \"hooks\": [ {user_hook} ] }}\n    ]\n  }},\n  \"x\": 1\n}}\n"
    );
    all.push(other.clone());
    all.push(other.replace("PreToolUse", "SessionStart"));
    all.push(other.replace("PreToolUse", "SessionEnd"));
    all.push(format!(
        "{{\"hooks\":{{\"SessionStart\":[{{\"hooks\":[{user_hook}]}}]}}}}"
    ));
    all.push(format!(
        "{{\n  \"hooks\": {{\n    \"SessionStart\": [ {{ \"hooks\": [ {user_hook} ] }}, // mine\n    ]\n  }}\n}}\n"
    ));
    all.push(format!(
        "{{\n\t\"hooks\": {{\n\t\t\"SessionEnd\": [\n\t\t\t{{\n\t\t\t\t\"hooks\": [ {user_hook}, ]\n\t\t\t}} /* mine */\n\t\t],\n\t}},\n}}\n"
    ));
    all.push(
        serde_json::to_string_pretty(&loose(&other))
            .unwrap()
            .replace('\n', "\r\n"),
    );
    all
}

#[test]
fn install_adds_only_our_entries_and_uninstall_restores_every_byte() {
    for original in corpus() {
        let env = env();
        env.put(&original);
        env.install();
        let installed = env.get();
        let after = loose(&installed);
        for event in ["SessionStart", "SessionEnd"] {
            let expected = json!({"type":"command","command":env.command(),"args":[],"timeout":5});
            assert_eq!(
                ours(&after, event),
                vec![expected],
                "{original:?}\n{installed}"
            );
        }
        // Nothing else differs.
        let mut stripped = after.clone();
        let before = loose(&original);
        for event in ["SessionStart", "SessionEnd"] {
            let groups = stripped["hooks"][event].as_array_mut().unwrap();
            groups.retain(|g| {
                !g["hooks"][0]["command"]
                    .as_str()
                    .is_some_and(|c| c.ends_with("dogear-hook.exe"))
            });
            if before["hooks"].get(event).is_none() {
                assert!(groups.is_empty());
                stripped["hooks"].as_object_mut().unwrap().remove(event);
            }
        }
        if before.get("hooks").is_none() {
            stripped.as_object_mut().unwrap().remove("hooks");
        }
        assert_eq!(stripped, before, "{original:?}\n{installed}");

        assert_eq!(
            installed.starts_with('\u{feff}'),
            original.starts_with('\u{feff}')
        );
        if original.contains("\r\n") {
            assert_eq!(
                installed.matches('\n').count(),
                installed.matches("\r\n").count(),
                "{installed:?}"
            );
        }
        assert_eq!(
            env.state(),
            HookState::Installed,
            "{original:?}\n{installed}"
        );

        env.uninstall();
        assert_eq!(env.get(), original, "installed was:\n{installed}");
        assert_eq!(env.state(), HookState::Missing);
    }
}

#[test]
fn layout_follows_the_file() {
    let env = env();
    env.put("{\n\t\"model\": \"x\"\n}\n");
    env.install();
    assert!(
        env.get()
            .contains("\n\t\"hooks\": {\n\t\t\"SessionStart\": [\n\t\t\t{"),
        "{}",
        env.get()
    );

    env.put("{\n    \"model\": \"x\"\n}\n");
    env.install();
    assert!(
        env.get()
            .contains("\n    \"hooks\": {\n        \"SessionStart\": ["),
        "{}",
        env.get()
    );

    env.put(r#"{"model":"x"}"#);
    env.install();
    assert!(!env.get().contains('\n'), "{}", env.get());
}

#[test]
fn a_missing_or_empty_file_is_created() {
    for start in [None, Some(""), Some("  \n")] {
        let env = env();
        if let Some(text) = start {
            env.put(text);
        }
        assert_eq!(env.state(), HookState::Missing);
        let shown = preview(&env.paths, HookAction::Install).unwrap();
        assert_eq!(shown.creates, start.is_none());
        let applied = env.install();
        assert_eq!(applied.status.state, HookState::Installed);
        assert_eq!(applied.backup_path.is_some(), start.is_some());
        assert_eq!(ours(&loose(&env.get()), "SessionEnd").len(), 1);
        env.uninstall();
        assert_eq!(loose(&env.get()), json!({}));
    }
}

#[test]
fn uninstall_without_a_file_creates_nothing() {
    let env = env();
    assert_eq!(env.uninstall().backup_path, None);
    assert!(!env.settings().exists());
}

#[test]
fn installing_twice_changes_nothing_the_second_time() {
    let env = env();
    env.put("{\n  \"model\": \"x\"\n}\n");
    env.install();
    let first = env.get();
    assert_eq!(env.install().backup_path, None);
    assert_eq!(env.get(), first);
    assert_eq!(env.backups().len(), 1);
}

fn entry(command: &str) -> String {
    format!(r#"{{ "type": "command", "command": "{command}", "args": [], "timeout": 5 }}"#)
}

#[test]
fn an_entry_with_another_path_is_replaced() {
    let env = env();
    let old = entry("D:/old/dogear-hook.exe");
    let user = r#"{ "type": "command", "command": "mine" }"#;
    env.put(&format!(
        "{{\n  \"hooks\": {{\n    \"SessionStart\": [\n      {{ \"hooks\": [ {old}, {user} ] }}\n    ],\n    \"SessionEnd\": [\n      {{ \"hooks\": [ {user}, {old} ] }},\n      {{ \"hooks\": [ {old} ] }}\n    ],\n    \"Stop\": [ {{ \"hooks\": [ {old} ] }} ]\n  }}\n}}\n"
    ));
    assert_eq!(env.state(), HookState::Outdated);
    env.install();
    let after = loose(&env.get());
    assert_eq!(env.state(), HookState::Installed);
    assert!(!env.get().contains("D:/old"));
    for event in ["SessionStart", "SessionEnd"] {
        assert_eq!(ours(&after, event).len(), 1);
        assert_eq!(after["hooks"][event][0]["hooks"], json!([loose(user)]));
    }
    env.uninstall();
    let after = loose(&env.get());
    assert_eq!(
        after["hooks"]["SessionStart"],
        json!([{"hooks": [loose(user)]}])
    );
    assert_eq!(
        after["hooks"]["SessionEnd"],
        json!([{"hooks": [loose(user)]}])
    );
}

#[test]
fn outdated_states() {
    // Only one event.
    let env = env();
    env.install();
    let mut value = loose(&env.get());
    value["hooks"].as_object_mut().unwrap().remove("SessionEnd");
    env.put(&serde_json::to_string_pretty(&value).unwrap());
    assert_eq!(env.state(), HookState::Outdated);
    env.install();
    assert_eq!(env.state(), HookState::Installed);
    assert_eq!(ours(&loose(&env.get()), "SessionStart").len(), 1);

    // The installed exe differs from the bundled one, then is gone.
    fs::write(&env.paths.bundled_exe, b"hook v2").unwrap();
    assert_eq!(env.state(), HookState::Outdated);
    let text = env.get();
    env.install();
    assert_eq!(env.get(), text);
    assert_eq!(fs::read(env.exe()).unwrap(), b"hook v2");
    assert_eq!(env.state(), HookState::Installed);
    fs::remove_file(env.exe()).unwrap();
    assert_eq!(env.state(), HookState::Outdated);
}

#[test]
fn the_exe_is_copied_and_stays_after_uninstall() {
    let env = env();
    env.install();
    assert_eq!(fs::read(env.exe()).unwrap(), b"hook v1");
    env.uninstall();
    // The plugin of the application runs it too.
    assert_eq!(fs::read(env.exe()).unwrap(), b"hook v1");
}

#[test]
fn without_the_bundled_exe_nothing_is_written() {
    let env = env();
    env.put("{}");
    fs::remove_file(&env.paths.bundled_exe).unwrap();
    assert!(env.run(HookAction::Install).is_err());
    assert_eq!(env.get(), "{}");
    assert!(env.backups().is_empty());
}

#[test]
fn a_file_that_cannot_be_understood_is_left_alone() {
    let bad: &[&[u8]] = &[
        b"{",
        b"[]",
        b"null",
        b"{\"a\":1} x",
        b"{\"a\":1,,}",
        b"{,}",
        b"{a:1}",
        b"{'a':1}",
        b"{\"a\":01}",
        b"{\"a\":\"\x01\"}",
        b"{\"a\":1 \"b\":2}",
        b"{\"a\":\"\xff\"}",
        b"{/* open",
        b"{\"hooks\":[]}",
        b"{\"hooks\":null}",
        b"{\"hooks\":{\"SessionStart\":{}}}",
        b"{\"hooks\":{\"SessionEnd\":\"x\"}}",
        b"{\"hooks\":{},\"hooks\":{}}",
        b"{\"hooks\":{\"SessionStart\":[],\"SessionStart\":[]}}",
    ];
    for bytes in bad {
        let env = env();
        fs::write(env.settings(), bytes).unwrap();
        let shown = status(&env.paths);
        assert_eq!(
            shown.state,
            HookState::Unreadable,
            "{:?}",
            String::from_utf8_lossy(bytes)
        );
        assert!(!shown.detail.is_empty());
        for action in [HookAction::Install, HookAction::Uninstall] {
            assert!(preview(&env.paths, action).is_err());
            assert!(apply(&env.paths, action, "x").is_err());
        }
        assert_eq!(fs::read(env.settings()).unwrap(), *bytes);
        assert!(env.backups().is_empty());
        assert!(!env.exe().exists());
    }
}

#[test]
fn deep_nesting_is_refused_without_a_crash() {
    let env = env();
    env.put(&format!(
        "{{\"a\":{}{}}}",
        "[".repeat(100_000),
        "]".repeat(100_000)
    ));
    assert_eq!(env.state(), HookState::Unreadable);
}

#[test]
fn comments_and_disabled_hooks_are_reported() {
    let env = env();
    env.put("{\n  // c\n  \"disableAllHooks\": true\n}\n");
    let shown = status(&env.paths);
    assert!(shown.hooks_disabled);
    assert!(shown.detail.contains("strict JSON"), "{}", shown.detail);
    env.put("{}");
    let shown = status(&env.paths);
    assert!(!shown.hooks_disabled);
    assert!(!shown.detail.contains("strict JSON"));
}

#[test]
fn a_change_after_the_preview_is_refused() {
    let env = env();
    env.put("{}");
    let shown = preview(&env.paths, HookAction::Install).unwrap();
    env.put("{\"model\":\"x\"}");
    assert!(matches!(
        apply(&env.paths, HookAction::Install, &shown.fingerprint),
        Err(HookError::Changed)
    ));
    assert_eq!(env.get(), "{\"model\":\"x\"}");
    assert!(env.backups().is_empty());

    // A file that appears or disappears counts too.
    let missing = preview_of_missing(&env);
    env.put("");
    assert!(matches!(
        apply(&env.paths, HookAction::Install, &missing),
        Err(HookError::Changed)
    ));
}

fn preview_of_missing(env: &Env) -> String {
    fs::remove_file(env.settings()).unwrap();
    preview(&env.paths, HookAction::Install)
        .unwrap()
        .fingerprint
}

#[test]
fn the_preview_shows_the_change_without_writing() {
    let env = env();
    env.put("{\n  \"a\": 1\n}\n");
    let shown = preview(&env.paths, HookAction::Install).unwrap();
    assert_eq!(env.get(), "{\n  \"a\": 1\n}\n");
    assert!(!env.exe().exists());
    let side = |skip: DiffKind| {
        shown
            .lines
            .iter()
            .filter(|l| l.kind != skip)
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };
    assert_eq!(side(DiffKind::Add), "{\n  \"a\": 1\n}");
    env.install();
    assert_eq!(side(DiffKind::Remove) + "\n", env.get());
    let json = serde_json::to_value(&shown).unwrap();
    assert_eq!(json["action"], "install");
    assert!(json["settingsPath"].is_string());
    assert_eq!(json["lines"][0]["kind"], "same");
}

#[test]
fn the_backup_equals_the_original_and_never_overwrites() {
    let env = env();
    let original = "\u{feff}{\r\n  \"a\": 1\r\n}";
    env.put(original);
    let first = PathBuf::from(env.install().backup_path.unwrap());
    assert_eq!(fs::read_to_string(&first).unwrap(), original);
    assert_eq!(first.parent(), Some(env.paths.claude_dir.as_path()));
    assert!(first
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("settings.json.dogear-backup-"));

    let installed = env.get();
    let second = PathBuf::from(env.uninstall().backup_path.unwrap());
    assert_ne!(first, second);
    assert_eq!(fs::read_to_string(&first).unwrap(), original);
    assert_eq!(fs::read_to_string(&second).unwrap(), installed);
}

#[test]
fn a_read_only_file_is_refused() {
    let env = env();
    env.put("{}");
    let mut permissions = fs::metadata(env.settings()).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(env.settings(), permissions.clone()).unwrap();
    let result = env.run(HookAction::Install);
    assert!(matches!(result, Err(HookError::ReadOnly(_))), "{result:?}");
    assert_eq!(env.get(), "{}");
    assert!(env.backups().is_empty());
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(env.settings(), permissions).unwrap();
}

#[test]
fn a_symlinked_file_is_followed() {
    let env = env();
    let target = env.paths.state_dir.join("real.json");
    fs::write(&target, "{}").unwrap();
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_file(&target, env.settings());
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&target, env.settings());
    if linked.is_err() {
        eprintln!("skipped: this machine does not allow creating symlinks");
        return;
    }
    env.install();
    assert!(fs::symlink_metadata(env.settings())
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        ours(
            &loose(&fs::read_to_string(&target).unwrap()),
            "SessionStart"
        )
        .len(),
        1
    );
    env.uninstall();
    assert_eq!(fs::read_to_string(&target).unwrap(), "{}");

    // A link to nothing must not be replaced by a plain file.
    fs::remove_file(&target).unwrap();
    assert!(env.run(HookAction::Install).is_err());
    assert!(fs::symlink_metadata(env.settings())
        .unwrap()
        .file_type()
        .is_symlink());
}

#[test]
fn the_claude_folder_is_resolved_from_what_is_given() {
    let home = PathBuf::from("H");
    let flag = PathBuf::from("F");
    assert_eq!(resolve_claude_dir(Some(&flag), Some("E"), &home), flag);
    assert_eq!(
        resolve_claude_dir(None, Some("E"), &home),
        PathBuf::from("E")
    );
    assert_eq!(
        resolve_claude_dir(None, Some(""), &home),
        home.join(".claude")
    );
    assert_eq!(resolve_claude_dir(None, None, &home), home.join(".claude"));
}

#[test]
fn a_shell_line_that_only_mentions_the_program_belongs_to_the_user() {
    for command in [
        "C:/tools/notify.cmd & C:/x/dogear-hook.exe",
        "C:/tools/notify.exe && ./dogear-hook.exe",
        "sh -c /c/x/dogear-hook.exe",
        "cat ~/dogear-hook.exe",
        "C:/bin/bash.exe /c/x/dogear-hook.exe",
        "echo done > C:/x/dogear-hook.exe",
    ] {
        let env = env();
        let text = format!(
            r#"{{"hooks":{{"SessionStart":[{{"hooks":[{}]}}]}}}}"#,
            json!({"type": "command", "command": command})
        );
        env.put(&text);
        assert_eq!(env.state(), HookState::Missing, "{command}");
        env.install();
        assert!(env.get().contains(&json!(command).to_string()), "{command}");
        env.uninstall();
        assert_eq!(env.get(), text);
    }
}

#[test]
fn our_entry_is_recognised_by_its_path() {
    for command in [
        "C:/Users/Ana Pop/AppData/DogEar/hook/dogear-hook.exe",
        "C:\\Users\\R&D\\dogear-hook.exe",
        "\"C:/Users/Ana Pop/dogear-hook.exe\"",
        "//server/my share/dogear-hook.exe",
        "D:/x/DogEar-Hook.exe",
        "dogear-hook.exe",
    ] {
        let env = env();
        env.put(&format!(
            r#"{{"hooks":{{"SessionEnd":[{{"hooks":[{}]}}]}}}}"#,
            json!({"type": "command", "command": command})
        ));
        assert_eq!(env.state(), HookState::Outdated, "{command}");
        env.uninstall();
        assert_eq!(env.state(), HookState::Missing, "{command}");
    }
}

#[test]
fn a_repeated_key_in_a_group_does_not_take_the_users_hook_along() {
    let env = env();
    let text = r#"{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"mine"}],"hooks":[{"type":"command","command":"C:/x/dogear-hook.exe"}]}]}}"#;
    env.put(text);
    for action in [HookAction::Install, HookAction::Uninstall] {
        assert!(matches!(env.run(action), Err(HookError::Check(_))));
        assert_eq!(env.get(), text);
    }
}

/// Claude Code may write the file while ours waits for its turn to replace it.
#[cfg(windows)]
#[test]
fn a_change_made_while_the_replace_waits_is_kept() {
    use std::io::{Seek, SeekFrom, Write};
    use std::os::windows::fs::OpenOptionsExt;
    let env = env();
    env.put(r#"{"a":1}"#);
    let fingerprint = preview(&env.paths, HookAction::Install)
        .unwrap()
        .fingerprint;
    // Read and write are shared, delete is not: the file can be read, not replaced.
    let mut holder = fs::OpenOptions::new()
        .write(true)
        .share_mode(3)
        .open(env.settings())
        .unwrap();
    let paths = env.paths.clone();
    let applying = std::thread::spawn(move || apply(&paths, HookAction::Install, &fingerprint));
    let is_temp = |p: PathBuf| p.extension().is_some_and(|e| e == "tmp");
    let temps = || {
        fs::read_dir(&env.paths.claude_dir)
            .unwrap()
            .filter(|e| is_temp(e.as_ref().unwrap().path()))
            .count()
    };
    while temps() == 0 && !applying.is_finished() {
        std::thread::yield_now();
    }
    std::thread::sleep(std::time::Duration::from_millis(60));
    holder.seek(SeekFrom::Start(0)).unwrap();
    holder.write_all(br#"{"b":2}"#).unwrap();
    drop(holder);
    let result = applying.join().unwrap();
    assert_eq!(env.get(), r#"{"b":2}"#);
    assert!(matches!(result, Err(HookError::Changed)), "{result:?}");
    assert_eq!(temps(), 0);
}

/// The entries an installation left under the old name of the application.
fn old_install(env: &Env) -> String {
    env.put("{\n  \"model\": \"x\"\n}\n");
    env.install();
    let old = env.get().replace("dogear-hook.exe", "organisator-hook.exe");
    env.put(&old);
    old
}

#[test]
fn the_hook_of_the_old_name_is_outdated_and_is_replaced() {
    let env = env();
    old_install(&env);
    assert_eq!(env.state(), HookState::Outdated);
    env.install();
    assert_eq!(env.state(), HookState::Installed);
    let text = env.get();
    assert!(!text.contains("organisator"), "{text}");
    assert_eq!(text.matches("dogear-hook.exe").count(), 2);
    env.uninstall();
    assert_eq!(env.get(), "{\n  \"model\": \"x\"\n}\n");
}

#[test]
fn uninstall_removes_the_hooks_of_both_names() {
    let env = env();
    let old = old_install(&env);
    env.uninstall();
    assert_eq!(env.get(), "{\n  \"model\": \"x\"\n}\n");
    // Side by side, as an old version installing after the new one would leave them.
    let ours = format!(r#"{{"type":"command","command":"{}"}}"#, env.command());
    let theirs = ours.replace("dogear-hook.exe", "organisator-hook.exe");
    assert_ne!(old, ours);
    env.put(&format!(
        r#"{{"hooks":{{"SessionStart":[{{"hooks":[{ours},{theirs}]}}],"SessionEnd":[{{"hooks":[{theirs}]}}]}}}}"#
    ));
    assert_eq!(env.state(), HookState::Outdated);
    env.uninstall();
    assert_eq!(env.state(), HookState::Missing);
    assert!(!env.get().contains("-hook.exe"), "{}", env.get());
}
