//! The commands of `src/lib/files/contract.ts`, over `dogear-files`. All of them are `async`:
//! each touches the disk or takes long enough to be felt on the UI thread.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use dogear_claude::session_files::Bin;
use dogear_core::{path_key, Notice};
use dogear_files::{
    CopyCheck, CopyReport, DirEntry, DiskStamp, Draft, DraftRead, Looked, OnConflict, Opened,
    QuickIndex, QuickOpenList, QuickOpenMatch, ResolvedPath, SaveResult, TextFormat, Watcher,
    QUICK_OPEN_CAP,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::commands::{blocking, Answer};
use crate::recycle::RecycleBin;
use crate::state::{lock, DRAFTS_DIR};

pub struct Files {
    drafts: PathBuf,
    /// Gone once the application is exiting.
    watcher: Mutex<Option<Arc<Watcher>>>,
    quick: Mutex<Quick>,
    /// The copy into a tree that is being checked or made; one at a time.
    copy: Mutex<Option<Arc<Copying>>>,
}

/// How long the exit waits for a copy to take its part-written file away.
const COPY_END_MAX: Duration = Duration::from_secs(2);

#[derive(Default)]
struct Copying {
    stop: AtomicBool,
    written: AtomicUsize,
}

/// The list of quick open, held from start to end.
#[derive(Default)]
struct Quick {
    /// Set to stop the build that was started last.
    cancel: Arc<AtomicBool>,
    index: Option<Arc<QuickIndex>>,
}

impl Quick {
    /// Drops the list and cancels its build; returns the flag of the next one.
    fn start(&mut self) -> Arc<AtomicBool> {
        self.end();
        self.cancel = Arc::default();
        self.cancel.clone()
    }

    /// Keeps the list unless its build was overtaken by a start or an end.
    fn keep(&mut self, cancel: &AtomicBool, index: QuickIndex) -> bool {
        let wanted = !cancel.load(Ordering::Relaxed);
        if wanted {
            self.index = Some(Arc::new(index));
        }
        wanted
    }

    fn end(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        self.index = None;
    }
}

type Shared<'a> = State<'a, Arc<Files>>;

impl Files {
    pub fn new(handle: &AppHandle, state_dir: &Path) -> Arc<Files> {
        let events = handle.clone();
        let watcher = Watcher::new(move |change| {
            let _ = events.emit("files-changed", change);
        });
        Arc::new(Files {
            drafts: state_dir.join(DRAFTS_DIR),
            watcher: Mutex::new(Some(Arc::new(watcher))),
            quick: Mutex::default(),
            copy: Mutex::default(),
        })
    }
}

/// Ends the watching and a list still being built.
pub fn close(handle: &AppHandle) {
    if let Some(files) = handle.try_state::<Arc<Files>>() {
        lock(&files.quick).end();
        end_copy(&files.copy, COPY_END_MAX);
        let watcher = lock(&files.watcher).take();
        drop(watcher);
    }
}

/// Cancels the copy that runs and waits, at most `limit`, until it is over.
fn end_copy(copy: &Mutex<Option<Arc<Copying>>>, limit: Duration) {
    let deadline = Instant::now() + limit;
    loop {
        match lock(copy).as_ref() {
            Some(job) => job.stop.store(true, Ordering::Relaxed),
            None => return,
        }
        if Instant::now() >= deadline {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

/// Frees the place of the copy when its work is over, however it ended.
struct Running<'a>(&'a Mutex<Option<Arc<Copying>>>);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        *lock(self.0) = None;
    }
}

/// Runs `work` off the main thread and turns its error into the message the page is told.
async fn disk<T: Send + 'static>(
    work: impl FnOnce() -> dogear_files::Result<T> + Send + 'static,
) -> Answer<T> {
    blocking(work).await?.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn dir_list(root: PathBuf, dir: PathBuf) -> Answer<Vec<DirEntry>> {
    disk(move || dogear_files::dir_list(&root, &dir)).await
}

#[tauri::command]
pub async fn file_open(path: PathBuf) -> Answer<Opened> {
    disk(move || dogear_files::open(&path)).await
}

/// Raw bytes, not JSON: the page makes a picture of them.
#[tauri::command]
pub async fn image_read(path: PathBuf) -> Answer<tauri::ipc::Response> {
    let bytes = disk(move || dogear_files::image_read(&path)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn file_stamp(path: PathBuf) -> Answer<Option<Looked>> {
    disk(move || dogear_files::stamp(&path)).await
}

#[tauri::command]
pub async fn file_save(
    path: PathBuf,
    text: String,
    format: TextFormat,
    expected: Option<DiskStamp>,
) -> Answer<SaveResult> {
    disk(move || dogear_files::save(&path, &text, &format, expected.as_ref())).await
}

#[tauri::command]
pub async fn file_create(dir: PathBuf, name: String) -> Answer<String> {
    disk(move || dogear_files::create(&dir, &name)).await
}

#[tauri::command]
pub async fn path_rename(path: PathBuf, name: String) -> Answer<String> {
    disk(move || dogear_files::rename(&path, &name)).await
}

#[tauri::command]
pub async fn path_recycle(app: State<'_, crate::state::Shared>, path: PathBuf) -> Answer<()> {
    let roots: Vec<String> = app.store.read(|state| {
        let projects = state.projects.iter();
        projects.map(|project| project.path.clone()).collect()
    });
    blocking(move || recycle(&RecycleBin, &path, &roots)).await?
}

/// The only way to delete: `dogear-files` has none. A drive, a share or the folder of a
/// project (`roots`) is not taken.
fn recycle(bin: &impl Bin, path: &Path, roots: &[String]) -> Result<(), String> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(format!(
            "cannot be moved to the Recycle Bin: {}",
            path.display()
        ));
    }
    dogear_files::exact_name(path).map_err(|e| e.to_string())?;
    let key = path_key(&path.to_string_lossy());
    if roots.iter().any(|root| path_key(root) == key) {
        return Err(format!(
            "the folder of a project cannot be moved to the Recycle Bin: {}",
            path.display()
        ));
    }
    bin.recycle(path)
}

/// Whether `dir` is a folder of an open project or inside one. Judged by where the two really
/// are, so that a link in a project does not lead a copy out of it.
fn inside_a_project(dir: &Path, roots: &[String]) -> Result<(), String> {
    dogear_files::exact_name(dir).map_err(|e| e.to_string())?;
    let real = std::fs::canonicalize(dir)
        .map_err(|_| format!("the folder is not there: {}", dir.display()))?;
    let inside = roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|root| real.starts_with(root));
    if inside {
        Ok(())
    } else {
        Err(format!(
            "not a folder of an open project: {}",
            dir.display()
        ))
    }
}

