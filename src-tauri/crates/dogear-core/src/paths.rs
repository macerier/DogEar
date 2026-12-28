//! Lexical handling of Windows folder paths. Nothing here touches the disk.

/// The stored form of an absolute path: backslashes, no `\\?\` prefix, no `.`
/// or `..`, no trailing separator except after a drive. `None` if not absolute.
pub fn normalize_path(path: &str) -> Option<String> {
    let path = path.trim().replace('/', r"\");
    let path = match path.strip_prefix(r"\\?\") {
        Some(rest) => match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => rest.to_string(),
        },
        None => path,
    };

    let (root, rest, fixed) = if let Some(unc) = path.strip_prefix(r"\\") {
        let mut parts = unc.split('\\').filter(|p| !p.is_empty());
        let server = parts.next().filter(|s| *s != "." && *s != "?")?;
        let share = parts.next()?;
        let rest: Vec<&str> = parts.collect();
        (format!(r"\\{server}\{share}"), rest.join(r"\"), false)
    } else {
        let mut chars = path.chars();
        let drive = chars.next().filter(char::is_ascii_alphabetic)?;
        if chars.next() != Some(':') {
            return None;
        }
        let rest = chars.as_str();
        // `C:work` is relative to the drive's current folder.
        if !rest.is_empty() && !rest.starts_with('\\') {
            return None;
        }
        (format!("{drive}:"), rest.to_string(), true)
    };

    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    Some(match (parts.is_empty(), fixed) {
        (true, true) => format!(r"{root}\"),
        (true, false) => root,
        (false, _) => format!(r"{root}\{}", parts.join(r"\")),
    })
}

/// Equal keys mean the same folder on Windows.
pub fn path_key(path: &str) -> String {
    normalize_path(path)
        .unwrap_or_else(|| path.to_string())
        .to_lowercase()
}

/// The folder a file is in, of a path that [`normalize_path`] gave.
pub(crate) fn parent_folder(path: &str) -> String {
    let parent = path.rsplit_once('\\').map_or(path, |(parent, _)| parent);
    normalize_path(parent).unwrap_or_else(|| path.to_string())
}

/// The default project name: the last component, or the drive of a drive root.
pub(crate) fn folder_name(path: &str) -> String {
    path.rsplit(['\\', '/'])
        .find(|part| !part.is_empty())
        .unwrap_or(path)
        .to_string()
}
