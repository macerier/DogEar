//! The entries of one folder.

use std::fs;
use std::os::windows::fs::MetadataExt;
use std::path::Path;

use serde::Serialize;

use crate::ignores::Rules;
use crate::text::is_copy_temporary;
use crate::{paths, Result};

const DIRECTORY_ATTRIBUTE: u32 = 0x10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Dir,
    File,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub ignored: bool,
}

/// A link to a folder is a folder here, told by its own attributes: its target is not touched.
pub(crate) fn is_folder(meta: &fs::Metadata) -> bool {
    meta.file_attributes() & DIRECTORY_ATTRIBUTE != 0
}

pub fn dir_list(root: &Path, dir: &Path) -> Result<Vec<DirEntry>> {
    paths::exact_name(dir)?;
    let dir = paths::plain(dir);
    let listed = fs::read_dir(&dir)?;
    let rules = Rules::at(root, &dir);
    let mut entries = Vec::new();
    // What goes away while being listed is left out.
    for entry in listed.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_copy_temporary(&name) {
            continue;
        }
        let folder = is_folder(&meta);
        let path = dir.join(entry.file_name());
        entries.push(DirEntry {
            name,
            ignored: rules.ignores(&path, folder),
            path: paths::string(&path),
            kind: if folder {
                EntryKind::Dir
            } else {
                EntryKind::File
            },
        });
    }
    entries.sort_by(|a, b| {
        let files_last = (a.kind == EntryKind::File).cmp(&(b.kind == EntryKind::File));
        files_last.then_with(|| paths::natural(&a.name, &b.name))
    });
    Ok(entries)
}
