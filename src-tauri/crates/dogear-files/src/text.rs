//! Reading a file as text and writing it back the way it was.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use dogear_core::RetryPolicy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{image, paths, win, FilesError, Result};

/// Up to here a file can be edited; above it opens read-only.
pub const EDIT_LIMIT: u64 = 5 * 1024 * 1024;
/// Above this a file is not opened at all.
pub const OPEN_LIMIT: u64 = 50 * 1024 * 1024;

/// A NUL this close to the start means the file is not text.
pub(crate) const SNIFF: usize = 8 * 1024;
/// How the temporary files of a save begin; the watcher leaves them out.
pub(crate) const TEMP_PREFIX: &str = ".dogear-save-";
/// Of the file a copy writes beside its target.
pub(crate) const COPY_PREFIX: &str = ".dogear-copy-";
/// How a file is renamed when it holds the only copy of something: nothing clears it away.
const KEPT_PREFIX: &str = ".dogear-kept-";
/// A leftover younger than this may be in use by a DogEar on another machine of a share.
const STALE_AFTER: u64 = 60 * 60;
const SHARE_READ_DELETE: u32 = 1 | 4;
const SHARING_VIOLATION: i32 = 32;

const READ_ONLY_ATTRIBUTE: u32 = 1;

/// The points of a save where a test can act as another program or make Windows fail.
#[allow(dead_code)]
enum Step<'a> {
    Written,
    Compared,
    Replace {
        target: &'a Path,
        new: &'a Path,
        backup: Option<&'a Path>,
    },
    PutBack,
}

#[cfg(not(test))]
fn step(_: Step) -> Option<io::Result<()>> {
    None
}
#[cfg(test)]
use tests::step;
#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Encoding {
    #[serde(rename = "utf-8")]
    Utf8,
    #[serde(rename = "utf-8-bom")]
    Utf8Bom,
    #[serde(rename = "utf-16le")]
    Utf16Le,
    #[serde(rename = "utf-16be")]
    Utf16Be,
    #[serde(rename = "windows-1252")]
    Windows1252,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
    Cr,
}