/// Runs one walk over what is to be copied, after its destination was judged.
async fn copying<T: Send + 'static>(
    app: State<'_, crate::state::Shared>,
    files: Shared<'_>,
    dir: PathBuf,
    work: impl FnOnce(PathBuf, &Copying) -> dogear_files::Result<T> + Send + 'static,
) -> Answer<T> {
    let roots: Vec<String> = app.store.read(|state| {
        let projects = state.projects.iter();
        projects.map(|project| project.path.clone()).collect()
    });
    let files = files.inner().clone();
    let job = Arc::new(Copying::default());
    {
        let mut running = lock(&files.copy);
        if running.is_some() {
            return Err("a copy is still running".into());
        }
        *running = Some(job.clone());
    }
    // Freed by the work itself: at exit nobody may be left to take up its answer.
    blocking(move || {
        let _running = Running(&files.copy);
        inside_a_project(&dir, &roots)?;
        work(dir, &job).map_err(|e| e.to_string())
    })
    .await?
}

/// What a copy of `sources` into `dir` would meet; writes nothing.
#[tauri::command]
pub async fn copy_check(
    app: State<'_, crate::state::Shared>,
    files: Shared<'_>,
    dir: PathBuf,
    sources: Vec<PathBuf>,
) -> Answer<CopyCheck> {
    copying(app, files, dir, move |dir, job| {
        dogear_files::copy_check(&sources, &dir, &job.stop)
    })
    .await
}

#[tauri::command]
pub async fn copy_into(
    app: State<'_, crate::state::Shared>,
    files: Shared<'_>,
    dir: PathBuf,
    sources: Vec<PathBuf>,
    on_conflict: OnConflict,
    conflicts: Vec<String>,
) -> Answer<CopyReport> {
    copying(app, files, dir, move |dir, job| {
        let (stop, written) = (&job.stop, &job.written);
        dogear_files::copy_into(&sources, &dir, on_conflict, &conflicts, stop, written)
    })
    .await
}

