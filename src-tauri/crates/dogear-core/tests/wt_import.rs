use std::fs;

use dogear_core::model::{ColorScheme, Settings};
use dogear_core::{apply_import, builtin_schemes, find_wt_settings, import_appearance, Appearance};
use serde_json::{json, Value};

const PROFILE: &str = "{11111111-2222-3333-4444-555555555555}";

fn import(text: &str) -> Appearance {
    import_appearance(text, &Settings::default()).expect(text)
}

/// A file whose default profile holds `profile` over `defaults`.
fn file(defaults: Value, mut profile: Value) -> String {
    profile["guid"] = PROFILE.into();
    profile["name"] = "Mine".into();
    json!({
        "defaultProfile": PROFILE,
        "profiles": { "defaults": defaults, "list": [ {"guid": "{0}", "name": "Other"}, profile ] },
    })
    .to_string()
}

fn builtin(name: &str) -> ColorScheme {
    builtin_schemes()
        .into_iter()
        .find(|s| s.name == name)
        .unwrap()
}

/// A scheme as Windows Terminal writes it.
fn wt_scheme(name: &str, background: &str) -> Value {
    let mut scheme = json!({ "name": name, "background": background, "foreground": "#ABC" });
    for key in [
        "black",
        "red",
        "green",
        "yellow",
        "blue",
        "purple",
        "cyan",
        "white",
        "brightBlack",
        "brightRed",
        "brightGreen",
        "brightYellow",
        "brightBlue",
        "brightPurple",
        "brightCyan",
        "brightWhite",
    ] {
        scheme[key] = "#010203".into();
    }
    scheme
}

#[test]
fn a_file_without_appearance_gives_what_windows_terminal_shows() {
    for text in ["{}", r#"{"profiles":{"list":[]}}"#, r#"{"profiles":[]}"#] {
        let found = import(text);
        assert_eq!(found.font_family, Settings::default().font_family);
        assert_eq!(found.font_size, 16.0);
        assert_eq!(found.font_weight, "normal");
        assert_eq!(found.color_scheme, "Campbell");
        assert_eq!(found.cursor_shape, "bar");
        assert!(!found.copy_on_select);
        assert_eq!(found.scheme, None);
    }
}

#[test]
fn comments_trailing_commas_and_a_bom_are_read() {
    let text = "\u{FEFF}// a comment\n{ /* another */ \"copyOnSelect\": true, \"profiles\": { \"defaults\": { \"font\": { \"size\": 9, }, }, }, }\n";
    let found = import(text);
    assert_eq!((found.copy_on_select, found.font_size), (true, 12.0));
}

#[test]
fn a_broken_file_gives_nothing() {
    for text in ["", "{", "[1]", "null", "{\"a\":1} x"] {
        assert_eq!(
            import_appearance(text, &Settings::default()),
            None,
            "{text}"
        );
    }
}

#[test]
fn the_default_profile_wins_over_the_defaults_by_guid_or_name() {
    let text = file(
        json!({"font": {"face": "Consolas", "size": 9, "weight": "bold"}, "cursorShape": "underscore"}),
        json!({"font": {"face": "JetBrains Mono"}}),
    );
    let found = import(&text);
    assert_eq!(
        found.font_family,
        "JetBrains Mono, Cascadia Mono, Consolas, monospace"
    );
    assert_eq!(
        (found.font_size, found.font_weight.as_str()),
        (12.0, "bold")
    );
    assert_eq!(found.cursor_shape, "underline");
    let by_name = text.replace(
        &format!("\"defaultProfile\":\"{PROFILE}\""),
        "\"defaultProfile\":\"Mine\"",
    );
    assert_eq!(import(&by_name), found);
    let upper = text.replace(
        &format!("\"defaultProfile\":\"{PROFILE}\""),
        &format!("\"defaultProfile\":\"{}\"", PROFILE.to_uppercase()),
    );
    assert_eq!(import(&upper), found);
}

#[test]
fn the_old_font_fields_are_read() {
    let found = import(&file(
        json!({"fontFace": "Consolas", "fontSize": 12, "fontWeight": "semi-bold"}),
        json!({"fontSize": 15}),
    ));
    assert_eq!(found.font_family, "Consolas, Cascadia Mono, monospace");
    assert_eq!((found.font_size, found.font_weight.as_str()), (20.0, "600"));
}

#[test]
fn weights_and_cursor_shapes_become_ours() {
    for (theirs, ours) in [
        (json!("thin"), "100"),
        (json!("semi-light"), "normal"),
        (json!("normal"), "normal"),
        (json!(700), "bold"),
        (json!(950), "900"),
        (json!("heavy"), "normal"),
    ] {
        let found = import(&file(json!({}), json!({"font": {"weight": theirs}})));
        assert_eq!(found.font_weight, ours, "{theirs}");
    }
    for (theirs, ours) in [
        ("bar", "bar"),
        ("vintage", "underline"),
        ("doubleUnderscore", "underline"),
        ("filledBox", "block"),
        ("emptyBox", "block"),
    ] {
        let found = import(&file(json!({}), json!({ "cursorShape": theirs })));
        assert_eq!(found.cursor_shape, ours, "{theirs}");
    }
}

#[test]
fn names_that_css_cannot_take_bare_are_quoted() {
    let found = import(&file(
        json!({}),
        json!({"font": {"face": "3270 Font, 'My, Font'"}}),
    ));
    assert!(
        found.font_family.starts_with("\"3270 Font\", "),
        "{}",
        found.font_family
    );
}

