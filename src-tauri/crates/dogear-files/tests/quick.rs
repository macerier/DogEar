use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use dogear_files::{QuickIndex, QuickOpenMatch, QUICK_OPEN_CAP};

fn index(paths: &[&str]) -> QuickIndex {
    let paths = paths.iter().map(|p| p.to_string()).collect();
    QuickIndex::from_paths(Path::new("C:\\p"), paths)
}

fn found(index: &QuickIndex, query: &str) -> Vec<String> {
    let matches = index.query(query, 50);
    matches.into_iter().map(|m| m.relative).collect()
}

#[test]
fn an_empty_query_gives_the_first_files_by_name() {
    let index = index(&["z/a10.rs", "b.rs", "y/a2.rs"]);
    assert_eq!(found(&index, ""), ["y/a2.rs", "z/a10.rs", "b.rs"]);
    assert_eq!(index.query("  ", 1).len(), 1);
}

#[test]
fn a_match_is_a_subsequence_without_case() {
    let index = index(&["src/Main.rs", "src/lib.rs"]);
    assert_eq!(found(&index, "MN"), ["src/Main.rs"]);
    assert!(found(&index, "niam").is_empty());
}

#[test]
fn name_word_starts_runs_and_prefix_rank_higher() {
    let name = index(&["side/x.txt", "x/side.txt"]);
    assert_eq!(found(&name, "side")[0], "x/side.txt");
    let camel = index(&["abcsxv.ts", "SessionsView.ts"]);
    assert_eq!(found(&camel, "sv")[0], "SessionsView.ts");
    let run = index(&["a-x-b-x-c.ts", "xxabc.ts"]);
    assert_eq!(found(&run, "abc")[0], "a-x-b-x-c.ts");
    let consecutive = index(&["xaxbxc", "xxxabc"]);
    assert_eq!(found(&consecutive, "abc")[0], "xxxabc");
    let prefix = index(&["my_tree.ts", "tree.ts"]);
    assert_eq!(found(&prefix, "tree")[0], "tree.ts");
    let short = index(&["deep/er/a.ts", "d/a.ts"]);
    assert_eq!(found(&short, "a.ts"), ["d/a.ts", "deep/er/a.ts"]);
}

#[test]
fn every_term_must_match_and_both_separators_work() {
    let index = index(&["src/lib/tree.ts", "src/tree.ts", "lib/other.ts"]);
    assert_eq!(found(&index, "tree lib"), ["src/lib/tree.ts"]);
    assert_eq!(found(&index, "lib\\tr")[0], "src/lib/tree.ts");
    assert_eq!(found(&index, "lib/tr")[0], "src/lib/tree.ts");
}

#[test]
fn positions_are_utf16_offsets_of_the_relative_path() {
    let index = index(&["\u{1F600}/ab.rs"]);
    let QuickOpenMatch {
        path,
        relative,
        positions,
    } = index.query("ab", 1).remove(0);
    assert_eq!(relative, "\u{1F600}/ab.rs");
    assert_eq!(path, "C:\\p\\\u{1F600}\\ab.rs");
    assert_eq!(positions, [3, 4]);
    assert_eq!(index.query("b a", 1)[0].positions, [3, 4]);
}

#[test]
fn the_walk_skips_what_is_ignored_and_does_not_follow_links() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for file in [
        ".git/config",
        ".gitignore",
        "out/a",
        "src/a.rs",
        "src/out/b",
        "src/x.log",
    ] {
        fs::create_dir_all(root.join(file).parent().unwrap()).unwrap();
        fs::write(root.join(file), "").unwrap();
    }
    fs::write(root.join(".gitignore"), "/out\n*.log\n").unwrap();
    let made = Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .args([&root.join("src").join("loop"), &root.to_path_buf()])
        .output()
        .unwrap();
    assert!(made.status.success());

    let go = AtomicBool::new(false);
    let index = QuickIndex::build(root, QUICK_OPEN_CAP, &go)
        .unwrap()
        .unwrap();
    assert_eq!(found(&index, ""), [".gitignore", "src/a.rs", "src/out/b"]);
    assert_eq!(index.summary().count, 3);
    assert!(!index.summary().truncated);

    let capped = QuickIndex::build(root, 2, &go).unwrap().unwrap();
    assert_eq!(
        (capped.summary().count, capped.summary().truncated),
        (2, true)
    );
    let exact = QuickIndex::build(root, 3, &go).unwrap().unwrap();
    assert!(!exact.summary().truncated);

    let stop = AtomicBool::new(true);
    assert!(QuickIndex::build(root, 2, &stop).unwrap().is_none());
    assert!(QuickIndex::build(&root.join("none"), 2, &go).is_err());
}

/// `cargo test --release -p dogear-files --test quick -- --ignored --nocapture`
#[test]
#[ignore = "a measurement, meaningful only in release"]
fn measure_50k_paths() {
    let words = [
        "session", "view", "terminal", "file", "tree", "quick", "open", "state", "settings", "core",
    ];
    let word = |n: usize| words[n % words.len()];
    let paths: Vec<String> = (0..50_000)
        .map(|i| {
            format!(
                "src/{}/{}-{}/{}{}Component{i}.svelte",
                word(i / 7),
                word(i / 3),
                word(i / 11),
                word(i),
                word(i / 5),
            )
        })
        .collect();
    let index = QuickIndex::from_paths(Path::new("C:\\p"), paths);
    for query in [
        "s",
        "se",
        "sessview",
        "Component49999",
        "tree file comp",
        "src/core/svelte",
        "zzzz",
    ] {
        let mut times: Vec<f64> = (0..15)
            .map(|_| {
                let start = Instant::now();
                std::hint::black_box(index.query(query, 100));
                start.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        times.sort_by(f64::total_cmp);
        println!(
            "{query:>16}: median {:.1} ms, worst {:.1} ms",
            times[7], times[14]
        );
    }
}
