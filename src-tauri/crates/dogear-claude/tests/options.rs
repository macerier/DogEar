//! Building the command of a profile set up with fields; temp folders only.

use std::fs;
use std::path::Path;

use dogear_claude::capabilities::{parse_help, Capabilities};
use dogear_claude::options::*;
use dogear_claude::profile_files::*;
use dogear_pty::args::{Dialect, Program, Reason};
use serde_json::json;

const ID: &str = "0a1b2c3d-0000-4000-8000-000000000000";

fn options(value: serde_json::Value) -> ClaudeOptions {
    serde_json::from_value(value).unwrap()
}

fn input<'a>(options: &'a ClaudeOptions) -> BuildInput<'a> {
    BuildInput {
        options,
        executable: "",
        files_dir: Path::new(r"C:\state\profiles\p"),
        plugin_dir: Some(Path::new(r"C:\state\plugin")),
        resume_id: None,
        capabilities: None,
    }
}

fn values(built: &Built) -> Vec<&str> {
    built.args.iter().map(|arg| arg.value.as_str()).collect()
}

fn everything() -> ClaudeOptions {
    options(json!({
        "model": "opus",
        "permissionMode": "manual",
        "appendSystemPrompt": "Be \"brief\". 100% $x\n",
        "settings": "\u{feff}{\"env\":{}}",
        "mcp": {"mode": "none"},
        "chrome": false,
        "allowedTools": ["Bash(git *)", "Read"],
        "disallowedTools": ["Write"],
        "addDirs": [r"C:\a b", r"D:\c"],
        "extraArgs": "--effort high --name \"two words\""
    }))
}

#[test]
fn empty_json_is_a_profile_with_nothing_set() {
    let empty = options(json!({}));
    assert_eq!(empty, ClaudeOptions::default());
    assert_eq!(
        options(json!({"mcp": null, "chrome": null, "model": null})),
        empty
    );
    assert_eq!(options(json!({"mcp": {}})).mcp, Some(Mcp::default()));
    assert!(check(&empty).is_empty());
    let built = build(&input(&empty)).unwrap();
    assert_eq!(built.executable, "claude");
    assert_eq!(values(&built), ["--plugin-dir", r"C:\state\plugin"]);
    assert!(built.files.is_empty());
    let text = serde_json::to_value(everything()).unwrap();
    assert_eq!(options(text.clone()), everything());
    assert_eq!(text["permissionMode"], "manual");
    assert_eq!(text["addDirs"][1], r"D:\c");
}

#[test]
fn the_arguments_come_in_order_with_files_for_long_texts() {
    let options = everything();
    let mut with_id = input(&options);
    with_id.resume_id = Some(ID);
    let built = build(&with_id).unwrap();
    let names: Vec<&str> = built.files.iter().map(|f| f.name.as_str()).collect();
    let path = |name: &str| format!(r"C:\state\profiles\p\{name}");
    assert!(names[0].starts_with("system-prompt-") && names[0].ends_with(".md"));
    assert!(names[1].starts_with("settings-") && names[1].ends_with(".json"));
    assert!(names[2].starts_with("mcp-"));
    assert_eq!(built.files[1].content, "{\"env\":{}}", "no BOM");
    assert_eq!(built.files[2].content, "{\"mcpServers\":{}}");
    assert_eq!(
        values(&built),
        [
            "--model",
            "opus",
            "--permission-mode",
            "manual",
            "--append-system-prompt-file",
            &path(names[0]),
            "--settings",
            &path(names[1]),
            &format!("--mcp-config={}", path(names[2])),
            "--strict-mcp-config",
            "--no-chrome",
            "--allowedTools=Bash(git *)",
            "--allowedTools=Read",
            "--disallowedTools=Write",
            r"--add-dir=C:\a b",
            r"--add-dir=D:\c",
            "--plugin-dir",
            r"C:\state\plugin",
            "--resume",
            ID,
            "--effort",
            "high",
            "--name",
            "two words",
        ]
    );
    let file_of = |text: &str| files(&options_with_prompt(text), None)[0].name.clone();
    assert_eq!(file_of("a"), file_of("a"));
    assert_ne!(file_of("a"), file_of("b"));
    with_id.resume_id = Some("x & y");
    assert_eq!(build(&with_id).unwrap_err().kind, ProblemKind::BadSessionId);
}

