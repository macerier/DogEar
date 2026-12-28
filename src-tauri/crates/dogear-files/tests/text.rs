use std::fs;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use dogear_files::{open, save, stamp, Encoding, Eol, Opened, OpenedText, ReadOnly, SaveResult};
use dogear_files::{TextFormat, EDIT_LIMIT, OPEN_LIMIT};

fn text_of(path: &Path) -> OpenedText {
    match open(path).unwrap() {
        Opened::Text(text) => text,
        other => panic!("not text: {other:?}"),
    }
}

fn plain() -> TextFormat {
    TextFormat {
        encoding: Encoding::Utf8,
        eol: Eol::Lf,
        odd_breaks: vec![],
    }
}

fn assert_round_trip(dir: &Path, bytes: &[u8]) {
    let path = dir.join("round.txt");
    fs::write(&path, bytes).unwrap();
    let Opened::Text(opened) = open(&path).unwrap() else {
        return;
    };
    assert!(!opened.text.contains('\r'), "{bytes:?}");
    let saved = save(&path, &opened.text, &opened.format, Some(&opened.stamp)).unwrap();
    assert!(matches!(saved, SaveResult::Saved { .. }), "{saved:?}");
    assert_eq!(fs::read(&path).unwrap(), bytes, "{opened:?}");
}

#[test]
fn encodings_are_recognised_and_written_back_byte_for_byte() {
    let dir = tempfile::tempdir().unwrap();
    let cases: &[(&[u8], Encoding, &str)] = &[
        (b"ab\xc8\x99\n", Encoding::Utf8, "ab\u{219}\n"),
        (b"\xef\xbb\xbfab", Encoding::Utf8Bom, "ab"),
        (b"\xff\xfea\0\n\0", Encoding::Utf16Le, "a\n"),
        (b"\xfe\xff\0a\0\r\0\n", Encoding::Utf16Be, "a\n"),
        (
            b"caf\xe9 \x80\x81",
            Encoding::Windows1252,
            "caf\u{e9} \u{20ac}\u{81}",
        ),
        (b"", Encoding::Utf8, ""),
    ];
    for (bytes, encoding, text) in cases {
        let path = dir.path().join("e.txt");
        fs::write(&path, bytes).unwrap();
        let opened = text_of(&path);
        assert_eq!(
            (opened.format.encoding, opened.text.as_str()),
            (*encoding, *text)
        );
        assert_round_trip(dir.path(), bytes);
    }
}

#[test]
fn every_byte_value_and_every_mix_of_breaks_survives_a_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let all: Vec<u8> = (1..=255).collect();
    assert_round_trip(dir.path(), &all);
    // Every string of up to five of these units.
    let units: [&[u8]; 4] = [b"a", b"\r", b"\n", b"\xe9"];
    let mut strings: Vec<Vec<u8>> = vec![Vec::new()];
    for _ in 0..5 {
        let longer: Vec<Vec<u8>> = strings
            .iter()
            .flat_map(|s| units.iter().map(|u| [s.as_slice(), u].concat()))
            .collect();
        for s in &longer {
            assert_round_trip(dir.path(), s);
        }
        strings = longer;
    }
}

#[test]
fn line_endings_are_the_most_frequent_and_the_others() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("m.txt");
    fs::write(&path, "a\r\nb\nc\r\nd\re").unwrap();
    let opened = text_of(&path);
    assert_eq!(opened.text, "a\nb\nc\nd\ne");
    assert_eq!(opened.format.eol, Eol::Crlf);
    assert_eq!(opened.format.odd_breaks, vec![(1, Eol::Lf), (3, Eol::Cr)]);

    fs::write(&path, "no break").unwrap();
    assert_eq!(text_of(&path).format.eol, Eol::Crlf);
}

