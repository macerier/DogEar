//! One thread that follows the running Claude tabs: the hook's events, which tell the page
//! what each session is doing, and its record, the transcript and, after a resume, whether
//! Claude is still there.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use dogear_claude::events::{self, Event, Line, Source};
use dogear_claude::launch::find_transcript;
use dogear_claude::record;
use dogear_claude::resume_watch::{RecordEvent, RecordWatch, ResumeWatch, WatchEvent};
use dogear_claude::status::{Doubt, Machine, SessionState, Status};
use dogear_claude::transcripts::{last_activity, queue_was_empty};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::claude::{NoticeCleared, TabNotice};
use crate::claude_commands::{session_untracked, Causes, SESSION_UNTRACKED};
use crate::sessions::{Follow, TabSession};
use crate::state::{lock, Shared};

const STEP: Duration = Duration::from_secs(1);
/// While a resume is being watched.
const WATCH_STEP: Duration = Duration::from_millis(500);
/// How often the events are read: what the page shows is at most this much late.
const EVENT_STEP: Duration = Duration::from_millis(200);
/// How long a shell runs nothing before the Claude in it counts as gone: one look at the
/// processes can fail.
const GONE_AFTER: Duration = Duration::from_secs(1);
/// How long a key waits before it counts as the answer to a dialog: a refusal says so
/// itself a moment later, and the session must not look at work in between.
const ANSWER_SETTLE_MS: u64 = 150;
/// How long the transcript is looked at when a turn ends with a message counted as queued:
/// Claude Code writes it a moment after the hook.
const DOUBT_FOR: Duration = Duration::from_secs(5);
/// A line this much older than the start of the tab is of the terminal before.
const STALE_MS: u64 = 1000;
/// How long a new terminal may take to show the Claude it starts.
const STARTING: Duration = Duration::from_secs(10);
/// Longest the last pass may hold up the exit.
const LAST_PASS_MAX: Duration = Duration::from_secs(1);

/// Unix milliseconds, as the hook writes them.
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// What the page is told about the session of a tab.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabStatus {
    pub tab_id: String,
    #[serde(flatten)]
    pub status: Status,
}

impl TabStatus {
    fn new(id: Uuid, status: Status) -> Self {
        Self {
            tab_id: id.to_string(),
            status,
        }
    }
}

/// What a start of a Claude tab runs.
#[derive(Debug, Clone, Copy, Default)]
pub struct Start {
    pub resumed: bool,
    /// Claude was started; not so for a tab left as a shell.
    pub claude: bool,
    pub causes: Causes,
}

#[derive(Default)]
struct Watches {
    follow: Follow,
    resume: Option<ResumeWatch>,
    record: Option<RecordWatch>,
    /// The saved text of the shell this tab was has been removed.
    spent: bool,
}

/// The transcript being looked at to settle a doubt.
struct Look {
    doubt: Doubt,
    until: Instant,
    transcript: Option<PathBuf>,
    /// Its size at the last read: nothing new, nothing to read.
    read: u64,
}

/// What the session of one start of a tab is doing.
#[derive(Default)]
struct Follower {
    events: events::Reader,
    machine: Machine,
    /// Since when the shell has run nothing although there should be a Claude in it.
    childless: Option<Instant>,
    /// The processes of the terminal at the last look that found a child.
    with_child: Option<Vec<u32>>,
    look: Option<Look>,
}

/// An Enter or a digit that reached a terminal.
struct Answered {
    tab_id: Uuid,
    generation: u64,
    at: u64,
}

/// One start of a Claude tab.
struct Running {
    generation: u64,
    launched_at: u64,
    started: Instant,
    /// The shell has ended.
    ended: AtomicBool,
    /// A resume watch may still report a failure.
    watching: AtomicBool,
    causes: Causes,
    state: Mutex<Watches>,
    follower: Mutex<Follower>,
}

#[derive(Default)]
struct Inner {
    tabs: HashMap<Uuid, Arc<Running>>,
    /// What the page was last told. It outlasts a start, so that the next one can take
    /// it back.
    told: HashMap<Uuid, Status>,
    answered: Vec<Answered>,
    /// A tab started or ended: the full pass does not wait for its turn.
    due: bool,
    stopping: bool,
}

#[derive(Default)]
pub struct Tracker {
    inner: Mutex<Inner>,
    wake: Condvar,
}