/// The files written so far by the copy that runs.
#[tauri::command]
pub async fn copy_progress(files: Shared<'_>) -> Answer<usize> {
    let running = lock(&files.copy);
    Ok(running
        .as_ref()
        .map_or(0, |copy| copy.written.load(Ordering::Relaxed)))
}

#[tauri::command]
pub async fn copy_cancel(files: Shared<'_>) -> Answer<()> {
    if let Some(copy) = lock(&files.copy).as_ref() {
        copy.stop.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub async fn path_reveal(handle: AppHandle, path: PathBuf) -> Answer<()> {
    dogear_files::exact_name(&path).map_err(|e| e.to_string())?;
    blocking(move || handle.opener().reveal_item_in_dir(path))
        .await?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn files_watch(
    handle: AppHandle,
    root: Option<PathBuf>,
    files: Vec<PathBuf>,
    shown: Vec<PathBuf>,
) -> Answer<()> {
    // Not held while watching starts, so that exit is not kept waiting by a slow folder.
    let watcher = lock(&handle.state::<Arc<Files>>().watcher).clone();
    match watcher {
        Some(watcher) => {
            // Taken before the work is handed over, so that the latest request wins.
            let ticket = watcher.ticket();
            disk(move || watcher.watch_as(ticket, root.as_deref(), &files, Some(&shown))).await
        }
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn quick_open_start(files: Shared<'_>, root: PathBuf) -> Answer<QuickOpenList> {
    let files = files.inner().clone();
    // Before the work is handed over, so that an end that follows finds this flag.
    let cancel = lock(&files.quick).start();
    blocking(move || {
        let index = QuickIndex::build(&root, QUICK_OPEN_CAP, &cancel).map_err(|e| e.to_string())?;
        let kept = index.and_then(|index| {
            let summary = index.summary();
            lock(&files.quick).keep(&cancel, index).then_some(summary)
        });
        kept.ok_or_else(|| "cancelled".into())
    })
    .await?
}

#[tauri::command]
pub async fn quick_open_query(
    files: Shared<'_>,
    query: String,
    limit: usize,
) -> Answer<Vec<QuickOpenMatch>> {
    let index = lock(&files.quick).index.clone();
    let index = index.ok_or("the list is not open")?;
    blocking(move || index.query(&query, limit)).await
}

#[tauri::command]
pub async fn quick_open_end(files: Shared<'_>) -> Answer<()> {
    lock(&files.quick).end();
    Ok(())
}

#[tauri::command]
pub async fn paths_resolve(
    cwd: String,
    candidates: Vec<String>,
) -> Answer<Vec<Option<ResolvedPath>>> {
    blocking(move || dogear_files::paths_resolve(&cwd, &candidates)).await
}

#[tauri::command]
pub async fn draft_load(
    handle: AppHandle,
    files: Shared<'_>,
    tab_id: String,
) -> Answer<Option<Draft>> {
    let folder = files.drafts.clone();
    match disk(move || dogear_files::draft_read(&folder, &tab_id)).await? {
        DraftRead::Found(draft) => Ok(Some(draft)),
        DraftRead::None => Ok(None),
        DraftRead::SetAside(kept) => {
            let notice = Notice {
                code: "draft_unreadable".into(),
                detail: kept.display().to_string(),
            };
            let _ = handle.emit("notice", notice);
            Ok(None)
        }
    }
}

#[tauri::command]
pub async fn draft_save(files: Shared<'_>, tab_id: String, draft: Draft) -> Answer<()> {
    let folder = files.drafts.clone();
    disk(move || dogear_files::draft_save(&folder, &tab_id, &draft)).await
}

#[tauri::command]
pub async fn draft_delete(files: Shared<'_>, tab_id: String) -> Answer<()> {
    let folder = files.drafts.clone();
    disk(move || dogear_files::draft_delete(&folder, &tab_id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(names: &[&str]) -> QuickIndex {
        let names = names.iter().map(|n| n.to_string()).collect();
        QuickIndex::from_paths(Path::new(r"C:\p"), names)
    }

    /// Stands for the Recycle Bin, which tests leave alone.
    #[derive(Default)]
    struct Asked(std::cell::RefCell<Vec<PathBuf>>);

    impl Bin for Asked {
        fn recycle(&self, path: &Path) -> Result<(), String> {
            self.0.borrow_mut().push(path.into());
            Ok(())
        }
    }

    #[test]
    fn only_a_file_or_folder_by_its_full_path_goes_to_the_bin() {
        let bin = Asked::default();
        for refused in ["", "x.txt", r"..\x", r"C:\", "C:", r"\\server\share"] {
            assert!(recycle(&bin, Path::new(refused), &[]).is_err(), "{refused}");
        }
        assert!(bin.0.borrow().is_empty());
        recycle(&bin, Path::new(r"C:\p\x.txt"), &[]).unwrap();
        assert_eq!(*bin.0.borrow(), [PathBuf::from(r"C:\p\x.txt")]);
    }

    #[test]
    fn neither_a_project_root_nor_a_neighbour_of_the_named_file_goes_to_the_bin() {
        let bin = Asked::default();
        let roots = [r"C:\Work\Project".to_string()];
        for refused in [
            r"C:\Work\Project",
            r"c:\work\project\",
            "C:/Work/Project",
            r"\\?\C:\Work\Project",
            r"C:\Work\Project\sub\..",
            r"C:\Work\Project\foo.txt.",
            r"C:\Work\Project\foo.txt ",
            r"C:\Work\Project.\foo.txt",
        ] {
            assert!(
                recycle(&bin, Path::new(refused), &roots).is_err(),
                "{refused}"
            );
        }
        assert!(bin.0.borrow().is_empty());
        recycle(&bin, Path::new(r"C:\Work\Project\src"), &roots).unwrap();
        recycle(&bin, Path::new(r"C:\Work"), &roots).unwrap();
    }

    #[test]
    fn the_exit_waits_for_a_cancelled_copy_to_clean_up_but_not_for_ever() {
        let copy = Arc::new(Mutex::new(Some(Arc::new(Copying::default()))));
        let cleaned = Arc::new(AtomicBool::new(false));
        let (slot, done) = (copy.clone(), cleaned.clone());
        let job = lock(&copy).clone().unwrap();
        let work = thread::spawn(move || {
            let _running = Running(&slot);
            while !job.stop.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(1));
            }
            thread::sleep(Duration::from_millis(100));
            done.store(true, Ordering::Relaxed);
        });
        end_copy(&copy, Duration::from_secs(20));
        assert!(cleaned.load(Ordering::Relaxed));
        work.join().unwrap();

        let stuck = Mutex::new(Some(Arc::new(Copying::default())));
        let asked = Instant::now();
        end_copy(&stuck, Duration::from_millis(50));
        assert!(asked.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_copy_goes_only_into_a_project() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        let other = temp.path().join("other");
        std::fs::create_dir_all(project.join("src")).unwrap();
        std::fs::create_dir_all(other.join("deep")).unwrap();
        let roots = [project.to_string_lossy().into_owned()];
        assert!(inside_a_project(&project, &roots).is_ok());
        assert!(inside_a_project(&project.join("SRC"), &roots).is_ok());
        for refused in [
            other.clone(),
            temp.path().to_path_buf(),
            project.join("gone"),
            project.join(r"..\other"),
        ] {
            assert!(inside_a_project(&refused, &roots).is_err(), "{refused:?}");
        }
        let link = project.join("out");
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([&link, &other])
            .output()
            .unwrap();
        assert!(made.status.success());
        assert!(inside_a_project(&link.join("deep"), &roots).is_err());
    }

    #[test]
    fn a_list_lives_from_start_to_end() {
        let mut quick = Quick::default();
        let first = quick.start();
        assert!(quick.keep(&first, list(&["a"])));
        assert!(quick.index.is_some());
        quick.end();
        assert!(quick.index.is_none());
        assert!(first.load(Ordering::Relaxed));
    }

    #[test]
    fn a_new_start_cancels_the_one_before() {
        let mut quick = Quick::default();
        let first = quick.start();
        let second = quick.start();
        assert!(first.load(Ordering::Relaxed) && !second.load(Ordering::Relaxed));
        assert!(!quick.keep(&first, list(&["a"])), "too late");
        assert!(quick.index.is_none());
        assert!(quick.keep(&second, list(&["b"])));
    }

    #[test]
    fn a_build_that_ends_after_the_box_closed_keeps_nothing() {
        let mut quick = Quick::default();
        let cancel = quick.start();
        quick.end();
        assert!(!quick.keep(&cancel, list(&["a"])));
        assert!(quick.index.is_none());
    }
}