fn options_with_prompt(text: &str) -> ClaudeOptions {
    options(json!({ "appendSystemPrompt": text }))
}

#[test]
fn an_mcp_file_is_used_alone() {
    let given = options(json!({"mcp": {"mode": "file", "file": r"C:\m.json"}}));
    let built = build(&input(&given)).unwrap();
    assert_eq!(
        values(&built)[..2],
        [r"--mcp-config=C:\m.json", "--strict-mcp-config"]
    );
    assert!(built.files.is_empty());
}

#[test]
fn extra_arguments_are_split_at_spaces() {
    let split = |text: &str| split_args(text);
    let is = |text: &str, expected: &[&str]| {
        assert_eq!(split(text).unwrap(), expected, "{text}");
    };
    is("", &[]);
    is("  \t ", &[]);
    is("a  b\nc", &["a", "b", "c"]);
    is(r#"--x "a b" "" c"d e"f"#, &["--x", "a b", "", "cd ef"]);
    is(r#"\"q\" "say \"hi\"""#, &["\"q\"", "say \"hi\""]);
    is(
        r"C:\a\b \\server\s end\",
        &[r"C:\a\b", r"\\server\s", r"end\"],
    );
    is(r#""C:\a b\\" x"#, &[r"C:\a b\", "x"]);
    for text in ["\"a", "a \"b", r#""a\""#] {
        assert_eq!(split(text), None, "{text}");
    }
}

#[test]
fn conflicts_and_mistakes_are_errors() {
    let extra = |text: &str| check(&options(json!({ "extraArgs": text })));
    let conflict = |text: &str, argument: &str, instead: Option<Field>| {
        let found = extra(text);
        assert_eq!(found.len(), 1, "{text}");
        assert_eq!(
            found[0].kind,
            ProblemKind::Conflict {
                argument: argument.into(),
                instead
            },
            "{text}"
        );
        assert!(!found[0].is_warning());
    };
    conflict("--settings x.json", "--settings", Some(Field::Settings));
    conflict("--model=opus", "--model", Some(Field::Model));
    conflict(
        "--allowed-tools Bash",
        "--allowed-tools",
        Some(Field::AllowedTools),
    );
    conflict(
        "--disallowedTools=Bash",
        "--disallowedTools",
        Some(Field::DisallowedTools),
    );
    conflict(
        "--strict-mcp-config",
        "--strict-mcp-config",
        Some(Field::Mcp),
    );
    conflict("--no-chrome", "--no-chrome", Some(Field::Chrome));
    for argument in [
        "-r",
        "--resume",
        "-c",
        "--continue",
        "--session-id",
        "--fork-session",
        "-p",
        "--print",
        "--bg",
        "--background",
        "-rabc",
    ] {
        conflict(argument, argument, None);
    }
    assert!(extra("-n name --effort low -d --plugin-dir x").is_empty());
    let message = extra("--add-dir x")[0].to_string();
    assert_eq!(
        message,
        "Extra arguments: --add-dir has its own field. Use \"Additional folders\"."
    );

    let one = |value: serde_json::Value, field: Field, kind: ProblemKind| {
        let given = options(value);
        assert_eq!(
            check(&given),
            [Problem {
                field,
                kind: kind.clone()
            }]
        );
        assert_eq!(build(&input(&given)).unwrap_err().kind, kind);
    };
    for text in ["[1]", "\"x\"", "{", "{} x", "// c\n{}"] {
        one(
            json!({ "settings": text }),
            Field::Settings,
            ProblemKind::SettingsNotObject,
        );
    }
    one(
        json!({"addDirs": ["a", " "]}),
        Field::AddDirs,
        ProblemKind::EmptyEntry,
    );
    one(
        json!({"allowedTools": [""]}),
        Field::AllowedTools,
        ProblemKind::EmptyEntry,
    );
    one(
        json!({"mcp": {"mode": "file"}}),
        Field::Mcp,
        ProblemKind::NoMcpFile,
    );
    one(
        json!({"extraArgs": "\"a"}),
        Field::ExtraArgs,
        ProblemKind::UnclosedQuote,
    );
}

#[test]
fn what_stops_the_hooks_is_a_warning() {
    let given = options(json!({
        "settings": "{\"disableAllHooks\": true}",
        "extraArgs": "--bare --safe-mode"
    }));
    let built = build(&input(&given)).unwrap();
    let kinds: Vec<_> = built.warnings.iter().map(|w| w.kind.clone()).collect();
    assert_eq!(
        kinds,
        [
            ProblemKind::DisableAllHooks,
            ProblemKind::Bare,
            ProblemKind::SafeMode
        ]
    );
    assert!(built.warnings[1].to_string().contains("ANTHROPIC_API_KEY"));
    assert!(check(&options(
        json!({"settings": "{\"disableAllHooks\": false}"})
    ))
    .is_empty());
}

#[test]
fn claude_is_not_started_without_an_option_it_does_not_have() {
    let help = include_str!("fixtures/claude-help.txt");
    let mut known = parse_help(help).unwrap();
    known.version = Some((2, 1, 358));
    let run = |value: serde_json::Value, known: &dogear_claude::capabilities::Capabilities| {
        let given = options(value);
        let mut input = input(&given);
        input.capabilities = Some(known);
        build(&input).map(|built| {
            built
                .args
                .iter()
                .map(|a| a.value.clone())
                .collect::<Vec<_>>()
        })
    };
    assert!(run(serde_json::to_value(everything()).unwrap(), &known).is_ok());
    let mode =
        |mode: &str, known| run(json!({ "permissionMode": mode }), known).map(|a| a[1].clone());
    assert_eq!(mode("manual", &known).unwrap(), "manual");
    assert_eq!(mode("default", &known).unwrap(), "default");
    assert!(matches!(
        mode("other", &known).unwrap_err().kind,
        ProblemKind::UnsupportedMode { .. }
    ));
    let mut old = known.clone();
    old.permission_modes.retain(|m| m != "manual");
    assert_eq!(mode("manual", &old).unwrap(), "default");
    old.options.remove("--disallowedTools");
    let problem = run(json!({"disallowedTools": ["Bash"]}), &old).unwrap_err();
    assert_eq!(problem.field, Field::DisallowedTools);
    assert_eq!(
        problem.to_string(),
        "Disallowed tools: Claude Code 2.1.358 does not have --disallowedTools."
    );
    old.hidden
        .insert("--append-system-prompt-file".into(), false);
    assert!(run(json!({"appendSystemPrompt": "x"}), &old).is_err());
    assert!(run(json!({"model": "opus"}), &old).is_ok());
}

#[test]
fn the_line_is_written_for_the_shell() {
    let given = options(json!({
        "model": "opus",
        "addDirs": [r"C:\a b"],
        "extraArgs": "--verbose"
    }));
    let built = build(&input(&given)).unwrap();
    let text = |dialect| line(&built, dialect, Program::Exe).unwrap();
    let pwsh = text(Dialect::Pwsh);
    assert_eq!(
        pwsh.text,
        r"claude --model 'opus' '--add-dir=C:\a b' --plugin-dir 'C:\state\plugin' --verbose"
    );
    assert!(!pwsh.typed);
    let cmd = text(Dialect::Cmd);
    assert_eq!(
        cmd.text,
        r#"claude --model ^"opus^" ^"--add-dir=C:\a b^" --plugin-dir ^"C:\state\plugin^" --verbose"#
    );
    assert!(cmd.typed);
    assert_eq!(
        text(Dialect::Posix).text,
        "claude --model 'opus' '--add-dir=C:/a b' --plugin-dir 'C:/state/plugin' --verbose"
    );
    let plain = options(json!({"chrome": true}));
    let mut bare = input(&plain);
    bare.plugin_dir = None;
    bare.executable = r"C:\x y\claude.exe";
    let built = build(&bare).unwrap();
    let pwsh = line(&built, Dialect::Pwsh, Program::Exe).unwrap();
    assert_eq!(pwsh.text, r"& 'C:\x y\claude.exe' --chrome");

    let risky = options(json!({"allowedTools": ["Bash(echo %X%)"]}));
    let built = build(&input(&risky)).unwrap();
    assert!(line(&built, Dialect::Cmd, Program::Exe).is_ok());
    let problem = line(&built, Dialect::Cmd, Program::Script).unwrap_err();
    assert_eq!(problem.field, Field::AllowedTools);
    assert!(matches!(
        problem.kind,
        ProblemKind::Refused(r) if r.reason == Reason::Character('%')
    ));
    let long = options(json!({"model": "m".repeat(9000)}));
    let built = build(&input(&long)).unwrap();
    assert_eq!(
        line(&built, Dialect::Cmd, Program::Exe).unwrap_err().kind,
        ProblemKind::LineTooLong
    );
}

#[test]
fn files_are_written_when_they_differ_and_removed_when_unused() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path();
    let first = files(&everything(), None);
    write_files(state, ID, &first).unwrap();
    let folder = profile_dir(state, ID);
    for file in &first {
        assert_eq!(
            fs::read(folder.join(&file.name)).unwrap(),
            file.content.as_bytes()
        );
    }
    let prompt = folder.join(&first[0].name);
    let written = fs::metadata(&prompt).unwrap().modified().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(50));
    write_files(state, ID, &first).unwrap();
    assert_eq!(fs::metadata(&prompt).unwrap().modified().unwrap(), written);
    fs::write(&prompt, "changed by hand").unwrap();
    write_files(state, ID, &first).unwrap();
    assert_eq!(fs::read(&prompt).unwrap(), first[0].content.as_bytes());

    let second = files(&options_with_prompt("new"), None);
    write_files(state, ID, &second).unwrap();
    write_files(state, "gone", &second).unwrap();
    write_files(state, "gone-but-used", &second).unwrap();
    let kept = [folder.join("notes.md"), folder.join("settings-x.json")];
    let outside = [
        state.join(&first[0].name),
        state.join("profiles").join(&first[0].name),
        profile_dir(state, "gone-but-used").join("mine.txt"),
    ];
    for file in kept.iter().chain(&outside) {
        fs::write(file, "x").unwrap();
    }
    clean_up(state, &[(ID, &second)]).unwrap();
    assert!(folder.join(&second[0].name).is_file());
    for file in &first {
        assert!(!folder.join(&file.name).exists());
    }
    assert!(kept.iter().chain(&outside).all(|file| file.is_file()));
    assert!(!profile_dir(state, "gone").exists());
    assert!(!profile_dir(state, "gone-but-used")
        .join(&second[0].name)
        .exists());
    clean_up(&state.join("nothing"), &[]).unwrap();
}

#[test]
fn an_id_cannot_leave_the_profiles_folder() {
    for plain in [ID, "claude", "a_b-1"] {
        assert_eq!(folder_name(plain), plain);
    }
    let odd = [
        "..",
        ".",
        "",
        r"a\..\..\b",
        "a/b",
        "C:",
        "con",
        "com1",
        "A",
        "a. ",
        &"x".repeat(300),
    ];
    let mut names: Vec<String> = odd.iter().map(|id| folder_name(id)).collect();
    for name in &names {
        assert!(!name.contains(['\\', '/', ':', '.']), "{name}");
        assert!(name.len() < 64, "{name}");
        assert!(name.contains('~'), "{name}");
    }
    names.push(folder_name("a"));
    let mut unique = names.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), names.len());
}

