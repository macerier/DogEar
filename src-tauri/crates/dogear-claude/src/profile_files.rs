//! The files a profile's command line points at, under `<state>\profiles\<id>\`.
//! A name carries a hash of the content, so that a changed profile does not
//! change the file a running session was started with.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use dogear_core::{write_atomic, RetryPolicy};

const FOLDER: &str = "profiles";
const KINDS: [(&str, &str); 3] = [
    ("system-prompt", "md"),
    ("settings", "json"),
    ("mcp", "json"),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProfileFile {
    /// Without a folder.
    pub name: String,
    pub content: String,
}

impl ProfileFile {
    pub(crate) fn new(kind: usize, content: &str) -> Self {
        let (stem, extension) = KINDS[kind];
        Self {
            name: format!("{stem}-{:016x}.{extension}", hash(content.as_bytes())),
            content: content.into(),
        }
    }
}

/// FNV-1a: the same in every build, unlike the hasher of the standard library.
fn hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x100_0000_01b3)
    })
}

/// The folder name for a profile ID, which may be anything in a file edited by
/// hand or imported.
pub fn folder_name(id: &str) -> String {
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_');
    let device = matches!(id, "con" | "prn" | "aux" | "nul")
        || ["com", "lpt"].iter().any(|port| {
            id.strip_prefix(port)
                .is_some_and(|n| n.len() == 1 && n.bytes().all(|b| b.is_ascii_digit()))
        });
    if !id.is_empty() && id.len() <= 64 && id.chars().all(plain) && !device {
        return id.into();
    }
    // The hash keeps apart IDs that are cleaned to the same text.
    let cleaned: String = id
        .chars()
        .take(40)
        .map(|c| c.to_ascii_lowercase())
        .map(|c| if plain(c) { c } else { '_' })
        .collect();
    format!("{cleaned}~{:016x}", hash(id.as_bytes()))
}

pub fn profile_dir(state_dir: &Path, id: &str) -> PathBuf {
    state_dir.join(FOLDER).join(folder_name(id))
}

/// Writes those of `files` that are missing or differ, as UTF-8 without a BOM.
pub fn write_files(state_dir: &Path, id: &str, files: &[ProfileFile]) -> io::Result<()> {
    let folder = profile_dir(state_dir, id);
    for file in files {
        let target = folder.join(&file.name);
        if fs::read(&target).is_ok_and(|bytes| bytes == file.content.as_bytes()) {
            continue;
        }
        write_atomic(&target, file.content.as_bytes(), &RetryPolicy::default())?;
    }
    Ok(())
}

fn ours(name: &str) -> bool {
    KINDS.iter().any(|(stem, extension)| {
        name.strip_prefix(stem)
            .and_then(|rest| rest.strip_prefix('-'))
            .and_then(|rest| rest.strip_suffix(extension))
            .and_then(|rest| rest.strip_suffix('.'))
            .is_some_and(|hash| hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
    })
}

/// Removes the files that none of the current profiles needs, and folders left
/// empty by that. `current` holds every profile's ID and files. Only for when
/// no session runs.
pub fn clean_up(state_dir: &Path, current: &[(&str, &[ProfileFile])]) -> io::Result<()> {
    let folders = match fs::read_dir(state_dir.join(FOLDER)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for folder in folders.flatten() {
        // Not through a link or a junction, which may lead anywhere.
        if !folder.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let name = folder.file_name();
        let needed: Vec<&str> = current
            .iter()
            .filter(|(id, _)| name.eq_ignore_ascii_case(folder_name(id)))
            .flat_map(|(_, files)| files.iter().map(|file| file.name.as_str()))
            .collect();
        let mut removed = false;
        for file in fs::read_dir(folder.path())?.flatten() {
            let name = file.file_name();
            let Some(name) = name.to_str() else { continue };
            let is_file = file.file_type().is_ok_and(|kind| kind.is_file());
            if is_file && ours(name) && !needed.contains(&name) {
                // One held by another program is removed another time.
                removed |= fs::remove_file(file.path()).is_ok();
            }
        }
        if removed && needed.is_empty() {
            // Fails, as it should, when something else is in there.
            let _ = fs::remove_dir(folder.path());
        }
    }
    Ok(())
}