impl Tracker {
    /// Before the terminal starts. A generation that is not newer changes nothing.
    pub fn register(&self, state_dir: &Path, tab_id: Uuid, generation: u64, start: Start) {
        let mut inner = lock(&self.inner);
        if inner
            .tabs
            .get(&tab_id)
            .is_some_and(|t| t.generation >= generation)
        {
            return;
        }
        // The events start anew with the terminal.
        let _ = events::remove(state_dir, &tab_id.to_string());
        let running = Running {
            generation,
            launched_at: now_ms(),
            started: Instant::now(),
            ended: AtomicBool::new(false),
            watching: AtomicBool::new(start.resumed),
            causes: start.causes,
            state: Mutex::new(Watches {
                follow: Follow::default(),
                resume: start.resumed.then(ResumeWatch::new),
                record: start.claude.then(RecordWatch::default),
                spent: false,
            }),
            follower: Mutex::default(),
        };
        inner.tabs.insert(tab_id, Arc::new(running));
        inner.due = true;
        self.wake.notify_all();
    }

    /// The shell ended by itself: one more pass, then nothing.
    pub fn ended(&self, tab_id: Uuid, generation: u64) {
        let mut inner = lock(&self.inner);
        if let Some(tab) = inner.tabs.get(&tab_id) {
            if tab.generation == generation {
                tab.ended.store(true, Ordering::SeqCst);
                inner.due = true;
                self.wake.notify_all();
            }
        }
    }

    /// That start did not happen.
    pub fn failed(&self, tab_id: Uuid, generation: u64) {
        let mut inner = lock(&self.inner);
        if inner
            .tabs
            .get(&tab_id)
            .is_some_and(|t| t.generation == generation)
        {
            inner.tabs.remove(&tab_id);
        }
    }

    pub fn forget(&self, tab_id: Uuid) {
        let mut inner = lock(&self.inner);
        inner.tabs.remove(&tab_id);
        inner.told.remove(&tab_id);
    }

    /// The tab was sent Enter or a digit.
    pub fn answered(&self, tab_id: &str, generation: u64) {
        let Ok(tab_id) = Uuid::parse_str(tab_id) else {
            return;
        };
        let at = now_ms();
        let mut inner = lock(&self.inner);
        if inner.tabs.contains_key(&tab_id) {
            inner.answered.push(Answered {
                tab_id,
                generation,
                at,
            });
        }
    }

    /// For a page that loads: what is known about the tabs.
    pub fn statuses(&self) -> Vec<TabStatus> {
        lock(&self.inner)
            .told
            .iter()
            .filter(|(_, status)| status.state != SessionState::Unknown)
            .map(|(id, status)| TabStatus::new(*id, *status))
            .collect()
    }

    /// Whether the shell of a Claude tab is there.
    pub fn running(&self, tab_id: Uuid) -> bool {
        lock(&self.inner)
            .tabs
            .get(&tab_id)
            .is_some_and(|t| !t.ended.load(Ordering::SeqCst))
    }

    /// A tab so freshly started that its Claude may not be seen yet.
    pub fn starting(&self, tab_id: Uuid) -> bool {
        lock(&self.inner)
            .tabs
            .get(&tab_id)
            .is_some_and(|t| t.started.elapsed() < STARTING && !t.ended.load(Ordering::SeqCst))
    }

    pub fn clear(&self) {
        let mut inner = lock(&self.inner);
        inner.tabs.clear();
        inner.told.clear();
        inner.answered.clear();
    }

    fn tabs(&self) -> Vec<(Uuid, Arc<Running>)> {
        lock(&self.inner)
            .tabs
            .iter()
            .map(|(id, tab)| (*id, tab.clone()))
            .collect()
    }

    fn current(&self, tab_id: Uuid, tab: &Arc<Running>) -> bool {
        lock(&self.inner)
            .tabs
            .get(&tab_id)
            .is_some_and(|t| Arc::ptr_eq(t, tab))
    }

    /// Whether the status is news for the page, which from now on knows it.
    fn tell(&self, tab_id: Uuid, tab: &Arc<Running>, status: Status) -> bool {
        let mut inner = lock(&self.inner);
        if !inner.tabs.get(&tab_id).is_some_and(|t| Arc::ptr_eq(t, tab)) {
            return false;
        }
        let before = inner.told.insert(tab_id, status);
        before.unwrap_or_default() != status
    }

