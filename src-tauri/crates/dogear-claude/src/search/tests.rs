//! The quick check on the bytes of a line, against reading every line in full. All
//! text is invented.

use serde_json::Value;

use super::*;

/// Xorshift: the same inputs on every run.
struct Random(u64);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }

    fn chance(&mut self, one_in: usize) -> bool {
        self.below(one_in) == 0
    }
}

/// Pieces that make folding, escapes and lengths differ.
const ALPHABET: &[&str] = &[
    "a",
    "b",
    "c",
    "S",
    "e",
    "d",
    "i",
    "n",
    "t",
    "k",
    "u",
    "0",
    "4",
    "1",
    "ș",
    "ş",
    "s\u{326}",
    "s\u{327}",
    "ț",
    "Ă",
    "a\u{306}",
    "â",
    "é",
    "e\u{301}",
    "İ",
    "\u{212a}",
    "\u{301}",
    " ",
    "  ",
    "\n",
    "\t",
    "\u{a0}",
    "\"",
    "\\",
    "/",
    "<",
    "&",
    "—",
    "…",
    "→",
    "│",
    "😀",
    "д",
    "Й",
    "и\u{306}",
    "σ",
    "Σ",
    "ς",
    "ß",
    "\u{1}",
    "\\u0041",
    "\\n",
];

fn text(random: &mut Random, most: usize) -> String {
    (0..random.below(most))
        .map(|_| ALPHABET[random.below(ALPHABET.len())])
        .collect()
}

/// `text` as a JSON string, with some characters written as `\u` escapes.
fn encode(random: &mut Random, text: &str) -> String {
    let every = [1, 4, 40, usize::MAX][random.below(4)];
    let mut out = String::from("\"");
    for c in text.chars() {
        if every != usize::MAX && random.chance(every) {
            for unit in c.encode_utf16(&mut [0; 2]) {
                out.push_str(&if random.chance(2) {
                    format!("\\u{unit:04x}")
                } else {
                    format!("\\u{unit:04X}")
                });
            }
        } else if c == '/' && random.chance(2) {
            out.push_str("\\/");
        } else {
            let quoted = Value::from(c.to_string()).to_string();
            out.push_str(&quoted[1..quoted.len() - 1]);
        }
    }
    out.push('"');
    out
}

fn query(random: &mut Random, from: &str) -> String {
    let chars: Vec<char> = from.chars().filter(|c| *c != '"').collect();
    if chars.is_empty() || random.chance(3) {
        return text(random, 5).replace('"', "");
    }
    let at = random.below(chars.len());
    let len = 1 + random.below(6.min(chars.len() - at));
    let part: String = chars[at..at + len].iter().collect();
    if random.chance(2) {
        part.to_uppercase()
    } else {
        part
    }
}

/// The fields of a line of any shape that is searched, without the braces.
fn shape(random: &mut Random, kind: usize, value: &str) -> String {
    let name: String = text(random, 4)
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '<')
        .collect();
    let gap = "\n            ";
    let command = format!(
        "<command-message>m</command-message>{gap}<command-name>/{name}</command-name>{gap}\
         <command-args>{value}</command-args>"
    );
    let bash = format!("<bash-input>{value}</bash-input>");
    let output = format!("<bash-stdout>{value}</bash-stdout><bash-stderr>{name}</bash-stderr>");
    let mut quote = |text: &str| encode(random, text);
    let user = |content: String| format!("\"type\":\"user\",\"message\":{{\"content\":{content}}}");
    let attached = |rest: String| format!("\"type\":\"attachment\",\"attachment\":{{{rest}}}");
    let queued = |kind: &str, prompt: String| {
        attached(format!(
            "\"type\":\"queued_command\",\"origin\":{{\"kind\":\"{kind}\"}},\"prompt\":{prompt}"
        ))
    };
    match kind {
        0 => user(quote(value)),
        1 => format!(
            "\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":{}}}]}}",
            quote(value)
        ),
        2 => format!(
            "\"type\":\"user\",\"toolUseResult\":{{}},\"message\":{{\"content\":\
             [{{\"type\":\"tool_result\",\"content\":{}}}]}}",
            quote(value)
        ),
        3 => user(quote(&command)),
        4 => format!(
            "\"type\":\"system\",\"subtype\":\"local_command\",\"content\":{}",
            quote(&command)
        ),
        5 => user(quote(&bash)),
        6 => user(quote(&output)),
        7 => queued("human", quote(value)),
        8 => queued(
            "human",
            format!("[{{\"type\":\"text\",\"text\":{}}}]", quote(value)),
        ),
        // The same message as 7 leaves it, for the count of one kept twice.
        9 => format!("\"promptSource\":\"queued\",{}", user(quote(value))),
        10 => queued("peer", quote(value)),
        11 => format!(
            "\"type\":\"user\",\"isMeta\":true,\"origin\":{{\"kind\":\"peer\",\"body\":{}}}",
            quote(value)
        ),
        _ => attached(format!(
            "\"type\":\"file\",\"filename\":{},\"content\":{{\"text\":{}}}",
            quote(&name),
            quote(value)
        )),
    }
}

