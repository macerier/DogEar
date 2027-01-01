//! The files behind the editor. The interface it serves is `src/lib/files/contract.ts`; the
//! serialised shapes here are the ones written there. No UI dependency. Windows only.

#![cfg(windows)]

mod copy;
mod drafts;
mod ignores;
mod image;
mod listing;
mod lookup;
mod ops;
mod paths;
mod quick;
mod text;
mod watch;
mod win;

pub use copy::{
    copy_check, copy_into, CopiedSource, CopyCheck, CopyFailure, CopyReport, OnConflict,
};
pub use drafts::{
    draft_delete, draft_load, draft_read, draft_save, drafts_prune, Draft, DraftRead,
};
pub use image::{image_read, IMAGE_LIMIT};
pub use listing::{dir_list, DirEntry, EntryKind};
pub use lookup::{local_kinds, paths_resolve, ResolvedPath};
pub use ops::{create, rename};
pub use paths::{exact_name, on_disk};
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
    #[error("\"{0}\" is the short name of \"{1}\", which is left as it is")]
    ShortName(String, String),
    #[error("Windows drops a dot or a space at the end of a name, so it would act on another file than \"{0}\"")]
    Inexact(String),
    #[error("not a file")]
    NotAFile,
    #[error("not a picture DogEar can show")]
    NotAnImage,
    #[error("the picture is too large to show")]
    ImageTooLarge,
    #[error("\"{0}\" cannot be copied onto itself")]
    OntoItself(String),
    #[error("the folder \"{0}\" cannot be copied into itself")]
    IntoItself(String),
    #[error("\"{0}\" holds what is being copied")]
    HoldsSource(String),
    #[error("a file and a folder cannot replace each other: \"{0}\"")]
    OtherKind(String),
    #[error("\"{0}\" is a link there; nothing is written through it")]
    LinkThere(String),
    #[error("two of the items are named \"{0}\"")]
    Twice(String),
    #[error("not a tab id")]
    BadTabId,
    #[error("the file could not be put back; the new text is in {0}")]
    Stranded(String),
    #[error("the file changed while it was saved; what was there is in {0}")]
    Displaced(String),
}

pub type Result<T> = std::result::Result<T, FilesError>;