#[test]
fn a_problem_names_the_field_as_the_form_does() {
    let form = include_str!("../../../../src/components/ClaudeFields.svelte");
    for field in [
        Field::Executable,
        Field::Model,
        Field::PermissionMode,
        Field::AppendSystemPrompt,
        Field::Settings,
        Field::Mcp,
        Field::Chrome,
        Field::AllowedTools,
        Field::DisallowedTools,
        Field::AddDirs,
        Field::ExtraArgs,
    ] {
        let label = format!("<span>{}</span>", field.label());
        assert!(form.contains(&label), "{label} is not in the form");
    }
}

#[test]
fn what_hides_behind_two_dashes_is_still_seen() {
    let extra = |text: &str| check(&options(json!({ "extraArgs": text })));
    for text in [
        "--name -- --resume x",
        "-- --resume x",
        "--name x -- --settings y.json",
    ] {
        let found = extra(text);
        assert!(
            found
                .iter()
                .any(|p| matches!(p.kind, ProblemKind::Conflict { .. })),
            "{text}: {found:?}"
        );
    }
}

#[test]
fn what_moves_the_session_and_loose_text_are_warnings() {
    let extra = |text: &str| check(&options(json!({ "extraArgs": text })));
    for (text, name) in [
        ("--from-pr 12", "--from-pr"),
        ("--worktree", "--worktree"),
        ("--worktree=a", "--worktree"),
        ("-w name", "-w"),
        ("--teleport", "--teleport"),
        ("--cloud \"fix it\"", "--cloud"),
    ] {
        let found = extra(text);
        assert_eq!(found.len(), 1, "{text}: {found:?}");
        assert_eq!(found[0].kind, ProblemKind::MovesSession(name.into()));
        assert!(found[0].is_warning());
    }
    for text in [
        "hello",
        "\"fix the tests\"",
        "--verbose hello",
        "--name x hello",
        "--name=x hello",
        "-nx hello",
        "-- hello",
    ] {
        let found = extra(text);
        assert_eq!(found.len(), 1, "{text}: {found:?}");
        assert_eq!(found[0].kind, ProblemKind::PositionalText, "{text}");
        assert!(found[0].is_warning());
    }
    for text in [
        "--name x",
        "--tools Read Edit",
        "--debug api --verbose",
        "-n x",
        "--effort=high",
        "--verbose --",
    ] {
        assert!(extra(text).is_empty(), "{text}: {:?}", extra(text));
    }
}