const SHAPES: usize = 13;

fn searched(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    pieces(line.as_bytes(), true, &mut |_, text, _| {
        out.push(text.to_string())
    });
    out
}

fn folded(text: &str) -> Vec<u8> {
    let mut out = Vec::new();
    fold_into(&mut out, text);
    out
}

#[test]
fn the_quick_check_loses_no_line() {
    let mut random = Random(0x9e37_79b9_7f4a_7c15);
    let (mut held, mut passed_over) = ([0; SHAPES], 0);
    let mut scratch = Vec::new();
    for round in 0..120_000 {
        let value = text(&mut random, if round % 50 == 0 { 120 } else { 24 });
        let kind = round % SHAPES;
        let line = format!("{{{}}}", shape(&mut random, kind, &value));
        let said = searched(&line);
        let from = said.first().map_or("", String::as_str);
        let terms = terms(&format!("\"{}\"", query(&mut random, from)));
        let Some(term) = terms.first() else { continue };
        let holds = said
            .iter()
            .any(|text| term.finder.find(&folded(text), 0).is_some());
        let may = may_hold(&terms, line.as_bytes(), true, &mut scratch);
        assert!(may || !holds, "lost in {line}");
        held[kind] += u32::from(holds);
        passed_over += u32::from(!may);
        // Plain text, as the saved output of a tool is, has no escapes.
        let holds = term.finder.find(&folded(&value), 0).is_some();
        assert!(
            !holds || may_hold(&terms, value.as_bytes(), false, &mut scratch),
            "lost in plain {value:?}"
        );
    }
    assert!(held.iter().all(|&n| n > 2_000), "{held:?}");
    assert!(passed_over > 8_000, "{passed_over}");
}