#[test]
fn a_cr_break_before_an_empty_lf_line_does_not_swallow_the_line() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("e.txt");
    let format = TextFormat {
        eol: Eol::Lf,
        odd_breaks: vec![(0, Eol::Cr)],
        ..plain()
    };
    save(&path, "a\n\nb", &format, None).unwrap();
    assert_eq!(text_of(&path).text, "a\n\nb");
}

#[test]
fn binary_large_missing_and_read_only() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("f");
    assert!(matches!(open(&path).unwrap(), Opened::Missing { .. }));
    assert_eq!(stamp(&path).unwrap(), None);

    fs::write(&path, b"a\0b").unwrap();
    assert!(matches!(
        open(&path).unwrap(),
        Opened::Binary { size: 3, .. }
    ));
    // UTF-16 that String cannot hold.
    fs::write(&path, b"\xff\xfe\x00\xd8").unwrap();
    assert!(matches!(open(&path).unwrap(), Opened::Binary { .. }));
    fs::write(&path, b"\xff\xfea").unwrap();
    assert!(matches!(open(&path).unwrap(), Opened::Binary { .. }));

    fs::write(&path, vec![b'a'; EDIT_LIMIT as usize]).unwrap();
    assert_eq!(text_of(&path).read_only, None);
    fs::write(&path, vec![b'a'; EDIT_LIMIT as usize + 1]).unwrap();
    assert_eq!(text_of(&path).read_only, Some(ReadOnly::Large));
    let file = fs::File::create(&path).unwrap();
    file.set_len(OPEN_LIMIT + 1).unwrap();
    drop(file);
    assert!(matches!(open(&path).unwrap(), Opened::TooLarge { .. }));

    assert!(open(dir.path()).is_err());
}

#[test]
fn a_read_only_file_is_reported_and_not_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("r.txt");
    fs::write(&path, "a").unwrap();
    let mut permissions = fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions.clone()).unwrap();

    let opened = text_of(&path);
    assert_eq!(opened.read_only, Some(ReadOnly::Attribute));
    // The flag changes without the content: the stamp has to tell of it.
    let looked = stamp(&path).unwrap().unwrap();
    assert_eq!(looked.stamp, opened.stamp);
    assert!(looked.read_only);
    let json = serde_json::to_value(&looked).unwrap();
    assert_eq!(json["readOnly"], true);
    assert_eq!(json["hash"], opened.stamp.hash.as_str());
    let error = save(&path, "b", &opened.format, Some(&opened.stamp)).unwrap_err();
    assert!(error.to_string().contains("read-only"), "{error}");
    assert_eq!(fs::read(&path).unwrap(), b"a");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);

    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(&path, permissions).unwrap();
}

#[test]
fn a_changed_or_removed_file_is_not_written_over() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("c.txt");
    fs::write(&path, "one").unwrap();
    let opened = text_of(&path);

    // Same size and the same time, other content.
    let time = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, "two").unwrap();
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(time).unwrap();
    drop(file);
    let result = save(&path, "mine", &opened.format, Some(&opened.stamp)).unwrap();
    assert_eq!(result, SaveResult::Changed);
    assert_eq!(fs::read(&path).unwrap(), b"two");

    fs::remove_file(&path).unwrap();
    let result = save(&path, "mine", &opened.format, Some(&opened.stamp)).unwrap();
    assert_eq!(result, SaveResult::Changed);
    assert!(!path.exists());
}

#[test]
fn a_touched_file_is_still_the_same_and_the_new_stamp_holds() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.txt");
    fs::write(&path, "one").unwrap();
    let opened = text_of(&path);
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(std::time::SystemTime::UNIX_EPOCH)
        .unwrap();
    drop(file);
    let SaveResult::Saved { stamp: new } =
        save(&path, "three", &opened.format, Some(&opened.stamp)).unwrap()
    else {
        panic!("not saved");
    };
    assert_eq!(
        Some(&new),
        stamp(&path).unwrap().map(|looked| looked.stamp).as_ref()
    );
    assert!(matches!(
        save(&path, "four", &opened.format, Some(&new)).unwrap(),
        SaveResult::Saved { .. }
    ));
}