#[test]
fn the_interface_is_a_variable_the_profile_can_override() {
    let variable = |value: serde_json::Value, names: &[&str], version: Option<(u32, u32, u32)>| {
        let mut known = parse_help(include_str!("fixtures/claude-help.txt")).unwrap();
        known.version = version;
        let names = names.iter().copied();
        interface_variable(&options(value), names, Some(&known)).map(|(name, value)| {
            assert_eq!(name, "CLAUDE_CODE_NO_FLICKER");
            value
        })
    };
    let full = || json!({"interface": "fullscreen"});
    let tried = Some((2, 1, 358));
    assert_eq!(variable(full(), &[], tried).as_deref(), Some("1"));
    let classic = json!({"interface": "classic"});
    assert_eq!(
        variable(classic, &[], Some((3, 0, 0))).as_deref(),
        Some("0")
    );
    assert_eq!(variable(json!({}), &[], tried), None);
    assert_eq!(
        variable(full(), &["claude_code_no_flicker"], tried),
        None,
        "what was typed wins"
    );
    assert_eq!(variable(full(), &[], Some((2, 1, 357))), None);
    assert_eq!(variable(full(), &[], None).as_deref(), Some("1"));
    assert!(interface_variable(&options(full()), [].into_iter(), None).is_some());

    // It is no argument, and an old Claude Code is still started.
    let given = options(full());
    let mut old = parse_help(include_str!("fixtures/claude-help.txt")).unwrap();
    old.version = Some((2, 1, 200));
    let mut input = input(&given);
    input.capabilities = Some(&old);
    assert_eq!(
        values(&build(&input).unwrap()),
        ["--plugin-dir", r"C:\state\plugin"]
    );

    assert_eq!(
        serde_json::to_value(&given).unwrap()["interface"],
        "fullscreen"
    );
    assert!(serde_json::to_value(ClaudeOptions::default())
        .unwrap()
        .get("interface")
        .is_none());
}