#[test]
fn a_search_finds_the_same_with_and_without_the_quick_check() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = "C:\\demo\\garden";
    let folder = dir.path().join("projects").join(encode_folder(cwd));
    fs::create_dir_all(&folder).unwrap();
    let mut random = Random(42);
    let mut words = Vec::new();
    for n in 0..60 {
        let mut lines = Vec::new();
        for _ in 0..1 + random.below(8) {
            let value = text(&mut random, 40);
            let kind = random.below(SHAPES);
            // Now and then a queued message and the line that repeats it.
            let kinds = if kind == 9 { vec![7, 9] } else { vec![kind] };
            for kind in kinds {
                let head = "\"cwd\":\"C:\\\\demo\\\\garden\",\"entrypoint\":\"cli\"";
                let line = format!("{{{head},{}}}", shape(&mut random, kind, &value));
                words.extend(searched(&line));
                lines.push(line);
            }
        }
        let name = format!("00000000-0000-4000-8000-{n:012}.jsonl");
        fs::write(folder.join(&name), lines.join("\n")).unwrap();
        // Long output of a tool, of several lines.
        if n % 4 == 0 {
            let saved = folder
                .join(name.trim_end_matches(".jsonl"))
                .join("tool-results");
            fs::create_dir_all(&saved).unwrap();
            let value = text(&mut random, 60);
            words.push(value.clone());
            fs::write(saved.join("a.txt"), value).unwrap();
        }
    }
    let projects = [Project {
        id: "p".into(),
        folder: cwd.into(),
    }];
    let cancel = AtomicBool::new(false);
    let commands: Vec<String> = words
        .iter()
        .filter(|w| w.starts_with('/') && w.contains(' '))
        .cloned()
        .collect();
    let mut results = 0;
    for round in 0..300 {
        let mut asked = Vec::new();
        for _ in 0..1 + random.below(3) {
            let from = random.below(words.len());
            asked.push(format!("\"{}\"", query(&mut random, &words[from])));
        }
        // Every third time a phrase across a command's name and what followed it.
        if round % 3 == 0 {
            let command = &commands[random.below(commands.len())];
            let (name, args) = command.split_once(' ').expect("has one");
            let tail: Vec<char> = name.chars().rev().take(2).collect();
            let head: String = args.chars().take(3).collect();
            let tail: String = tail.into_iter().rev().collect();
            asked = vec![format!("\"{tail} {head}\"").replace("\\\"", "")];
        }
        let asked = asked.join(" ");
        let options = Options {
            tool_output: random.chance(2),
            threads: 2,
        };
        let go = |prefilter| {
            let mut found = Vec::new();
            run(
                dir.path(),
                &projects,
                &asked,
                options,
                &cancel,
                prefilter,
                |f| found.push(f),
            );
            found
        };
        let quick = go(true);
        assert_eq!(quick, go(false), "{asked:?}");
        results += quick.len();
    }
    assert!(results > 500, "{results}");
}

#[test]
fn folding_takes_case_and_marks() {
    for same in [
        "ședință",
        "şedinţă",
        "s\u{326}edint\u{326}a\u{306}",
        "s\u{327}edint\u{327}a\u{306}",
        "ȘEDINȚĂ",
        "Sedinta",
    ] {
        assert_eq!(folded(same), b"sedinta", "{same}");
    }
    assert_eq!(folded("İI \u{212a}\u{c5}"), "ii ka".as_bytes());
    assert_eq!(folded("Ά ά Й ё"), folded("α α и е"));
    assert_eq!(folded("ΟΔΟΣ οδός"), folded("οδοσ οδοσ"));
    assert_eq!(folded("a \r\n\t b\u{a0} c"), b"a b c");
    // Composed or taken apart, every letter of the table reads the same.
    for &(marked, plain) in fold_table::UNMARKED {
        let marked = char::from_u32(marked.into()).unwrap().to_string();
        let plain = char::from_u32(plain.into()).unwrap().to_string();
        assert_eq!(folded(&marked), folded(&plain), "{marked}");
    }
}

#[test]
fn places_are_found_in_the_original() {
    let text = "Zi 😀:  s\u{326}edint\u{326}a\u{306}  lungă";
    let all = folded(text);
    let finder = Finder::new(&folded("sedinta lunga"));
    let at = finder.find(&all, 0).unwrap();
    let span = originals(text, &[(at, at + finder.len())])[0];
    assert_eq!(&text[span.0..span.1], &text[text.find('s').unwrap()..]);
    // A combining mark at the end belongs to the letter before it.
    let span = originals("ta\u{306}!", &[(0, 2)])[0];
    assert_eq!(span, (0, 4));
}

#[test]
fn the_finder_agrees_with_a_plain_one() {
    let mut random = Random(7);
    let letters = [b'a', b'A', b'b', b'B', b'1', b'@', b'`', 0xc3, b' '];
    for _ in 0..50_000 {
        let mut bytes = |most| -> Vec<u8> {
            (0..random.below(most))
                .map(|_| letters[random.below(letters.len())])
                .collect()
        };
        let hay = bytes(90);
        let needle = [bytes(5).to_ascii_lowercase(), b"a".to_vec()].concat();
        let from = bytes(20).len();
        let plain = hay
            .to_ascii_lowercase()
            .windows(needle.len())
            .enumerate()
            .find(|(i, w)| *i >= from && *w == needle)
            .map(|(i, _)| i);
        assert_eq!(
            Finder::new(&needle).find(&hay, from),
            plain,
            "{hay:?} {needle:?}"
        );
    }
}
