//! How text is compared: without case and marks, with every run of white space as one
//! space, and where a match in that form lies in the original.

use super::fold_table::UNMARKED;

/// A mark of its own, as decomposed text has after its letter.
fn mark(c: char) -> bool {
    matches!(c,
        '\u{300}'..='\u{36f}' | '\u{483}'..='\u{489}' | '\u{1ab0}'..='\u{1aff}'
        | '\u{1dc0}'..='\u{1dff}' | '\u{20d0}'..='\u{20ff}' | '\u{fe20}'..='\u{fe2f}')
}

fn unmarked(c: char) -> Option<char> {
    // The ranges the table covers, so that box drawing and emoji cost nothing.
    if !matches!(c as u32, 0xc0..=0x24f | 0x370..=0x4ff | 0x1e00..=0x1fff | 0x212a..=0x212b) {
        return None;
    }
    let at = UNMARKED.binary_search_by_key(&(c as u16), |p| p.0).ok()?;
    char::from_u32(UNMARKED[at].1.into())
}

/// What `c` is compared as; `None` for a mark, which counts for nothing.
pub(super) fn fold_char(c: char) -> Option<char> {
    if c.is_whitespace() {
        return Some(' ');
    }
    if c.is_ascii() {
        return Some(c.to_ascii_lowercase());
    }
    if mark(c) {
        return None;
    }
    if let Some(plain) = unmarked(c) {
        return Some(plain);
    }
    let small = c.to_lowercase().next().unwrap_or(c);
    let small = unmarked(small).unwrap_or(small);
    Some(if small == 'ς' { 'σ' } else { small })
}

#[inline]
pub(super) fn push_ascii(out: &mut Vec<u8>, b: u8) {
    // The ASCII that `char::is_whitespace` takes.
    if matches!(b, b' ' | 9..=13) {
        if out.last() != Some(&b' ') {
            out.push(b' ');
        }
    } else {
        out.push(b.to_ascii_lowercase());
    }
}

/// Returns how many bytes it added.
pub(super) fn push_char(out: &mut Vec<u8>, c: char) -> usize {
    let before = out.len();
    match fold_char(c) {
        Some(' ') if out.last() == Some(&b' ') => {}
        Some(f) => out.extend_from_slice(f.encode_utf8(&mut [0; 4]).as_bytes()),
        None => {}
    }
    out.len() - before
}

/// Replaces `out` with the folded form of `text`, in UTF-8.
pub(super) fn fold_into(out: &mut Vec<u8>, text: &str) {
    out.clear();
    out.reserve(text.len());
    let bytes = text.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at].is_ascii() {
            push_ascii(out, bytes[at]);
            at += 1;
        } else {
            let c = text[at..].chars().next().expect("on a boundary");
            push_char(out, c);
            at += c.len_utf8();
        }
    }
}

/// Byte ranges of `text` for byte ranges of its folded form, which are sorted and
/// do not overlap.
pub(super) fn originals(text: &str, folded: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let mut out = Vec::with_capacity(folded.len());
    let mut chars = text.char_indices();
    let mut scratch = Vec::with_capacity(8);
    // Folded bytes before the current character, and whether they end in a space.
    let (mut done, mut space) = (0, false);
    let mut next = 0;
    let mut start = None;
    while next < folded.len() {
        let Some((at, c)) = chars.next() else { break };
        scratch.clear();
        if space {
            scratch.push(b' ');
        }
        let len = push_char(&mut scratch, c);
        if len == 0 {
            continue;
        }
        space = scratch.last() == Some(&b' ');
        let (from, to) = folded[next];
        if start.is_none() && done + len > from {
            start = Some(at);
        }
        done += len;
        if done >= to {
            // The marks after the last letter belong to it.
            let mut end = at + c.len_utf8();
            end += text[end..]
                .chars()
                .take_while(|c| mark(*c))
                .map(char::len_utf8)
                .sum::<usize>();
            out.push((start.take().unwrap_or(at), end));
            next += 1;
        }
    }
    out
}
