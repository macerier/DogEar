//! The files behind the editor. The interface it serves is `src/lib/files/contract.ts`; the
//! serialised shapes here are the ones written there. No UI dependency. Windows only.

#![cfg(windows)]

mod drafts;
mod ignores;
mod listing;
mod lookup;
mod ops;
mod paths;
mod quick;
mod text;
mod watch;
mod win;

pub use drafts::{
    draft_delete, draft_load, draft_read, draft_save, drafts_prune, Draft, DraftRead,
};
pub use listing::{dir_list, DirEntry, EntryKind};
pub use lookup::{paths_resolve, ResolvedPath};
pub use ops::{create, rename};
pub use paths::exact_name;
pub use quick::{QuickIndex, QuickOpenList, QuickOpenMatch, QUICK_OPEN_CAP};
pub use text::{
    open, save, stamp, DiskStamp, Encoding, Eol, Looked, Opened, OpenedText, ReadOnly, SaveResult,
    TextFormat, EDIT_LIMIT, OPEN_LIMIT,
};
pub use watch::{FilesChanged, Watcher, CHANGE_CAP};

/// The messages are shown to the user; none of them holds the text of a file.
#[derive(Debug, thiserror::Error)]
pub enum FilesError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("the file is read-only")]
    ReadOnly,
    #[error("\"{0}\" is not a name a file can have")]
    BadName(String),
    #[error("\"{0}\" already exists")]
    Exists(String),
    #[error("Windows drops a dot or a space at the end of a name, so it would act on another file than \"{0}\"")]
    Inexact(String),
    #[error("not a file")]
    NotAFile,
    #[error("not a tab id")]
    BadTabId,
    #[error("the file could not be put back; the new text is in {0}")]
    Stranded(String),
    #[error("the file changed while it was saved; what was there is in {0}")]
    Displaced(String),
}

pub type Result<T> = std::result::Result<T, FilesError>;
