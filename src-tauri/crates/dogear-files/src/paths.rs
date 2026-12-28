//! The form paths take on their way out, and the names Windows will not keep.

use std::path::{Component, Path, PathBuf};

use crate::{win, FilesError, Result};

/// Backslashes and no `\\?\` prefix. `C:` is the root of the drive, not the current folder on it.
pub(crate) fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy().replace('/', "\\");
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{share}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else if text.len() == 2 && text.ends_with(':') {
        PathBuf::from(format!(r"{text}\"))
    } else {
        PathBuf::from(text)
    }
}

/// For comparing paths as Windows does.
pub(crate) fn key(path: &Path) -> String {
    let text = plain(path).to_string_lossy().to_lowercase();
    text.trim_end_matches('\\').to_string()
}

pub(crate) fn string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Absolute, `.` and `..` worked out as Windows does when it opens the path, and each part
/// spelled as its folder has it; links keep their own names.
pub(crate) fn on_disk(path: &Path) -> PathBuf {
    let path = plain(path);
    let path = std::path::absolute(&path).unwrap_or(path);
    let mut built = PathBuf::new();
    for part in path.components() {
        match part {
            Component::Prefix(prefix) => {
                built.push(prefix.as_os_str().to_string_lossy().to_uppercase());
            }
            Component::Normal(name) => {
                let asked = built.join(name);
                match win::name_on_disk(&asked) {
                    Some(real) => built.push(real),
                    None => built.push(name),
                }
            }
            other => built.push(other),
        }
    }
    built
}

/// Refuses a path with a part ending in a dot or a space. Windows drops those from a normal
/// path, so whatever is done with it would be done to another file.
pub fn exact_name(path: &Path) -> Result<()> {
    let changed = plain(path).components().any(|part| {
        matches!(part, Component::Normal(name) if name.to_string_lossy().ends_with(['.', ' ']))
    });
    if changed {
        return Err(FilesError::Inexact(string(path)));
    }
    Ok(())
}

/// `CON`, `NUL.txt`, `com1` and the like name devices, whatever the folder.
pub(crate) fn is_device_name(name: &str) -> bool {
    let stem = name.split(['.', ':']).next().unwrap_or("").trim_end();
    let upper = stem.to_ascii_uppercase();
    if matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    let mut digit = upper
        .strip_prefix("COM")
        .or_else(|| upper.strip_prefix("LPT"))
        .unwrap_or("")
        .chars();
    let first = digit.next();
    first.is_some_and(|c| c.is_ascii_digit() || "¹²³".contains(c)) && digit.next().is_none()
}

/// One part of a path, one that Windows keeps as written.
pub(crate) fn is_good_name(name: &str) -> bool {
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| c < ' ' || r#"<>:"/\|?*"#.contains(c))
        && !is_device_name(name)
}

/// Without regard to case, with runs of digits compared as numbers.
pub(crate) fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let lower = |c: char| c.to_lowercase().next().unwrap_or(c);
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        let (Some(&c), Some(&d)) = (x.peek(), y.peek()) else {
            let rest = x.peek().is_some().cmp(&y.peek().is_some());
            return rest.then_with(|| a.cmp(b));
        };
        let order = if c.is_ascii_digit() && d.is_ascii_digit() {
            let number = |chars: &mut std::iter::Peekable<std::str::Chars>| {
                let mut digits = String::new();
                while let Some(c) = chars.next_if(char::is_ascii_digit) {
                    if c != '0' || !digits.is_empty() {
                        digits.push(c);
                    }
                }
                digits
            };
            let (m, n) = (number(&mut x), number(&mut y));
            m.len().cmp(&n.len()).then_with(|| m.cmp(&n))
        } else {
            x.next();
            y.next();
            lower(c).cmp(&lower(d))
        };
        if order != Ordering::Equal {
            return order;
        }
    }
}