    /// Sleeps until the events are due to be read, not at all when a tab started or
    /// ended. `None` when the application is closing.
    fn wait(&self) -> Option<News> {
        let mut inner = lock(&self.inner);
        while !inner.stopping && inner.tabs.is_empty() {
            inner = self
                .wake
                .wait(inner)
                .unwrap_or_else(PoisonError::into_inner);
        }
        if !inner.stopping && !inner.due {
            inner = self
                .wake
                .wait_timeout(inner, EVENT_STEP)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        let now = now_ms();
        let (answered, settling) = std::mem::take(&mut inner.answered)
            .into_iter()
            .partition(|a| now.saturating_sub(a.at) >= ANSWER_SETTLE_MS);
        inner.answered = settling;
        (!inner.stopping).then(|| News {
            due: std::mem::take(&mut inner.due),
            answered,
        })
    }

    fn step(&self) -> Duration {
        let watching = lock(&self.inner)
            .tabs
            .values()
            .any(|t| t.watching.load(Ordering::SeqCst));
        if watching {
            WATCH_STEP
        } else {
            STEP
        }
    }
}

struct News {
    due: bool,
    answered: Vec<Answered>,
}

pub fn spawn(app: Shared, handle: AppHandle) {
    thread::spawn(move || {
        let mut full = Instant::now();
        while let Some(news) = app.tracker.wait() {
            let tabs = app.tracker.tabs();
            for (id, tab) in &tabs {
                follow_events(&app, &handle, *id, tab, &news.answered);
            }
            if news.due || Instant::now() >= full {
                for (id, tab) in &tabs {
                    pass(&app, Some(&handle), *id, tab);
                }
                full = Instant::now() + app.tracker.step();
            }
        }
    });
}

/// Takes in what the hook added and what was typed, and tells the page of a change.
fn follow_events(
    app: &Shared,
    handle: &AppHandle,
    id: Uuid,
    running: &Arc<Running>,
    answered: &[Answered],
) {
    let Some(file) = events::path(&app.state_dir, &id.to_string()) else {
        return;
    };
    let mut follower = lock(&running.follower);
    for line in follower.events.read(&file) {
        if line.at + STALE_MS < running.launched_at {
            continue;
        }
        let activity = resumed_activity(app, id, &line);
        follower.machine.event(&line, activity);
    }
    for answer in answered {
        if answer.tab_id == id && answer.generation == running.generation {
            follower.machine.answered(answer.at);
        }
    }
    if running.ended.load(Ordering::SeqCst) {
        follower.machine.shell_ended(now_ms());
    }
    // A command left in the background stops counting as work with time alone.
    follower.machine.tick(now_ms());
    settle(app, id, &mut follower);
    report(app, handle, id, running, follower.machine.status());
}

/// For the start of a resumed session: when its conversation was last active.
fn resumed_activity(app: &Shared, id: Uuid, line: &Line) -> Option<u64> {
    let resume = Event::Start {
        source: Source::Resume,
    };
    if line.event != resume || !line.plugin {
        return None;
    }
    last_activity(&transcript(app, id, &line.session)?, line.at)
}

fn transcript(app: &Shared, id: Uuid, session: &str) -> Option<PathBuf> {
    let tab = app.tab(id)?;
    let record = record::read(&app.state_dir, &id.to_string());
    let recorded = record.and_then(|r| r.transcript_path);
    find_transcript(&app.claude.dir, recorded.as_deref(), &tab.cwd, session)
}

/// A turn that ended with a message counted as queued: the session waits after all when
/// its transcript shows that the message went into that turn.
fn settle(app: &Shared, id: Uuid, follower: &mut Follower) {
    let Some(doubt) = follower.machine.doubt() else {
        follower.look = None;
        return;
    };
    if follower.look.as_ref().is_none_or(|l| l.doubt != doubt) {
        follower.look = Some(Look {
            transcript: transcript(app, id, &doubt.session),
            until: Instant::now() + DOUBT_FOR,
            read: 0,
            doubt,
        });
    }
    let Some(look) = &mut follower.look else {
        return;
    };
    let Some(file) = &look.transcript else { return };
    let size = std::fs::metadata(file).map_or(0, |m| m.len());
    if size == look.read || Instant::now() > look.until {
        return;
    }
    look.read = size;
    let doubt = &look.doubt;
    if queue_was_empty(file, doubt.queued, doubt.end, doubt.interrupted) {
        follower.machine.settle(doubt);
    }
}

fn report(app: &Shared, handle: &AppHandle, id: Uuid, running: &Arc<Running>, status: Status) {
    if app.tracker.tell(id, running, status) {
        let _ = handle.emit("tab-status", TabStatus::new(id, status));
    }
}

/// Whether the shell runs something. While the list of processes is the one that had a
/// child, they are not looked at: with many idle tabs, looking every time costs. "No
/// child" is never remembered, since one look can fail.
fn has_child(app: &Shared, tab_id: &str, running: &Running) -> bool {
    let ids = app.ptys.process_ids(tab_id);
    let mut follower = lock(&running.follower);
    if follower.with_child.as_ref() == Some(&ids) {
        return true;
    }
    let busy = !app.ptys.busy(&[tab_id]).is_empty();
    follower.with_child = busy.then_some(ids);
    busy
}

/// A Claude that is gone without having said so, as far as the shell's processes tell.
fn follow_child(
    app: &Shared,
    handle: &AppHandle,
    id: Uuid,
    running: &Arc<Running>,
    has_child: bool,
) {
    let mut follower = lock(&running.follower);
    if has_child {
        follower.childless = None;
    } else if follower
        .childless
        .get_or_insert_with(Instant::now)
        .elapsed()
        >= GONE_AFTER
    {
        follower.machine.child_gone(now_ms());
        report(app, handle, id, running, follower.machine.status());
    }
}

/// Stops the thread and reads once more what the running tabs recorded, so that the last
/// save has it. Nothing is sent to the page.
pub fn finish(app: &Shared) {
    {
        lock(&app.tracker.inner).stopping = true;
        app.tracker.wake.notify_all();
    }
    let tabs = app.tracker.tabs();
    if tabs.is_empty() {
        return;
    }
    let (done, wait) = mpsc::channel();
    let app_of_pass = app.clone();
    thread::spawn(move || {
        for (id, tab) in tabs {
            pass(&app_of_pass, None, id, &tab);
        }
        let _ = done.send(());
    });
    let _ = wait.recv_timeout(LAST_PASS_MAX);
    app.tracker.clear();
}

/// Without a `handle` this is the last pass.
fn pass(app: &Shared, handle: Option<&AppHandle>, id: Uuid, running: &Arc<Running>) {
    let tab_id = id.to_string();
    // Read first: what the shell's end left behind is still seen.
    let ended = running.ended.load(Ordering::SeqCst);
    let mut state = lock(&running.state);
    // Read under the lock: the other pass, at exit, may just have stored more.
    let Some(tab) = app.tab(id) else {
        app.tracker.forget(id);
        return;
    };
    let record = record::read(&app.state_dir, &tab_id);
    let watches = &mut *state;
    let session = watches.follow.update(
        &app.claude.dir,
        &tab.cwd,
        TabSession::of(&tab),
        record.as_ref(),
    );
    let snapshot = app.set_session(id, &session);
    let recorded = record.is_some_and(|r| r.written_since(running.launched_at));
    // Claude is back and redraws its conversation. Not before this is known: a resume
    // that fails leaves the tab a shell, which keeps its text.
    if recorded && !watches.spent {
        watches.spent = true;
        app.history_remove(id);
    }
    let Some(handle) = handle else { return };
    if let Some(snapshot) = snapshot {
        let _ = handle.emit("snapshot", snapshot);
    }
    if ended {
        // It may have ended after the events were read.
        follow_events(app, handle, id, running, &[]);
        app.tracker.failed(id, running.generation);
        return;
    }
    let expected = lock(&running.follower).machine.expects_child();
    let wanted = expected
        || watches.resume.is_some()
        || watches
            .record
            .as_ref()
            .is_some_and(RecordWatch::needs_child);
    if !wanted && !recorded {
        return;
    }
    let has_child = wanted && has_child(app, &tab_id, running);
    let elapsed = running.started.elapsed();
    if expected {
        follow_child(app, handle, id, running, has_child);
    }

    let mut resume = None;
    if let Some(watcher) = &mut watches.resume {
        resume = watcher.observe(elapsed, has_child, recorded);
        let finished = watcher.finished();
        if finished {
            watches.resume = None;
        }
        if finished || resume == Some(WatchEvent::Failed) {
            running.watching.store(false, Ordering::SeqCst);
        }
    }
    let mut tracked = None;
    if let Some(watcher) = &mut watches.record {
        tracked = watcher.observe(elapsed, has_child, recorded);
        if recorded {
            watches.record = None;
        }
    }
    // Closed or restarted while this pass ran.
    if !app.tracker.current(id, running) {
        return;
    }
    let cleared = |code| {
        let cleared = NoticeCleared {
            code,
            tab_id: tab_id.clone(),
        };
        let _ = handle.emit("notice-cleared", cleared);
    };
    let code = "resume_failed";
    match resume {
        Some(WatchEvent::Failed) => {
            let notice = TabNotice {
                code,
                detail: String::new(),
                tab_id: tab_id.clone(),
            };
            let _ = handle.emit("notice", notice);
        }
        Some(WatchEvent::Withdrawn) => cleared(code),
        None => {}
    }
    match tracked {
        Some(RecordEvent::Untracked) => session_untracked(app, handle, id, running.causes),
        Some(RecordEvent::Recorded) => cleared(SESSION_UNTRACKED),
        None => {}
    }
}
