use dogear_claude::launch::*;

const ID: &str = "11111111-1111-4111-8111-111111111111";

fn claude(template: Option<&'static str>) -> Profile<'static> {
    Profile::Claude {
        command: "cl",
        resume_template: template,
        launch_template: None,
    }
}

fn run(profile: Profile, id: Option<&str>, exists: bool, had: bool) -> Launch {
    decide(&LaunchInput {
        profile,
        session_id: id,
        transcript_exists: exists,
        had_conversation: had,
        claude_args: "",
    })
}

fn launch(command: Option<&str>, resumed: bool, notice: Option<LaunchNotice>) -> Launch {
    Launch {
        command: command.map(String::from),
        resumed,
        notice,
        no_args: false,
    }
}

#[test]
fn the_decision_table() {
    for id in [None, Some(ID)] {
        for exists in [false, true] {
            for had in [false, true] {
                assert_eq!(
                    run(Profile::Plain(None), id, exists, had),
                    launch(None, false, None)
                );
                assert_eq!(
                    run(Profile::Plain(Some("top")), id, exists, had),
                    launch(Some("top"), false, None)
                );
                assert_eq!(
                    run(Profile::Deleted, id, exists, had),
                    launch(None, false, Some(LaunchNotice::ProfileMissing))
                );
            }
        }
    }
    for exists in [false, true] {
        for had in [false, true] {
            assert_eq!(
                run(claude(None), None, exists, had),
                launch(Some("cl"), false, None)
            );
        }
    }
    let resumed = format!("cl --resume {ID}");
    for had in [false, true] {
        assert_eq!(
            run(claude(None), Some(ID), true, had),
            launch(Some(&resumed), true, None)
        );
    }
    assert_eq!(
        run(claude(None), Some(ID), false, true),
        launch(Some("cl"), false, Some(LaunchNotice::SessionMissing))
    );
    assert_eq!(
        run(claude(None), Some(ID), false, false),
        launch(Some("cl"), false, None)
    );
}

#[test]
fn an_id_that_is_not_a_uuid_never_reaches_the_command() {
    for id in ["x; rm -rf .", "", "11111111-1111-4111-8111-11111111111g"] {
        assert_eq!(
            run(claude(None), Some(id), true, true),
            launch(Some("cl"), false, None)
        );
    }
}

#[test]
fn templates() {
    let out = run(
        claude(Some("{command} -r={session_id} {other}")),
        Some(ID),
        true,
        true,
    );
    assert_eq!(out.command.unwrap(), format!("cl -r={ID} {{other}}"));
    // A template that cannot resume falls back to the default one.
    let out = run(claude(Some("{command}")), Some(ID), true, true);
    assert_eq!(out.command.unwrap(), format!("cl --resume {ID}"));
    // One pass: a placeholder inside the command stays.
    assert_eq!(
        substitute("{command}|{session_id}", "{session_id}", Some("i"), ""),
        "{session_id}|i"
    );
    assert_eq!(substitute("{{command}", "c", Some("i"), ""), "{c");
}

const ARGS: &str = "--plugin-dir 'p q'";

/// The command line, and whether the arguments had no place in it.
fn line(
    command: &str,
    launch: Option<&str>,
    resume: Option<&str>,
    resumes: bool,
    args: &str,
) -> (String, bool) {
    let out = decide(&LaunchInput {
        profile: Profile::Claude {
            command,
            resume_template: resume,
            launch_template: launch,
        },
        session_id: resumes.then_some(ID),
        transcript_exists: true,
        had_conversation: true,
        claude_args: args,
    });
    assert_eq!(out.resumed, resumes);
    (out.command.unwrap(), out.no_args)
}

fn has(command: &str) -> (String, bool) {
    (command.into(), false)
}

fn lacks(command: &str) -> (String, bool) {
    (command.into(), true)
}

#[test]
fn the_arguments_go_where_the_templates_say() {
    let start = |launch| line("cl", launch, None, false, ARGS);
    assert_eq!(start(None), has(&format!("cl {ARGS}")));
    assert_eq!(start(Some("{command} -v")), lacks("cl -v"));
    assert_eq!(
        start(Some("x {claude_args} {command}")),
        has(&format!("x {ARGS} cl"))
    );
    // Without `{command}` the default one is used.
    assert_eq!(start(Some("run")), has(&format!("cl {ARGS}")));

    let resume = |template| line("cl", None, template, true, ARGS);
    let default = has(&format!("cl --resume {ID} {ARGS}"));
    assert_eq!(resume(None), default);
    assert_eq!(resume(Some(DEFAULT_RESUME_TEMPLATE)), default);
    // What earlier versions stored.
    assert_eq!(resume(Some(OLD_DEFAULT_RESUME_TEMPLATE)), default);
    assert_eq!(
        resume(Some("{command} -r {session_id}")),
        lacks(&format!("cl -r {ID}"))
    );
}

#[test]
fn the_old_default_is_literal_for_a_launch_without_the_arguments() {
    let resume = |command, launch| {
        line(
            command,
            launch,
            Some(OLD_DEFAULT_RESUME_TEMPLATE),
            true,
            ARGS,
        )
    };
    assert_eq!(
        resume("cl", Some("{command} -v")),
        lacks(&format!("cl --resume {ID}"))
    );
    assert_eq!(
        resume("cl", Some("{command} -v {claude_args}")),
        has(&format!("cl --resume {ID} {ARGS}"))
    );
    assert_eq!(
        resume("cl {claude_args}", Some("{command} -v")),
        has(&format!("cl {ARGS} --resume {ID}"))
    );
}

#[test]
fn a_command_may_place_the_arguments_itself() {
    let command = "cl {claude_args} --x";
    assert_eq!(
        line(command, None, None, false, ARGS),
        has(&format!("cl {ARGS} --x"))
    );
    assert_eq!(
        line(command, None, None, true, ARGS),
        has(&format!("cl {ARGS} --x --resume {ID}"))
    );
    assert_eq!(
        line(command, Some("{command} -v"), None, false, ""),
        has("cl --x -v")
    );
}

#[test]
fn an_empty_marker_takes_the_white_space_before_it() {
    assert_eq!(line("cl", None, None, false, ""), has("cl"));
    assert_eq!(
        line("cl", None, None, true, ""),
        has(&format!("cl --resume {ID}"))
    );
    assert_eq!(
        line("cl", Some("{command} \t {claude_args} -v"), None, false, ""),
        has("cl -v")
    );
}

#[test]
fn notice_codes() {
    assert_eq!(LaunchNotice::ProfileMissing.code(), "profile_missing");
    assert_eq!(LaunchNotice::SessionMissing.code(), "session_missing");
}

#[test]
fn uuid_shape() {
    assert!(is_uuid(ID));
    assert!(is_uuid(&ID.to_uppercase()));
    assert!(!is_uuid(&ID.replace('-', "")));
    assert!(!is_uuid(&format!("{ID} ")));
    assert!(!is_uuid("ă1111111-1111-4111-8111-11111111111"));
}

#[test]
fn folder_names() {
    assert_eq!(encode_folder("F:\\a b\\c.d_e-f"), "F--a-b-c-d-e-f");
    assert_eq!(encode_folder("C:\\țară"), "C---ar-");
    // Two UTF-16 units.
    assert_eq!(encode_folder("a😀"), "a--");
}

#[test]
fn finds_the_transcript() {
    let claude_dir = tempfile::tempdir().unwrap();
    let dir = claude_dir.path();
    let cwd = "C:\\work\\p";
    assert_eq!(find_transcript(dir, None, cwd, ID), None);

    let elsewhere = dir.join("projects").join("zzz").join(format!("{ID}.jsonl"));
    std::fs::create_dir_all(elsewhere.parent().unwrap()).unwrap();
    std::fs::write(&elsewhere, "x").unwrap();
    assert_eq!(find_transcript(dir, None, cwd, ID), Some(elsewhere.clone()));

    let own = dir
        .join("projects")
        .join(encode_folder(cwd))
        .join(format!("{ID}.jsonl"));
    std::fs::create_dir_all(own.parent().unwrap()).unwrap();
    std::fs::write(&own, "x").unwrap();
    assert_eq!(find_transcript(dir, None, cwd, ID), Some(own.clone()));

    let recorded = elsewhere.to_str().unwrap();
    assert_eq!(
        find_transcript(dir, Some(recorded), cwd, ID),
        Some(elsewhere.clone())
    );
    // A recorded path of another session or one that is gone is not believed.
    let other = "22222222-2222-4222-8222-222222222222";
    assert_eq!(find_transcript(dir, Some(recorded), cwd, other), None);
    let gone = dir.join(format!("{ID}.jsonl"));
    assert_eq!(find_transcript(dir, gone.to_str(), cwd, ID), Some(own));
    assert_eq!(find_transcript(dir, None, cwd, "..\\..\\x"), None);
}

#[test]
fn long_paths_match_by_prefix() {
    let claude_dir = tempfile::tempdir().unwrap();
    let cwd = format!("C:\\{}", "a".repeat(250));
    let prefix = &encode_folder(&cwd)[..200];
    let projects = claude_dir.path().join("projects");
    for name in [
        format!("{prefix}-1x2y"),
        format!("{prefix}-zz"),
        "C--aaa".into(),
    ] {
        std::fs::create_dir_all(projects.join(name)).unwrap();
    }
    assert_eq!(project_folders(claude_dir.path(), &cwd).len(), 2);
    assert_eq!(
        project_folders(claude_dir.path(), "C:\\aaa"),
        vec![projects.join("C--aaa")]
    );
    assert!(project_folders(claude_dir.path(), "C:\\none").is_empty());
}