#[test]
fn a_scheme_pair_means_the_dark_one() {
    let found = import(&file(
        json!({}),
        json!({"colorScheme": {"light": "One Half Light", "dark": "One Half Dark"}}),
    ));
    assert_eq!(found.color_scheme, "One Half Dark");
}

#[test]
fn an_own_scheme_comes_with_its_colors() {
    let text = json!({
        "profiles": { "defaults": { "colorScheme": "Mine" } },
        "schemes": [ wt_scheme("Mine", "#102030") ],
    });
    let found = import(&text.to_string());
    assert_eq!(found.color_scheme, "Mine");
    let scheme = found.scheme.unwrap();
    assert_eq!(scheme.background, "#102030");
    assert_eq!(scheme.foreground, "#aabbcc");
    assert_eq!(scheme.cursor, "#ffffff");
    assert_eq!(scheme.selection, "#ffffff");
    assert_eq!(scheme.bright_white, "#010203");
}

#[test]
fn the_colors_of_a_profile_override_the_scheme() {
    let found = import(&file(
        json!({"background": "#000001", "cursorColor": "#000002"}),
        json!({"foreground": "#000003", "selectionBackground": "#000004", "cursorColor": "#000005"}),
    ));
    assert_eq!(found.color_scheme, "Campbell (Windows Terminal)");
    let scheme = found.scheme.unwrap();
    let campbell = builtin("Campbell");
    assert_eq!(scheme.background, "#000001");
    assert_eq!(scheme.foreground, "#000003");
    assert_eq!(scheme.cursor, "#000005");
    assert_eq!(scheme.selection, "#000004");
    assert_eq!(scheme.red, campbell.red);
    // An override that changes nothing is no new scheme.
    let same = import(&file(json!({}), json!({"background": "#0C0C0C"})));
    assert_eq!(
        (same.color_scheme.as_str(), same.scheme),
        ("Campbell", None)
    );
}

#[test]
fn an_unknown_scheme_name_and_an_incomplete_scheme_show_as_dogear() {
    let text = json!({
        "profiles": { "defaults": { "colorScheme": "Half" } },
        "schemes": [ {"name": "Half", "background": "#000000"}, 7 ],
    });
    for text in [
        text.to_string(),
        file(json!({"colorScheme": "Nope"}), json!({})),
    ] {
        let found = import(&text);
        assert_eq!(
            (found.color_scheme.as_str(), found.scheme),
            ("DogEar", None)
        );
    }
}

#[test]
fn values_of_the_wrong_type_fall_to_the_next_layer() {
    let found = import(&file(
        json!({"font": {"size": 9}, "cursorShape": "underscore", "colorScheme": "Vintage"}),
        json!({
            "font": {"face": 3, "size": "big", "weight": []},
            "fontSize": -4,
            "cursorShape": 1,
            "colorScheme": {"light": "Tango Light"},
            "background": "red",
        }),
    ));
    assert_eq!(found.font_size, 12.0);
    assert_eq!(found.cursor_shape, "underline");
    assert_eq!(found.color_scheme, "Vintage");
    assert_eq!(found.font_family, Settings::default().font_family);
    let odd = r#"{"profiles":5,"schemes":{},"copyOnSelect":"yes","defaultProfile":8}"#;
    assert_eq!(import(odd), import("{}"));
    // Kept within our limits.
    assert_eq!(
        import(&file(json!({}), json!({"fontSize": 500}))).font_size,
        72.0
    );
}

#[test]
fn an_import_changes_only_what_is_still_at_the_default() {
    let found = import(&file(
        json!({"background": "#000001"}),
        json!({"font": {"face": "Consolas", "size": 9}}),
    ));
    let mut settings = Settings {
        font_size: 20.0,
        cursor_shape: "underline".into(),
        ..Settings::default()
    };
    apply_import(&mut settings, &found);
    assert_eq!(settings.font_size, 20.0);
    assert_eq!(settings.cursor_shape, "underline");
    assert_eq!(settings.font_family, found.font_family);
    assert_eq!(settings.color_scheme, found.color_scheme);
    assert_eq!(settings.custom_schemes, [found.scheme.clone().unwrap()]);

    let mut chosen = Settings {
        color_scheme: "Vintage".into(),
        ..Settings::default()
    };
    apply_import(&mut chosen, &found);
    assert_eq!(chosen.color_scheme, "Vintage");
    assert!(chosen.custom_schemes.is_empty());
}

#[test]
fn the_file_is_found_in_the_order_of_the_installations() {
    let local = tempfile::tempdir().unwrap();
    assert_eq!(find_wt_settings(local.path()), None);
    let places = [
        r"Microsoft\Windows Terminal",
        r"Packages\Microsoft.WindowsTerminalCanary_8wekyb3d8bbwe\LocalState",
        r"Packages\Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe\LocalState",
        r"Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState",
    ];
    // Each one added wins over those before it.
    for place in places {
        let folder = local.path().join(place);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("settings.json"), "{}").unwrap();
        assert_eq!(
            find_wt_settings(local.path()),
            Some(folder.join("settings.json"))
        );
    }
}

#[test]
fn the_built_in_schemes_are_complete() {
    let schemes = builtin_schemes();
    assert_eq!(schemes[0].name, "DogEar");
    for name in [
        "Campbell",
        "Campbell Powershell",
        "One Half Dark",
        "Tango Light",
        "Vintage",
    ] {
        builtin(name);
    }
    for scheme in &schemes {
        let value = serde_json::to_value(scheme).unwrap();
        for (key, color) in value.as_object().unwrap() {
            let color = color.as_str().unwrap();
            assert!(
                key == "name" || (color.len() == 7 && color.starts_with('#')),
                "{key} {color}"
            );
        }
    }
}