impl Eol {
    fn chars(self) -> &'static str {
        match self {
            Eol::Lf => "\n",
            Eol::Crlf => "\r\n",
            Eol::Cr => "\r",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFormat {
    pub encoding: Encoding,
    pub eol: Eol,
    /// Line breaks that differ from `eol`: the 0-based line each one ends, in order.
    pub odd_breaks: Vec<(u32, Eol)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiskStamp {
    /// Unix milliseconds.
    pub modified: u64,
    pub size: u64,
    pub hash: String,
}

/// The stamp of a file as it is now, with its read-only flag, which no stamp shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Looked {
    #[serde(flatten)]
    pub stamp: DiskStamp,
    pub read_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReadOnly {
    Large,
    Attribute,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedText {
    pub path: String,
    pub text: String,
    pub format: TextFormat,
    pub stamp: DiskStamp,
    pub read_only: Option<ReadOnly>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Opened {
    Text(OpenedText),
    Binary {
        path: String,
        size: u64,
    },
    /// A picture, whatever its name says. Its bytes are asked for with `image_read`.
    Image {
        path: String,
        size: u64,
        modified: u64,
        mime: &'static str,
    },
    TooLarge {
        path: String,
        size: u64,
    },
    Missing {
        path: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SaveResult {
    Saved {
        stamp: DiskStamp,
    },
    /// The disk does not hold what was expected: other content, no file, or a file where none
    /// was expected.
    Changed,
    Unencodable {
        character: String,
    },
}

pub fn open(path: &Path) -> Result<Opened> {
    paths::exact_name(path)?;
    let path = paths::plain(path);
    let shown = paths::string(&paths::on_disk(&path));
    let mut file = match open_to_read(&path) {
        Ok(file) => file,
        Err(error) if is_missing(&error) => return Ok(Opened::Missing { path: shown }),
        Err(error) => return Err(error.into()),
    };
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(FilesError::NotAFile);
    }
    let mut size = meta.len();
    let mut bytes = Vec::new();
    if size <= OPEN_LIMIT {
        (&mut file).take(SNIFF as u64).read_to_end(&mut bytes)?;
        if let Some(mime) = image::mime(&bytes, size) {
            return Ok(Opened::Image {
                path: shown,
                size,
                modified: millis(&meta),
                mime,
            });
        }
        // It may have grown since.
        let rest = OPEN_LIMIT + 1 - bytes.len() as u64;
        (&mut file).take(rest).read_to_end(&mut bytes)?;
        size = bytes.len() as u64;
    }
    if size > OPEN_LIMIT {
        return Ok(Opened::TooLarge { path: shown, size });
    }
    let Some((encoding, decoded)) = decode(&bytes) else {
        return Ok(Opened::Binary { path: shown, size });
    };
    let (text, eol, odd_breaks) = split_breaks(decoded);
    let read_only = if size > EDIT_LIMIT {
        Some(ReadOnly::Large)
    } else if meta.file_attributes() & READ_ONLY_ATTRIBUTE != 0 {
        Some(ReadOnly::Attribute)
    } else {
        None
    };
    Ok(Opened::Text(OpenedText {
        path: shown,
        text,
        format: TextFormat {
            encoding,
            eol,
            odd_breaks,
        },
        stamp: DiskStamp {
            modified: millis(&meta),
            size,
            hash: hex(&Sha256::digest(&bytes)),
        },
        read_only,
    }))
}

/// `None` when there is no such file.
pub fn stamp(path: &Path) -> Result<Option<Looked>> {
    paths::exact_name(path)?;
    let path = paths::plain(path);
    if is_device(&path) {
        return Err(FilesError::NotAFile);
    }
    let look = || {
        let mut file = File::open(&path)?;
        let read_only = file.metadata()?.file_attributes() & READ_ONLY_ATTRIBUTE != 0;
        let stamp = stamp_of(&mut file)?;
        Ok(Looked { stamp, read_only })
    };
    match retry(look) {
        Ok(looked) => Ok(Some(looked)),
        Err(error) if is_missing(&error) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// The disk is compared with `expected` after the new text is written aside, and immediately
/// before it replaces the file, with writers kept out in between. `None` expects no file: one
/// is made, with its folders, and one that is there, or appears meanwhile, is left as it is
/// and answers `Changed`.
pub fn save(
    path: &Path,
    text: &str,
    format: &TextFormat,
    expected: Option<&DiskStamp>,
) -> Result<SaveResult> {
    let bytes = match encode(text, format) {
        Ok(bytes) => bytes,
        Err(character) => {
            return Ok(SaveResult::Unencodable {
                character: character.to_string(),
            })
        }
    };
    paths::exact_name(path)?;
    let target = follow_links(paths::plain(path))?;
    let folder = target.parent().ok_or(FilesError::NotAFile)?;
    if expected.is_none() {
        fs::create_dir_all(folder)?;
    }
    remove_leftovers(folder);
    let new = match write_temp(folder, &bytes) {
        Ok(new) => new,
        // The folder of the file that was read is gone.
        Err(error) if expected.is_some() && is_missing(&error) => return Ok(SaveResult::Changed),
        Err(error) => return Err(error.into()),
    };
    step(Step::Written);

    let save = Save {
        backup: new.with_extension("bak"),
        target,
        new,
        bytes,
    };
    let result = save.over(expected);
    if !matches!(
        result,
        Err(FilesError::Stranded(_) | FilesError::Displaced(_))
    ) {
        // Gone already when the save went through.
        let _ = fs::remove_file(&save.new);
    }
    result
}

struct Save {
    target: PathBuf,
    /// The new text, next to the target until it takes its place.
    new: PathBuf,
    /// Where ReplaceFileW puts what it replaces.
    backup: PathBuf,
    bytes: Vec<u8>,
}

impl Save {
    fn over(&self, expected: Option<&DiskStamp>) -> Result<SaveResult> {
        let policy = RetryPolicy::default();
        let mut attempt = 1;
        loop {
            // Looked at again before every try: whoever held the file may have written it.
            match self.attempt(expected, attempt >= policy.attempts) {
                Err(FilesError::Io(error))
                    if attempt < policy.attempts && (may_pass(&error) || is_missing(&error)) =>
                {
                    attempt += 1;
                    std::thread::sleep(policy.delay);
                }
                result => return result,
            }
        }
    }

    fn saved(&self) -> Result<DiskStamp> {
        Ok(DiskStamp {
            modified: millis(&fs::metadata(&self.new)?),
            size: self.bytes.len() as u64,
            hash: hex(&Sha256::digest(&self.bytes)),
        })
    }

    /// A file that was not there: moved into place, which fails when something is there.
    fn create(&self) -> Result<SaveResult> {
        match fs::metadata(&self.target) {
            Ok(meta) if !meta.is_file() => return Err(FilesError::NotAFile),
            Ok(_) => return Ok(SaveResult::Changed),
            Err(error) if is_missing(&error) => {}
            Err(error) => return Err(error.into()),
        }
        let stamp = self.saved()?;
        step(Step::Compared);
        match win::move_new(&self.new, &self.target) {
            Ok(()) => Ok(SaveResult::Saved { stamp }),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(SaveResult::Changed),
            Err(error) => Err(error.into()),
        }
    }

    fn attempt(&self, expected: Option<&DiskStamp>, last: bool) -> Result<SaveResult> {
        let Some(expected) = expected else {
            return self.create();
        };
        let target = &self.target;
        match fs::metadata(target) {
            Ok(meta) if !meta.is_file() => return Err(FilesError::NotAFile),
            Ok(_) => {}
            Err(error) if is_missing(&error) => {}
            Err(error) => return Err(error.into()),
        }
        // Held until the replace is over, so that no one can start writing in between.
        let mut held = match File::options()
            .read(true)
            .share_mode(SHARE_READ_DELETE)
            .open(target)
        {
            Ok(file) => Some(file),
            Err(error) if is_missing(&error) => None,
            // A program that keeps the file open for writing must not stop it being saved.
            Err(error) if last && error.raw_os_error() == Some(SHARING_VIOLATION) => {
                Some(File::open(target)?)
            }
            Err(error) => return Err(error.into()),
        };
        let meta = held.as_ref().map(File::metadata).transpose()?;
        let same = match &mut held {
            Some(file) if meta.as_ref().is_some_and(|m| m.len() == expected.size) => {
                stamp_of(file)?.hash == expected.hash
            }
            _ => false,
        };
        if !same {
            return Ok(SaveResult::Changed);
        }
        if meta
            .as_ref()
            .is_some_and(|m| m.file_attributes() & READ_ONLY_ATTRIBUTE != 0)
        {
            return Err(FilesError::ReadOnly);
        }
        let saved = self.saved()?;
        step(Step::Compared);
        let replaced = step(Step::Replace {
            target,
            new: &self.new,
            backup: Some(&self.backup),
        })
        .unwrap_or_else(|| win::replace_file(target, &self.new, Some(&self.backup)));
        drop(held);
        if let Err(error) = replaced {
            if !self.finish(&error)? {
                return Err(error.into());
            }
        }
        match retry(|| read_stamp(&self.backup)) {
            // Another file was renamed over the target after the comparison.
            Ok(was) if was.hash != expected.hash => return self.give_back(&saved),
            Ok(_) => {}
            // Not there, or not to be checked: it stays, as it may be the only copy.
            Err(_) => return Ok(SaveResult::Saved { stamp: saved }),
        }
        let _ = retry(|| fs::remove_file(&self.backup));
        Ok(SaveResult::Saved { stamp: saved })
    }

    /// After a failed replace. Whichever way it failed, the target must hold a text again:
    /// `false` when that is the old one and the save can be tried again, `true` when the new
    /// one was moved there.
    fn finish(&self, error: &io::Error) -> Result<bool> {
        if matches!(self.target.try_exists(), Ok(true)) {
            return Ok(false);
        }
        let aside = self.backup.exists();
        if aside && put_back(&self.backup, &self.target).is_ok() {
            return Ok(false);
        }
        // Removed by someone else: the next try finds that out.
        if !aside && is_missing(error) {
            return Ok(false);
        }
        if put_back(&self.new, &self.target).is_ok() {
            return Ok(true);
        }
        let mut places = paths::string(&keep(&self.new));
        if self.backup.exists() {
            places = format!(
                "{places}, the old one in {}",
                paths::string(&keep(&self.backup))
            );
        }
        Err(FilesError::Stranded(places))
    }

    /// What was replaced is not what was compared: it goes back.
    fn give_back(&self, saved: &DiskStamp) -> Result<SaveResult> {
        let ours = retry(|| read_stamp(&self.target)).is_ok_and(|now| now.hash == saved.hash);
        // The new text takes the name it had before, and is removed from there.
        if ours && retry(|| win::replace_file(&self.target, &self.backup, Some(&self.new))).is_ok()
        {
            return Ok(SaveResult::Changed);
        }
        if !matches!(self.target.try_exists(), Ok(true))
            && put_back(&self.backup, &self.target).is_ok()
        {
            return Ok(SaveResult::Changed);
        }
        Err(FilesError::Displaced(paths::string(&keep(&self.backup))))
    }
}

fn put_back(from: &Path, to: &Path) -> io::Result<()> {
    step(Step::PutBack).unwrap_or_else(|| retry(|| win::move_new(from, to)))
}

/// Renames a leftover out of the reach of `remove_leftovers`; where it is now.
fn keep(file: &Path) -> PathBuf {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let kept = file.with_file_name(name.replacen(TEMP_PREFIX, KEPT_PREFIX, 1));
    match retry(|| win::move_new(file, &kept)) {
        Ok(()) => kept,
        Err(_) => file.to_path_buf(),
    }
}

/// The process and the Unix seconds in `.dogear-save-<pid>-<n>-<seconds>.tmp`, or in the same
/// with the prefix of a copy.
fn leftover(name: &str) -> Option<(u32, u64)> {
    let rest = name
        .strip_prefix(TEMP_PREFIX)
        .or_else(|| name.strip_prefix(COPY_PREFIX))?;
    let middle = rest.strip_suffix(".tmp")?;
    let mut parts = middle.split('-');
    let pid = parts.next()?.parse().ok()?;
    parts.next()?.parse::<u64>().ok()?;
    let seconds = parts.next()?.parse().ok()?;
    parts.next().is_none().then_some((pid, seconds))
}

/// A file a copy is writing, or left behind.
pub(crate) fn is_copy_temporary(name: &str) -> bool {
    name.starts_with(COPY_PREFIX) && leftover(name).is_some()
}

fn now_seconds() -> u64 {
    UNIX_EPOCH.elapsed().map_or(0, |d| d.as_secs())
}

/// What saves and copies that crashed left in `folder`. A backup stays: it may be all that is left of the file.
fn remove_leftovers(folder: &Path) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    let now = now_seconds();
    for entry in entries.flatten() {
        let Some((pid, made)) = entry.file_name().to_str().and_then(leftover) else {
            continue;
        };
        if now.saturating_sub(made) > STALE_AFTER
            && !win::process_runs(pid)
            && entry.file_type().is_ok_and(|kind| kind.is_file())
        {
            crate::copy::remove(&entry.path());
        }
    }
}

/// Access denied, sharing and lock violations, a mapped view, and ReplaceFileW giving up:
/// what a scanner or an indexer holding the file looks like.
fn may_pass(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(5 | 32 | 33 | 1175 | 1176 | 1224))
}

pub(crate) fn retry<T>(mut operation: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let policy = RetryPolicy::default();
    let mut attempt = 1;
    loop {
        match operation() {
            Err(error) if attempt < policy.attempts && may_pass(&error) => {
                attempt += 1;
                std::thread::sleep(policy.delay);
            }
            result => return result,
        }
    }
}

/// Opening a device can block or act.
fn is_device(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy());
    path.to_string_lossy().starts_with(r"\\.\") || name.is_some_and(|n| paths::is_device_name(&n))
}

pub(crate) fn open_to_read(path: &Path) -> io::Result<File> {
    if is_device(path) || path.is_dir() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file"));
    }
    retry(|| File::open(path))
}

fn is_missing(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

fn read_stamp(path: &Path) -> io::Result<DiskStamp> {
    stamp_of(&mut File::open(path)?)
}

/// Reads from where `file` is to its end.
fn stamp_of(file: &mut File) -> io::Result<DiskStamp> {
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file"));
    }
    let mut hasher = Sha256::new();
    let mut chunk = vec![0; 64 * 1024];
    let mut size = 0;
    loop {
        let read = file.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        hasher.update(&chunk[..read]);
        size += read as u64;
    }
    Ok(DiskStamp {
        modified: millis(&meta),
        size,
        hash: hex(&hasher.finalize()),
    })
}

fn millis(meta: &fs::Metadata) -> u64 {
    let since = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok());
    since.map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The file a chain of symbolic links ends at, which need not exist.
pub(crate) fn follow_links(mut path: PathBuf) -> Result<PathBuf> {
    for _ in 0..32 {
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_symlink() => {
                let to = fs::read_link(&path)?;
                let from = path.parent().unwrap_or(Path::new("."));
                path = paths::plain(&from.join(to));
            }
            _ => return Ok(path),
        }
    }
    Err(io::Error::other("too many symbolic links").into())
}

fn write_temp(folder: &Path, bytes: &[u8]) -> io::Result<PathBuf> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let (pid, made) = (std::process::id(), now_seconds());
        let path = folder.join(format!("{TEMP_PREFIX}{pid}-{n}-{made}.tmp"));
        // The backup of this save takes the same name.
        if path.with_extension("bak").exists() {
            continue;
        }
        let mut file = match File::options().write(true).create_new(true).open(&path) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            file => file?,
        };
        if let Err(error) = file.write_all(bytes).and_then(|()| file.sync_all()) {
            drop(file);
            let _ = fs::remove_file(&path);
            return Err(error);
        }
        return Ok(path);
    }
}

/// `None` for what is not text. Whatever it returns encodes back to the same bytes.
fn decode(bytes: &[u8]) -> Option<(Encoding, String)> {
    if let Some(rest) = bytes.strip_prefix(b"\xff\xfe") {
        return utf16(rest, u16::from_le_bytes).map(|text| (Encoding::Utf16Le, text));
    }
    if let Some(rest) = bytes.strip_prefix(b"\xfe\xff") {
        return utf16(rest, u16::from_be_bytes).map(|text| (Encoding::Utf16Be, text));
    }
    if bytes[..bytes.len().min(SNIFF)].contains(&0) {
        return None;
    }
    if let Some(rest) = bytes.strip_prefix(b"\xef\xbb\xbf") {
        if let Ok(text) = std::str::from_utf8(rest) {
            return Some((Encoding::Utf8Bom, text.to_string()));
        }
    } else if let Ok(text) = std::str::from_utf8(bytes) {
        return Some((Encoding::Utf8, text.to_string()));
    }
    let (text, _) = encoding_rs::WINDOWS_1252.decode_without_bom_handling(bytes);
    Some((Encoding::Windows1252, text.into_owned()))
}

/// `None` for an odd length or a lone surrogate, which a `String` cannot keep.
fn utf16(bytes: &[u8], unit: fn([u8; 2]) -> u16) -> Option<String> {
    let (pairs, rest) = bytes.as_chunks::<2>();
    if !rest.is_empty() {
        return None;
    }
    char::decode_utf16(pairs.iter().map(|&p| unit(p)))
        .collect::<std::result::Result<_, _>>()
        .ok()
}

/// The text with `\n` only, its most frequent break and the breaks that differ from it.
fn split_breaks(text: String) -> (String, Eol, Vec<(u32, Eol)>) {
    let mut out = String::with_capacity(text.len());
    let mut breaks = Vec::new();
    let mut rest = text.as_str();
    while let Some(at) = rest.find(['\r', '\n']) {
        out.push_str(&rest[..at]);
        out.push('\n');
        let (eol, length) = if rest[at..].starts_with("\r\n") {
            (Eol::Crlf, 2)
        } else if rest[at..].starts_with('\r') {
            (Eol::Cr, 1)
        } else {
            (Eol::Lf, 1)
        };
        breaks.push(eol);
        rest = &rest[at + length..];
    }
    out.push_str(rest);

    let count = |eol| breaks.iter().filter(|&&b| b == eol).count();
    // A tie goes to the first here; so does a file without any break.
    let mut eol = Eol::Crlf;
    for other in [Eol::Lf, Eol::Cr] {
        if count(other) > count(eol) {
            eol = other;
        }
    }
    let odd = breaks
        .iter()
        .enumerate()
        .filter(|(_, &b)| b != eol)
        .map(|(line, &b)| (line as u32, b))
        .collect();
    (out, eol, odd)
}

/// The error is the first character the encoding lacks.
fn encode(text: &str, format: &TextFormat) -> std::result::Result<Vec<u8>, char> {
    let mut joined = String::with_capacity(text.len());
    let mut odd = format.odd_breaks.iter().peekable();
    let lines: Vec<&str> = text.split('\n').collect();
    for (index, line) in lines.iter().enumerate() {
        joined.push_str(line);
        let Some(next) = lines.get(index + 1) else {
            break;
        };
        let number = index as u32;
        while odd.next_if(|(at, _)| *at < number).is_some() {}
        let mut eol = odd
            .next_if(|(at, _)| *at == number)
            .map_or(format.eol, |&(_, eol)| eol);
        // `\r`, an empty line and `\n` would read back as one break.
        if eol == Eol::Cr && next.is_empty() {
            let following = odd
                .peek()
                .filter(|(at, _)| *at == number + 1)
                .map_or(format.eol, |&&(_, eol)| eol);
            let has_break = index + 2 < lines.len();
            if has_break && following == Eol::Lf {
                eol = Eol::Crlf;
            }
        }
        joined.push_str(eol.chars());
    }

    let utf16 = |bom: [u8; 2], unit: fn(u16) -> [u8; 2]| {
        let mut bytes = bom.to_vec();
        bytes.extend(joined.encode_utf16().flat_map(unit));
        bytes
    };
    Ok(match format.encoding {
        Encoding::Utf8 => joined.into_bytes(),
        Encoding::Utf8Bom => [b"\xef\xbb\xbf", joined.as_bytes()].concat(),
        Encoding::Utf16Le => utf16([0xff, 0xfe], u16::to_le_bytes),
        Encoding::Utf16Be => utf16([0xfe, 0xff], u16::to_be_bytes),
        Encoding::Windows1252 => {
            let (bytes, _, unmapped) = encoding_rs::WINDOWS_1252.encode(&joined);
            if unmapped {
                let lacks = |c: &char| {
                    let mut buffer = [0; 4];
                    encoding_rs::WINDOWS_1252
                        .encode(c.encode_utf8(&mut buffer))
                        .2
                };
                return Err(joined.chars().find(lacks).unwrap_or('?'));
            }
            bytes.into_owned()
        }
    })
}