#[test]
fn a_character_the_encoding_lacks_is_named_and_nothing_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("w.txt");
    fs::write(&path, b"caf\xe9").unwrap();
    let opened = text_of(&path);
    let result = save(
        &path,
        "caf\u{e9} \u{219}",
        &opened.format,
        Some(&opened.stamp),
    )
    .unwrap();
    assert_eq!(
        result,
        SaveResult::Unencodable {
            character: "\u{219}".into()
        }
    );
    assert_eq!(fs::read(&path).unwrap(), b"caf\xe9");
}

#[test]
fn a_missing_file_is_created_with_its_folders() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a").join("b").join("n.txt");
    save(&path, "x\n", &plain(), None).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"x\n");
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
}

#[test]
fn saving_keeps_creation_time_attributes_streams_and_permissions() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("k.txt");
    fs::write(&path, "a").unwrap();
    let stream = format!("{}:extra", path.display());
    fs::write(&stream, "kept").unwrap();
    let run = |program: &str, args: &[&str]| {
        let out = Command::new(program).args(args).output().unwrap();
        assert!(out.status.success(), "{program} {args:?}");
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    let name = path.to_str().unwrap();
    run("attrib", &["+H", name]);
    // An explicit entry for Everyone, which the folder does not give.
    run("icacls", &[name, "/grant", "*S-1-1-0:(R)"]);
    let acl = run("icacls", &[name]);
    let before = fs::metadata(&path).unwrap();
    std::thread::sleep(Duration::from_millis(50));

    let opened = text_of(&path);
    save(&path, "b", &opened.format, Some(&opened.stamp)).unwrap();

    let after = fs::metadata(&path).unwrap();
    assert_eq!(after.creation_time(), before.creation_time());
    assert_eq!(after.file_attributes() & 2, 2, "hidden");
    assert_eq!(fs::read_to_string(&stream).unwrap(), "kept");
    assert_eq!(run("icacls", &[name]), acl);
}

#[test]
fn a_file_held_for_a_moment_is_saved_and_one_held_on_leaves_nothing_behind() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("h.txt");
    fs::write(&path, "a").unwrap();
    let hold = || {
        fs::File::options()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap()
    };

    let stamp_now = || stamp(&path).unwrap().unwrap().stamp;
    let was = stamp_now();
    let held = hold();
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        drop(held);
    });
    save(&path, "b", &plain(), Some(&was)).unwrap();
    release.join().unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"b");

    let was = stamp_now();
    let held = hold();
    assert!(save(&path, "c", &plain(), Some(&was)).is_err());
    drop(held);
    assert_eq!(fs::read(&path).unwrap(), b"b");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn the_path_handed_back_is_normalised_and_in_the_case_of_the_disk() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("Sub").join("Deeper")).unwrap();
    fs::write(dir.path().join("Sub").join("X.txt"), "a").unwrap();
    let base = dir.path().to_str().unwrap();
    let plain = text_of(Path::new(&format!(r"{base}\Sub\X.txt"))).path;
    assert!(plain.ends_with(r"\Sub\X.txt"), "{plain}");
    for asked in [
        r"sub\deeper\..\x.txt",
        r"Sub\.\x.txt",
        r".\sub\x.TXT",
        "sub/deeper/../x.txt",
    ] {
        assert_eq!(text_of(Path::new(&format!(r"{base}\{asked}"))).path, plain);
    }
    let gone = open(Path::new(&format!(r"{base}\Sub\Deeper\..\no.txt"))).unwrap();
    let Opened::Missing { path } = gone else {
        panic!("{gone:?}");
    };
    assert!(path.ends_with(r"\Sub\no.txt"), "{path}");
}

