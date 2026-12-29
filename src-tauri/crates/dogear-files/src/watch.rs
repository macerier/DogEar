//! Telling the page what changed on disk. A root is watched with one handle for everything
//! below it, so that no folder in it is held open and can be renamed; a file outside it has
//! its folder watched, without what is below.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Weak};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;
use windows_sys::Win32::Foundation::{
    ERROR_IO_PENDING, ERROR_NOTIFY_ENUM_DIR, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Storage::FileSystem::{
    ReadDirectoryChangesW, FILE_ACTION_MODIFIED, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
    FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_CREATION,
    FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
    FILE_NOTIFY_CHANGE_SIZE,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

use crate::text::{follow_links, is_copy_temporary, TEMP_PREFIX};
use crate::{paths, win, Result};

/// The most paths one delivery names; beyond it, `rescan`.
pub const CHANGE_CAP: usize = 500;

/// A delivery waits for this much quiet, but not longer than `LATEST`.
const QUIET: Duration = Duration::from_millis(150);
const LATEST: Duration = Duration::from_millis(900);
/// How often a quiet watch looks whether its folder is still where it was. A rename of the
/// folder itself raises no notification.
const LOOK: u32 = 1000;
/// A folder whose watch keeps ending is tried less often, up to this far apart.
const SLOWEST: Duration = Duration::from_secs(8);
/// A watch that has lasted this long was a good one.
const SETTLED: Duration = Duration::from_secs(30);
/// Longest a request waits for folders other than the root. One that takes longer, on a share
/// that does not answer, is watched when it does.
const PATIENCE: Duration = Duration::from_millis(500);
/// In `u32`s: 64 KiB, the most a share takes.
const BUFFER: usize = 16 * 1024;

const FILTER: u32 = FILE_NOTIFY_CHANGE_FILE_NAME
    | FILE_NOTIFY_CHANGE_DIR_NAME
    | FILE_NOTIFY_CHANGE_ATTRIBUTES
    | FILE_NOTIFY_CHANGE_SIZE
    | FILE_NOTIFY_CHANGE_LAST_WRITE
    | FILE_NOTIFY_CHANGE_CREATION;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FilesChanged {
    pub paths: Vec<String>,
    pub rescan: bool,
}

/// Keys of paths, as `paths::key` makes them.
#[derive(Default)]
struct Interest {
    /// `None`: everything below the root.
    shown: Option<HashSet<String>>,
    files: HashSet<String>,
    /// Folders above what is shown or open: their going away matters.
    above: HashSet<String>,
    /// From the target of an open symbolic link to the links that lead there.
    links: HashMap<String, Vec<String>>,
}

fn parent(key: &str) -> Option<&str> {
    key.rsplit_once('\\').map(|(parent, _)| parent)
}

impl Interest {
    fn new(shown: Option<&[PathBuf]>, files: &[PathBuf]) -> Interest {
        let mut interest = Interest {
            shown: shown.map(|folders| folders.iter().map(|f| paths::key(f)).collect()),
            files: files.iter().map(|f| paths::key(f)).collect(),
            above: HashSet::new(),
            links: HashMap::new(),
        };
        for key in interest.shown.iter().flatten().chain(&interest.files) {
            let mut at = key.as_str();
            while let Some(up) = parent(at) {
                interest.above.insert(up.to_string());
                at = up;
            }
        }
        interest
    }

    fn wants(&self, key: &str, modified: bool, below_root: bool) -> bool {
        if self.files.contains(key) || (!modified && self.above.contains(key)) {
            return true;
        }
        match &self.shown {
            // Outside the root only the files asked for count.
            None => below_root,
            Some(shown) => {
                (!modified && shown.contains(key)) || parent(key).is_some_and(|p| shown.contains(p))
            }
        }
    }
}

#[derive(Default)]
struct Pending {
    paths: Vec<String>,
    seen: HashSet<String>,
    rescan: bool,
    first: Option<Instant>,
    last: Option<Instant>,
    done: bool,
}

#[derive(Default)]
struct Shared {
    interest: Mutex<Interest>,
    pending: Mutex<Pending>,
    wake: Condvar,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Shared {
    fn add(&self, paths: Vec<String>, rescan: bool) {
        if paths.is_empty() && !rescan {
            return;
        }
        let mut pending = lock(&self.pending);
        for path in paths {
            if pending.seen.contains(&path) {
                continue;
            }
            if pending.paths.len() == CHANGE_CAP {
                pending.rescan = true;
                break;
            }
            pending.seen.insert(path.clone());
            pending.paths.push(path);
        }
        pending.rescan |= rescan;
        let now = Instant::now();
        pending.first.get_or_insert(now);
        pending.last = Some(now);
        self.wake.notify_one();
    }

    fn deliver(&self, handler: impl Fn(FilesChanged)) {
        let mut pending = lock(&self.pending);
        while !pending.done {
            let (Some(first), Some(last)) = (pending.first, pending.last) else {
                pending = self
                    .wake
                    .wait(pending)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                continue;
            };
            let due = (last + QUIET).min(first + LATEST);
            let now = Instant::now();
            if now < due {
                pending = self
                    .wake
                    .wait_timeout(pending, due - now)
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .0;
                continue;
            }
            let change = FilesChanged {
                paths: std::mem::take(&mut pending.paths),
                rescan: std::mem::take(&mut pending.rescan),
            };
            pending.seen.clear();
            (pending.first, pending.last) = (None, None);
            drop(pending);
            handler(change);
            pending = lock(&self.pending);
        }
    }
}

fn event() -> io::Result<OwnedHandle> {
    // SAFETY: no attributes and no name; the handle, when made, is owned by the caller.
    let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a new handle that nothing else holds.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

/// For watching; shared for everything, deleting included, so the folder stays free to change.
fn open_folder(folder: &Path) -> io::Result<File> {
    File::options()
        .access_mode(FILE_LIST_DIRECTORY)
        .share_mode(7)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED)
        .open(folder)
}

/// Whether `folder` no longer leads to the directory held, renamed or removed as it may be.
fn moved(held: &File, folder: &Path) -> bool {
    match open_folder(folder) {
        Ok(now) => win::final_path(&now) != win::final_path(held),
        Err(_) => true,
    }
}

/// Stands for a share that takes long to answer.
#[cfg(test)]
const SLOW: &str = "dogear-slow-watch";
#[cfg(test)]
const SLOW_FOR: Duration = Duration::from_secs(4);

/// One folder being watched, by a thread of its own.
struct Watch {
    stop: Arc<OwnedHandle>,
    alive: Arc<AtomicBool>,
    folder: PathBuf,
    /// Held by the thread only, so that it closes when the thread gives up.
    directory: Weak<File>,
    thread: Option<JoinHandle<()>>,
}

impl Watch {
    fn start(folder: PathBuf, recursive: bool, shared: Arc<Shared>) -> io::Result<Watch> {
        #[cfg(test)]
        if folder.to_string_lossy().contains(SLOW) {
            std::thread::sleep(SLOW_FOR);
        }
        let directory = Arc::new(open_folder(&folder)?);
        if !directory.metadata()?.is_dir() {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        let stop = Arc::new(event()?);
        let done = event()?;
        let alive = Arc::new(AtomicBool::new(true));
        let (ready, started) = mpsc::channel();
        let held = Arc::downgrade(&directory);
        let watched = folder.clone();
        let thread = std::thread::Builder::new()
            .name("dogear-watch".into())
            .spawn({
                let (stop, alive) = (stop.clone(), alive.clone());
                move || {
                    let reader = Reader {
                        folder,
                        recursive,
                        directory,
                        done,
                        stop,
                        shared,
                    };
                    reader.run(ready);
                    alive.store(false, Ordering::Release);
                }
            })?;
        let watch = Watch {
            stop,
            alive,
            folder: watched,
            directory: held,
            thread: Some(thread),
        };
        // Changes made after this returns are seen.
        started
            .recv()
            .map_err(|_| io::Error::other("the watch did not start"))??;
        Ok(watch)
    }

    fn alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: the event lives as long as `self.stop`.
        unsafe { SetEvent(self.stop.as_raw_handle()) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct Reader {
    folder: PathBuf,
    recursive: bool,
    directory: Arc<File>,
    done: OwnedHandle,
    stop: Arc<OwnedHandle>,
    shared: Arc<Shared>,
}

impl Reader {
    fn run(self, ready: mpsc::Sender<io::Result<()>>) {
        let mut ready = Some(ready);
        let mut buffer = vec![0u32; BUFFER];
        loop {
            let mut overlapped = OVERLAPPED {
                hEvent: self.done.as_raw_handle(),
                ..Default::default()
            };
            // SAFETY: the buffer and `overlapped` stay where they are until the read is over:
            // every way out of this turn of the loop waits for it first.
            let started = unsafe {
                ResetEvent(overlapped.hEvent);
                ReadDirectoryChangesW(
                    self.directory.as_raw_handle(),
                    buffer.as_mut_ptr().cast(),
                    (BUFFER * 4) as u32,
                    i32::from(self.recursive),
                    FILTER,
                    std::ptr::null_mut(),
                    &mut overlapped,
                    None,
                )
            };
            let failure = io::Error::last_os_error();
            let started = started != 0 || failure.raw_os_error() == Some(ERROR_IO_PENDING as i32);
            if let Some(ready) = ready.take() {
                let _ = ready.send(if started { Ok(()) } else { Err(failure) });
                if !started {
                    return;
                }
            } else if !started {
                self.lost();
                return;
            }

            let handles = [overlapped.hEvent, self.stop.as_raw_handle()];
            let (woken, gone) = loop {
                // SAFETY: both handles are open.
                let woken = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, LOOK) };
                if woken != WAIT_TIMEOUT {
                    break (woken, false);
                }
                if moved(&self.directory, &self.folder) {
                    break (woken, true);
                }
            };
            let mut length = 0;
            if woken != WAIT_OBJECT_0 {
                // SAFETY: cancels the read above and waits until the kernel lets go of it.
                unsafe {
                    CancelIoEx(self.directory.as_raw_handle(), &overlapped);
                    GetOverlappedResult(
                        self.directory.as_raw_handle(),
                        &overlapped,
                        &mut length,
                        1,
                    );
                }
                if gone {
                    self.lost();
                }
                return;
            }
            // SAFETY: the read is over, as its event says.
            let read = unsafe {
                GetOverlappedResult(self.directory.as_raw_handle(), &overlapped, &mut length, 0)
            };
            let overflow = if read == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(ERROR_NOTIFY_ENUM_DIR as i32) {
                    self.lost();
                    return;
                }
                true
            } else {
                length == 0
            };
            if overflow {
                // A folder that is gone can answer with nothing, again and again.
                if !self.folder.is_dir() {
                    self.lost();
                    return;
                }
                self.shared.add(Vec::new(), true);
            } else {
                self.report(&buffer, length as usize);
                if moved(&self.directory, &self.folder) {
                    self.lost();
                    return;
                }
            }
        }
    }

    /// The folder was removed or renamed, or can no longer be read.
    fn lost(&self) {
        self.shared.add(vec![paths::string(&self.folder)], true);
    }

    fn report(&self, buffer: &[u32], length: usize) {
        // SAFETY: a view of the same memory as bytes, no longer than it is.
        let bytes: &[u8] = unsafe {
            std::slice::from_raw_parts(buffer.as_ptr().cast(), length.min(buffer.len() * 4))
        };
        let word = |at: usize| {
            bytes
                .get(at..at + 4)
                .map(|b| u32::from_ne_bytes([b[0], b[1], b[2], b[3]]))
        };
        let mut found = Vec::new();
        let interest = lock(&self.shared.interest);
        let mut at = 0;
        // Records of: offset of the next, action, length of the name in bytes, the name.
        while let (Some(next), Some(action), Some(size)) = (word(at), word(at + 4), word(at + 8)) {
            let Some(name) = bytes.get(at + 12..at + 12 + size as usize) else {
                break;
            };
            let (units, _) = name.as_chunks::<2>();
            let name: Vec<u16> = units.iter().map(|&unit| u16::from_ne_bytes(unit)).collect();
            let path = self.folder.join(String::from_utf16_lossy(&name));
            let temporary = path
                .file_name()
                .map(|n| n.to_string_lossy())
                .is_some_and(|n| n.starts_with(TEMP_PREFIX) || is_copy_temporary(&n));
            let modified = action == FILE_ACTION_MODIFIED;
            if !temporary {
                let key = paths::key(&path);
                found.extend(interest.links.get(&key).into_iter().flatten().cloned());
                if interest.wants(&key, modified, self.recursive) {
                    found.push(paths::string(&path));
                }
            }
            if next == 0 {
                break;
            }
            at += next as usize;
        }
        drop(interest);
        self.shared.add(found, false);
    }
}

/// Folders by their key and whether what is below counts.
type Folder = (String, bool);

#[derive(Default)]
struct State {
    /// The ticket of the request in force.
    latest: u64,
    wanted: HashMap<Folder, PathBuf>,
    watches: HashMap<Folder, Watch>,
    /// When a folder was last watched again, and how long to leave it if that watch ends.
    again: HashMap<Folder, (Instant, Duration)>,
    /// Folders being watched again right now.
    starting: HashSet<Folder>,
    done: bool,
}

impl State {
    fn watching(&self, key: &Folder) -> bool {
        self.watches.get(key).is_some_and(Watch::alive)
    }
}

#[derive(Default)]
struct Keeper {
    state: Mutex<State>,
    stop: Condvar,
}

impl Keeper {
    /// Once a second, starts the watches that are wanted and not there: of a folder that went
    /// away and came back, or was not there yet. Each on a thread of its own, as opening can
    /// take long on a share.
    fn run(self: Arc<Self>, shared: Arc<Shared>) {
        let mut state = lock(&self.state);
        loop {
            state = self
                .stop
                .wait_timeout(state, Duration::from_millis(LOOK.into()))
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
            if state.done {
                return;
            }
            let missing: Vec<(Folder, PathBuf)> = state
                .wanted
                .iter()
                .filter(|(key, _)| !state.watching(key) && !state.starting.contains(*key))
                .filter(|(key, _)| {
                    let again = state.again.get(*key);
                    again.is_none_or(|(at, delay)| at.elapsed() >= *delay)
                })
                .map(|(key, folder)| (key.clone(), folder.clone()))
                .collect();
            for (key, folder) in missing {
                state.starting.insert(key.clone());
                let (keeper, shared) = (self.clone(), shared.clone());
                std::thread::spawn(move || keeper.again(key, folder, shared));
            }
        }
    }

    fn again(&self, key: Folder, folder: PathBuf, shared: Arc<Shared>) {
        let watch = Watch::start(folder.clone(), key.1, shared.clone());
        let mut state = lock(&self.state);
        state.starting.remove(&key);
        let Ok(watch) = watch else { return };
        if state.done || !state.wanted.contains_key(&key) || state.watching(&key) {
            drop(state);
            return;
        }
        let delay = match state.again.get(&key) {
            Some((at, delay)) if at.elapsed() < SETTLED => (*delay * 2).min(SLOWEST),
            _ => Duration::from_secs(1),
        };
        state.again.insert(key.clone(), (Instant::now(), delay));
        let old = state.watches.insert(key, watch);
        // Anything may have happened in it meanwhile.
        shared.add(vec![paths::string(&folder)], true);
        drop(state);
        drop(old);
    }

    /// Sees that a wanted folder has a watch that reads what its path names now; `true` when
    /// one was started. Nothing is held while the disk is asked.
    fn ensure(&self, key: &Folder, folder: &Path, shared: &Arc<Shared>) -> io::Result<bool> {
        let held = {
            let state = lock(&self.state);
            let watch = state.watches.get(key).filter(|watch| watch.alive());
            watch.map(|watch| (watch.directory.clone(), watch.folder.clone()))
        };
        if let Some((directory, at)) = held {
            if directory
                .upgrade()
                .is_some_and(|directory| !moved(&directory, &at))
            {
                return Ok(false);
            }
        }
        let watch = Watch::start(folder.to_path_buf(), key.1, shared.clone())?;
        let mut state = lock(&self.state);
        let unused = if state.done || !state.wanted.contains_key(key) {
            Some(watch)
        } else {
            state.watches.insert(key.clone(), watch)
        };
        drop(state);
        drop(unused);
        Ok(true)
    }
}

/// The folder a file needs watched of its own: none below the root.
fn outside(root: &Option<Folder>, file: &Path) -> Option<PathBuf> {
    let key = paths::key(file);
    let inside = root.as_ref().is_some_and(|(root, _)| {
        key.strip_prefix(root.as_str())
            .is_some_and(|rest| rest.starts_with('\\'))
    });
    file.parent().filter(|_| !inside).map(Path::to_path_buf)
}

/// Until everything that sends has ended, or `deadline`.
fn wait(finished: &mpsc::Receiver<()>, deadline: Instant) {
    while finished
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .is_ok()
    {}
}

/// The part of a request that asks the disk about the files of one folder.
struct Job {
    ticket: u64,
    root: Option<Folder>,
    files: Vec<PathBuf>,
    keeper: Arc<Keeper>,
    shared: Arc<Shared>,
}

impl Job {
    /// The folders that were not watched before.
    fn run(&self) -> Vec<String> {
        let mut started = Vec::new();
        let mut ensure = |folder: &Path| {
            let key = (paths::key(folder), false);
            // The folder of a file that is gone is not an error.
            if let Ok(true) = self.keeper.ensure(&key, folder, &self.shared) {
                started.push(paths::string(folder));
            }
        };
        if let Some(folder) = self
            .files
            .first()
            .and_then(|file| outside(&self.root, file))
        {
            ensure(&folder);
        }
        for file in self.files.iter().filter(|file| file.is_symlink()) {
            let Ok(target) = follow_links(file.clone()) else {
                continue;
            };
            let folder = outside(&self.root, &target);
            {
                let mut state = lock(&self.keeper.state);
                if state.latest != self.ticket {
                    break;
                }
                let mut interest = lock(&self.shared.interest);
                let of_target = interest.links.entry(paths::key(&target)).or_default();
                of_target.push(paths::string(file));
                if let Some(folder) = &folder {
                    state
                        .wanted
                        .insert((paths::key(folder), false), folder.clone());
                }
            }
            if let Some(folder) = folder {
                ensure(&folder);
            }
        }
        started
    }
}

pub struct Watcher {
    shared: Arc<Shared>,
    keeper: Arc<Keeper>,
    tickets: AtomicU64,
    delivery: Option<JoinHandle<()>>,
}

impl Watcher {
    /// `handler` is called on a thread of the watcher.
    pub fn new(handler: impl Fn(FilesChanged) + Send + 'static) -> Watcher {
        let shared = Arc::new(Shared::default());
        let delivery = std::thread::spawn({
            let shared = shared.clone();
            move || shared.deliver(handler)
        });
        let keeper = Arc::new(Keeper::default());
        // Not joined: it may be waiting on a share, and it ends by itself.
        std::thread::spawn({
            let (keeper, shared) = (keeper.clone(), shared.clone());
            move || keeper.run(shared)
        });
        Watcher {
            shared,
            keeper,
            tickets: AtomicU64::new(0),
            delivery: Some(delivery),
        }
    }

    /// The place of a request in line, for `watch_as`. Taken where requests still come one
    /// after the other.
    pub fn ticket(&self) -> u64 {
        self.tickets.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// `watch_as` with a ticket taken now.
    pub fn watch(
        &self,
        root: Option<&Path>,
        files: &[PathBuf],
        shown: Option<&[PathBuf]>,
    ) -> Result<()> {
        self.watch_as(self.ticket(), root, files, shown)
    }

    /// Replaces what is watched and what of it is sent: all of `root`, and the folder of each
    /// of `files` outside it, or of its target when it is a symbolic link. With `shown`, only
    /// the entries of those folders, the open `files` and the folders above either are sent. A
    /// watch that stays is not restarted; a folder that is not there, or goes away, is watched
    /// once it is back. Waits for the root, and only `PATIENCE` for the rest. Does nothing
    /// when a later ticket has been served.
    pub fn watch_as(
        &self,
        ticket: u64,
        root: Option<&Path>,
        files: &[PathBuf],
        shown: Option<&[PathBuf]>,
    ) -> Result<()> {
        let root = root.map(paths::plain);
        let root_key: Option<Folder> = root.as_deref().map(|root| (paths::key(root), true));
        let mut wanted: HashMap<Folder, PathBuf> = HashMap::new();
        if let (Some(key), Some(root)) = (&root_key, &root) {
            wanted.insert(key.clone(), root.clone());
        }
        // The files by their folder: what has to ask the disk about one folder waits for no other.
        let mut folders: HashMap<String, Vec<PathBuf>> = HashMap::new();
        for file in files {
            let file = paths::plain(file);
            if let Some(folder) = outside(&root_key, &file) {
                wanted.insert((paths::key(&folder), false), folder);
            }
            let of = file.parent().map(paths::key).unwrap_or_default();
            folders.entry(of).or_default().push(file);
        }
        {
            let mut state = lock(&self.keeper.state);
            if ticket < state.latest {
                return Ok(());
            }
            state.latest = ticket;
            *lock(&self.shared.interest) = Interest::new(shown, files);
            state.again.retain(|key, _| wanted.contains_key(key));
            state.wanted = wanted;
        }

        let deadline = Instant::now() + PATIENCE;
        let (done, finished) = mpsc::channel();
        for files in folders.into_values() {
            let job = Job {
                ticket,
                root: root_key.clone(),
                files,
                keeper: self.keeper.clone(),
                shared: self.shared.clone(),
            };
            let done = done.clone();
            std::thread::spawn(move || {
                let started = job.run();
                // Nobody waits any more: changes made until now were not seen.
                if done.send(()).is_err() {
                    let rescan = !started.is_empty();
                    job.shared.add(started, rescan);
                }
            });
        }
        drop(done);
        let mut failed = Ok(());
        if let (Some(key), Some(root)) = (&root_key, &root) {
            if let Err(error) = self.keeper.ensure(key, root, &self.shared) {
                failed = Err(error.into());
            }
        }
        wait(&finished, deadline);

        let mut state = lock(&self.keeper.state);
        if ticket < state.latest {
            return failed;
        }
        let unwanted: Vec<Folder> = state
            .watches
            .keys()
            .filter(|key| !state.wanted.contains_key(*key))
            .cloned()
            .collect();
        let unwanted: Vec<Watch> = unwanted
            .iter()
            .filter_map(|key| state.watches.remove(key))
            .collect();
        drop(state);
        // Closing one can wait for a share too.
        let (done, closed) = mpsc::channel();
        std::thread::spawn(move || {
            drop(unwanted);
            let _ = done.send(());
        });
        wait(&closed, deadline);
        failed
    }

    /// How many folders are being watched.
    pub fn watch_count(&self) -> usize {
        let state = lock(&self.keeper.state);
        state.watches.values().filter(|w| w.alive()).count()
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        let watches = {
            let mut state = lock(&self.keeper.state);
            state.done = true;
            std::mem::take(&mut state.watches)
        };
        drop(watches);
        self.keeper.stop.notify_one();
        lock(&self.shared.pending).done = true;
        self.shared.wake.notify_one();
        if let Some(delivery) = self.delivery.take() {
            let _ = delivery.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn a_slow_folder_holds_up_neither_the_root_nor_the_next_request() {
        let root = tempfile::tempdir().unwrap();
        let slow = tempfile::Builder::new().prefix(SLOW).tempdir().unwrap();
        let (send, changes) = mpsc::channel();
        let watcher = Watcher::new(move |change| {
            let _ = send.send(change);
        });
        let files = [slow.path().join("a")];
        for _ in 0..2 {
            let asked = Instant::now();
            watcher.watch(Some(root.path()), &files, None).unwrap();
            assert!(asked.elapsed() < SLOW_FOR / 2, "{:?}", asked.elapsed());
        }
        fs::write(root.path().join("r"), "x").unwrap();
        let first = changes.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(first.paths.iter().any(|p| p.ends_with("\\r")), "{first:?}");
        // The slow one arrives later, and says that changes may have been missed.
        let deadline = Instant::now() + SLOW_FOR * 2;
        while watcher.watch_count() < 2 {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(50));
        }
        let late = changes.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(late.rescan, "{late:?}");
    }
}