#[test]
fn the_shell_for_commands_is_merged_into_the_one_settings_file() {
    let written = |value: serde_json::Value, version: Option<(u32, u32, u32)>| {
        let mut known = parse_help(include_str!("fixtures/claude-help.txt")).unwrap();
        known.version = version;
        files(&options(value), Some(&known))
            .into_iter()
            .map(|file| file.content)
            .collect::<Vec<_>>()
    };
    let parsed = |value: serde_json::Value| -> serde_json::Value {
        let found = written(value, Some((2, 1, 358)));
        assert_eq!(found.len(), 1, "{found:?}");
        serde_json::from_str(&found[0]).unwrap()
    };
    assert!(written(json!({}), None).is_empty());
    let text = "{ \"env\": {\"A\": \"b\"} }";
    assert_eq!(written(json!({ "settings": text }), None), [text]);

    assert_eq!(
        parsed(json!({"commandShell": "bash"})),
        json!({"defaultShell": "bash"})
    );
    assert_eq!(
        parsed(json!({"commandShell": "powershell"})),
        json!({"defaultShell": "powershell", "env": {"CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"}})
    );
    let theirs =
        r#"{"defaultShell":"bash","x":[1],"env":{"A":"b","claude_code_use_powershell_tool":"0"}}"#;
    assert_eq!(
        parsed(json!({"commandShell": "powershell", "settings": theirs})),
        json!({"defaultShell": "powershell", "x": [1],
            "env": {"A": "b", "CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"}})
    );
    // Bash leaves the variables as they are.
    assert_eq!(
        parsed(json!({"commandShell": "bash", "settings": theirs}))["env"],
        json!({"A": "b", "claude_code_use_powershell_tool": "0"})
    );

    for (bad, kind) in [
        ("[", ProblemKind::SettingsNotObject),
        (r#"{"env":[1]}"#, ProblemKind::EnvNotObject),
    ] {
        for shell in ["bash", "powershell"] {
            let value = json!({"commandShell": shell, "settings": bad});
            let found = check(&options(value.clone()));
            assert_eq!(found.len(), 1, "{bad}: {found:?}");
            assert_eq!(found[0].kind, kind);
            assert!(!found[0].is_warning());
            assert_eq!(written(value.clone(), None), [bad], "nothing is lost");
            assert!(build(&input(&options(value))).is_err());
        }
    }
    assert!(check(&options(json!({"settings": r#"{"env":[1]}"#}))).is_empty());

    // An older Claude Code is started, without it.
    let old = Some((2, 1, 357));
    let odd = options(json!({"commandShell": "bash", "settings": r#"{"env":[1]}"#}));
    let known = Capabilities {
        version: old,
        options: ["--settings", "--plugin-dir"].map(String::from).into(),
        ..Capabilities::default()
    };
    assert!(check_for(&odd, Some(&known)).is_empty());
    let mut older = input(&odd);
    older.capabilities = Some(&known);
    assert!(build(&older).is_ok());
    assert!(written(json!({"commandShell": "powershell"}), old).is_empty());
    assert_eq!(
        written(json!({"commandShell": "powershell", "settings": text}), old),
        [text]
    );
}

#[test]
fn the_shell_for_commands_is_left_out_when_not_chosen_and_read_from_old_files() {
    let none = serde_json::to_value(ClaudeOptions::default()).unwrap();
    assert!(none.get("commandShell").is_none());
    assert_eq!(options(json!({"model": "opus"})).command_shell, None);
    assert_eq!(options(json!({"commandShell": "zsh"})).command_shell, None);
    let given = options(json!({"commandShell": "powershell"}));
    assert_eq!(
        serde_json::to_value(&given).unwrap()["commandShell"],
        "powershell"
    );
}