#[test]
fn a_symbolic_link_is_written_through() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("target.txt");
    let link = dir.path().join("link.txt");
    fs::write(&target, "a").unwrap();
    if let Err(error) = std::os::windows::fs::symlink_file("target.txt", &link) {
        eprintln!("SKIPPED: no right to make symbolic links: {error}");
        return;
    }
    let opened = text_of(&link);
    assert!(opened.path.ends_with("link.txt"), "{}", opened.path);
    save(&link, "b", &opened.format, Some(&opened.stamp)).unwrap();
    assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
    assert_eq!(fs::read(&target).unwrap(), b"b");
}

#[test]
fn the_serialised_shapes_are_those_of_the_contract() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.txt");
    fs::write(&path, "a\r\nb\nc\r\n").unwrap();
    let json = serde_json::to_value(open(&path).unwrap()).unwrap();
    assert_eq!(json["kind"], "text");
    assert_eq!(json["format"]["encoding"], "utf-8");
    assert_eq!(json["format"]["eol"], "crlf");
    assert_eq!(json["format"]["oddBreaks"], serde_json::json!([[1, "lf"]]));
    assert!(json["readOnly"].is_null() && json.get("readOnly").is_some());
    assert!(json["stamp"]["modified"].is_u64() && json["stamp"]["hash"].is_string());

    let big = serde_json::to_value(Opened::TooLarge {
        path: "p".into(),
        size: 1,
    });
    assert_eq!(big.unwrap()["kind"], "tooLarge");
    let changed = serde_json::to_value(SaveResult::Changed).unwrap();
    assert_eq!(changed, serde_json::json!({ "kind": "changed" }));
    let names = [
        Encoding::Utf8Bom,
        Encoding::Utf16Le,
        Encoding::Utf16Be,
        Encoding::Windows1252,
    ];
    assert_eq!(
        serde_json::to_value(names).unwrap(),
        serde_json::json!(["utf-8-bom", "utf-16le", "utf-16be", "windows-1252"])
    );
}

#[test]
fn a_path_longer_than_260_characters_works() {
    let dir = tempfile::tempdir().unwrap();
    let part = "d".repeat(100);
    let path = dir.path().join(&part).join(&part).join(&part).join("f.txt");
    save(&path, "a", &plain(), None).unwrap();
    let opened = text_of(&path);
    assert!(opened.path.len() > 300 && !opened.path.starts_with(r"\\?\"));
    save(&path, "b", &opened.format, Some(&opened.stamp)).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"b");
}

#[test]
fn a_name_windows_would_change_is_refused_and_its_neighbour_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().canonicalize().unwrap();
    let neighbour = dir.path().join("foo.txt");
    fs::write(&neighbour, "keep me").unwrap();
    // Only the verbatim form makes such names.
    fs::write(real.join("foo.txt."), "dot").unwrap();
    fs::write(real.join("foo.txt "), "space").unwrap();
    fs::create_dir(real.join("sub")).unwrap();
    fs::create_dir(real.join("sub.")).unwrap();
    fs::write(real.join("sub").join("a"), "keep me too").unwrap();
    let kept = dogear_files::stamp(&neighbour).unwrap().unwrap().stamp;
    for name in ["foo.txt.", "foo.txt ", "foo.txt...", r"sub.\a"] {
        let path = dir.path().join(name);
        assert!(open(&path).is_err(), "open {name:?}");
        assert!(stamp(&path).is_err(), "stamp {name:?}");
        assert!(
            save(&path, "x", &plain(), Some(&kept)).is_err(),
            "save {name:?}"
        );
        assert!(
            dogear_files::rename(&path, "new.txt").is_err(),
            "rename {name:?}"
        );
    }
    assert!(dogear_files::dir_list(dir.path(), &dir.path().join("sub.")).is_err());
    assert!(dogear_files::create(&dir.path().join("sub."), "b").is_err());
    assert_eq!(fs::read_to_string(&neighbour).unwrap(), "keep me");
    assert_eq!(
        fs::read_to_string(dir.path().join("sub").join("a")).unwrap(),
        "keep me too"
    );
    assert!(!dir.path().join("sub").join("b").exists() && !dir.path().join("new.txt").exists());
}
