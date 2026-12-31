//! Whether a line of a transcript can hold a match, decided on its bytes.

use super::find::{odd_bytes, Finder};
use super::fold::{fold_char, push_ascii, push_char};

/// A word or a phrase of the query, folded.
pub(super) struct Term {
    pub finder: Finder,
    /// Its longest run of characters that JSON never writes another way; a line with
    /// nothing unusual holds the term only if it holds this as it stands.
    raw: Option<Finder>,
    ascii: bool,
    /// A phrase of several words.
    pub spaced: bool,
}

impl Term {
    pub fn new(folded: &[u8]) -> Self {
        let raw = folded
            .split(|b| !b.is_ascii_graphic() || b"\"\\/".contains(b))
            .max_by_key(|run| run.len())
            .filter(|run| !run.is_empty())
            .map(Finder::new);
        Self {
            finder: Finder::new(folded),
            raw,
            ascii: folded.is_ascii(),
            spaced: folded.contains(&b' '),
        }
    }
}

fn hex4(bytes: &[u8]) -> Option<u32> {
    let digits = std::str::from_utf8(bytes.get(..4)?).ok()?;
    if !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u32::from_str_radix(digits, 16).ok()
}

/// The character of the `\u` escape at `at` and the bytes it takes.
pub(super) fn unicode_escape(line: &[u8], at: usize) -> Option<(char, usize)> {
    let unit = hex4(line.get(at + 2..)?)?;
    if let Some(c) = char::from_u32(unit) {
        return Some((c, 6));
    }
    let low = line
        .get(at + 6..at + 8)
        .filter(|next| *next == b"\\u")
        .and_then(|_| hex4(&line[at + 8..]))
        .filter(|low| (0xdc00..0xe000).contains(low));
    match low {
        Some(low) if unit < 0xdc00 => {
            let c = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
            Some((char::from_u32(c)?, 12))
        }
        _ => Some(('\u{fffd}', 6)),
    }
}

fn utf8_at(line: &[u8], at: usize) -> Option<char> {
    let len = match line[at] {
        0xc2..=0xdf => 2,
        0xe0..=0xef => 3,
        0xf0..=0xf4 => 4,
        _ => return None,
    };
    let text = std::str::from_utf8(line.get(at..at + len)?).ok()?;
    text.chars().next()
}

/// Whether anything in the line is written beyond plain ASCII, and whether any of that
/// can stand for, or between, printable ASCII: `é`, a combining mark, `\u0041`.
fn unusual(line: &[u8], json: bool) -> (bool, bool) {
    let (mut beyond, mut hides) = (false, false);
    let mut skip = 0;
    odd_bytes(line, |at| {
        if at < skip {
            return true;
        }
        let c = if line[at] != b'\\' {
            utf8_at(line, at)
        } else if !json {
            None
        } else if line.get(at + 1) == Some(&b'u') {
            unicode_escape(line, at).map(|(c, len)| {
                skip = at + len;
                c
            })
        } else {
            // The pair is taken together: `\\u0041` is no `\u` escape.
            skip = at + 2;
            None
        };
        if let Some(c) = c {
            beyond = true;
            hides = fold_char(c).is_none_or(|f| f.is_ascii_graphic());
        }
        !hides
    });
    (beyond, hides)
}

/// The whole line folded, with the escapes of JSON undone.
fn fold_line(out: &mut Vec<u8>, line: &[u8], json: bool) {
    out.clear();
    out.reserve(line.len());
    let text = String::from_utf8_lossy(line);
    let bytes = text.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        let b = bytes[at];
        if b == b'\\' && json {
            let (c, len) = match bytes.get(at + 1) {
                Some(b'u') => unicode_escape(bytes, at).unwrap_or(('\\', 1)),
                Some(b'n' | b't' | b'r' | b'f') => (' ', 2),
                Some(b'b') => ('\u{8}', 2),
                Some(&c) if c.is_ascii() => (c as char, 2),
                _ => ('\\', 1),
            };
            push_char(out, c);
            at += len;
        } else if b.is_ascii() {
            push_ascii(out, b);
            at += 1;
        } else {
            let c = text[at..].chars().next().expect("on a boundary");
            push_char(out, c);
            at += c.len_utf8();
        }
    }
}

/// Whether a term can be in the text of the line. It may say yes for a line that has
/// none; it never says no for a line that has one. `json` is off for plain text.
pub(super) fn may_hold(terms: &[Term], line: &[u8], json: bool, scratch: &mut Vec<u8>) -> bool {
    let hit = |term: &Term| {
        term.raw
            .as_ref()
            .is_some_and(|raw| raw.find(line, 0).is_some())
    };
    if terms.iter().any(hit) {
        return true;
    }
    let (beyond, hides) = unusual(line, json);
    let open = terms
        .iter()
        .any(|t| hides || t.raw.is_none() || !t.ascii && beyond);
    if !open {
        return false;
    }
    fold_line(scratch, line, json);
    let holds = |needle: &Finder| needle.find(scratch, 0).is_some();
    // A command's name and what followed it are searched as one text, but stand apart
    // in the line, so a phrase across the two is not found in it.
    terms
        .iter()
        .any(|t| holds(&t.finder) || t.spaced && holds(&Finder::new(b"<command-name>")))
}
