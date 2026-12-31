//! PTY lifecycle, one session per tab.
//!
//! Each session has a reader (terminal to channel, pausable), a sender (channel to the sink,
//! then the exit callback), a writer (input) and a waiter (process exit and ConPTY teardown).
//! A session that is killed also gets a closer, which closes ConPTY first and ends what is left
//! after a grace.
//! The manager lock only guards the table: nothing blocking happens under it.
//!
//! ConPTY asks the terminal for the cursor position when it starts (`ESC[6n`) and holds back
//! output until the answer arrives through [`PtyManager::write`].

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Once};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};

use crate::env::{self, Sources, TabEnv};
use crate::flow::Flow;
use crate::installed;
use crate::job::{Job, Part, ProcessInfo};
use crate::own_shell::{self, Processes};
use crate::shell;

const BATCH_MAX: usize = 64 * 1024;
const BATCH_WINDOW: Duration = Duration::from_millis(4);
const QUIET: Duration = Duration::from_millis(30);
/// After the shell exits, ConPTY is closed once nothing was read for this long...
const SETTLE: Duration = Duration::from_millis(50);
/// ...or after this long.
const SETTLE_MAX: Duration = Duration::from_millis(500);
const KILL_ALL_TIMEOUT: Duration = Duration::from_secs(3);
/// What the programs of a killed terminal have to leave by themselves after the console closed.
const CLOSE_GRACE: Duration = Duration::from_secs(2);
const CLOSE_POLL: Duration = Duration::from_millis(25);

#[derive(Clone, Debug)]
pub struct StartRequest {
    pub tab_id: String,
    pub generation: u64,
    pub cols: u16,
    pub rows: u16,
    pub cwd: PathBuf,
    /// Path or name from the settings; `None` picks `pwsh`, `powershell`, then `cmd`.
    pub shell: Option<String>,
    /// Command of the profile, run at startup.
    pub command: Option<String>,
    /// Command of a profile whose program is the tab's own shell: `shell` and
    /// `command` are then not used.
    pub own_shell: Option<String>,
    /// Variables of the profile.
    pub env: Vec<(String, String)>,
    pub state_dir: PathBuf,
    /// The Claude session it resumes: it starts once no closing terminal holds it.
    pub session: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum PtyError {
    #[error("working folder does not exist: {}", .0.display())]
    MissingCwd(PathBuf),
    #[error("shell not found: {0}")]
    ShellNotFound(String),
    #[error("the shell of this profile does not start: {0}")]
    OwnShell(String),
    #[error("cannot start the terminal: {0}")]
    Spawn(String),
    #[error("cannot set up the process job: {0}")]
    Job(#[source] std::io::Error),
    #[error("the application is closing")]
    Closing,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TabBusy {
    pub tab_id: String,
    pub processes: Vec<String>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Default)]
struct Done {
    state: Mutex<bool>,
    changed: Condvar,
}

impl Done {
    fn set(&self) {
        *lock(&self.state) = true;
        self.changed.notify_all();
    }

    fn get(&self) -> bool {
        *lock(&self.state)
    }

    fn wait_until(&self, deadline: Instant) {
        let timeout = deadline.saturating_duration_since(Instant::now());
        let _ = self
            .changed
            .wait_timeout_while(lock(&self.state), timeout, |done| !*done);
    }
}

/// What the last polled look at a terminal found.
#[derive(Default)]
struct Polled {
    ids: Vec<u32>,
    busy: Vec<String>,
    /// A second look at the same processes agreed: one look can fail.
    confirmed: bool,
}

struct Session {
    job: Job,
    root_pid: u32,
    processes: Processes,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    input: Mutex<Option<Sender<Vec<u8>>>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    flow: Flow,
    killed: AtomicBool,
    polled: Mutex<Polled>,
    /// The shell has exited.
    exited: Done,
    /// The console programs of the terminal were ended.
    end: Once,
    /// The process has exited and ConPTY is closed.
    closed: Arc<Done>,
}

impl Session {
    /// Does not block. Closes the console, which tells every program in it to leave, and ends
    /// what is still there at `deadline`. Killing first would give them no chance:
    /// Claude Code then counts a start that did not finish.
    fn kill(self: &Arc<Self>, deadline: Instant) {
        if self.killed.swap(true, Ordering::SeqCst) {
            return;
        }
        // The reader now drains and discards, which closing ConPTY may wait for.
        self.flow.close();
        lock(&self.input).take();
        if let Some(master) = lock(&self.master).take() {
            std::thread::spawn(move || drop(master));
        }
        let session = self.clone();
        std::thread::spawn(move || {
            session.exited.wait_until(deadline);
            // The shell may leave before the programs it started have.
            while !session.end.is_completed()
                && Instant::now() < deadline
                && !(session.exited.get() && session.job.busy(session.root_pid).is_empty())
            {
                std::thread::sleep(CLOSE_POLL);
            }
            session.end.call_once(|| {
                let _ = lock(&session.killer).kill();
                session.job.end_terminal(session.root_pid);
            });
        });
    }

    fn busy(&self) -> Vec<String> {
        let shell = match &self.processes {
            Processes::Behind(name) => Some(name.as_str()),
            _ => None,
        };
        let found = self.job.busy_behind(self.root_pid, shell);
        let mut names: Vec<String> = found.into_iter().map(|p| p.name).collect();
        // A program that has ended runs nothing.
        if let Processes::Itself(name) = &self.processes {
            if !self.exited.get() {
                names.insert(0, name.clone());
            }
        }
        names
    }

    fn pids(&self) -> Vec<u32> {
        let mut ids = self.job.pids().unwrap_or_default();
        ids.sort_unstable();
        ids
    }

    /// As [`Self::busy`], looking only until two looks at the same processes agree.
    fn busy_if_changed(&self) -> Vec<String> {
        let ids = self.pids();
        let mut polled = lock(&self.polled);
        let same = polled.ids == ids;
        if same && polled.confirmed {
            return polled.busy.clone();
        }
        let busy = self.busy();
        let confirmed = same && polled.busy == busy;
        *polled = Polled {
            ids,
            busy: busy.clone(),
            confirmed,
        };
        busy
    }

    fn killed(&self) -> bool {
        self.killed.load(Ordering::SeqCst)
    }

    fn resize(&self, cols: u16, rows: u16) {
        if let Some(master) = lock(&self.master).as_ref() {
            let _ = master.resize(size(cols, rows));
        }
    }

    fn write(&self, bytes: Vec<u8>) {
        if let Some(input) = lock(&self.input).as_ref() {
            let _ = input.send(bytes);
        }
    }
}

struct Slot {
    generation: u64,
    /// Tells apart two starts of one tab while the first is still spawning.
    ticket: u64,
    session: Option<Arc<Session>>,
    /// Size asked for while spawning.
    resized: Option<(u16, u16)>,
    /// The Claude sessions that run in the terminal.
    holds: Vec<String>,
    /// Set once nothing of this start is left.
    gone: Arc<Done>,
}

/// A terminal taken out of the table that may still be tearing down, or still spawning.
struct Retired {
    tab_id: String,
    holds: Vec<String>,
    gone: Arc<Done>,
}

#[derive(Default)]
struct Table {
    tabs: HashMap<String, Slot>,
    closing: Vec<Retired>,
    tickets: u64,
    /// The application is closing: nothing starts any more.
    refusing: bool,
    /// When the grace of the closing application ends; a late start has no longer one.
    ending: Option<Instant>,
}

impl Table {
    fn deadline(&self) -> Instant {
        self.ending.unwrap_or_else(|| Instant::now() + CLOSE_GRACE)
    }

    fn retire(&mut self, tab_id: &str, slot: Option<Slot>) {
        self.closing.retain(|retired| !retired.gone.get());
        let Some(slot) = slot else {
            return;
        };
        if let Some(session) = slot.session {
            session.kill(self.deadline());
        }
        self.closing.push(Retired {
            tab_id: tab_id.into(),
            holds: slot.holds,
            gone: slot.gone,
        });
    }

    fn still_closing(&self, matches: impl Fn(&Retired) -> bool) -> Vec<Arc<Done>> {
        self.closing
            .iter()
            .filter(|retired| !retired.gone.get() && matches(retired))
            .map(|retired| retired.gone.clone())
            .collect()
    }
}

/// Whether all of them were gone in time.
fn wait_all(closing: &[Arc<Done>]) -> bool {
    let deadline = Instant::now() + KILL_ALL_TIMEOUT;
    closing.iter().for_each(|gone| gone.wait_until(deadline));
    closing.iter().all(|gone| gone.get())
}

type EnvSource = Box<dyn Fn() -> Sources + Send + Sync>;

pub struct PtyManager {
    table: Mutex<Table>,
    env_source: EnvSource,
}

impl Default for PtyManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PtyManager {
    pub fn new() -> Self {
        Self::with_env_source(Sources::current)
    }

    pub fn with_env_source(source: impl Fn() -> Sources + Send + Sync + 'static) -> Self {
        Self {
            table: Mutex::default(),
            env_source: Box::new(source),
        }
    }

    /// The environment a terminal with these profile variables would get,
    /// without the variables of a tab.
    pub fn environment(&self, profile: &[(String, String)]) -> Vec<(OsString, OsString)> {
        let tab = TabEnv {
            tab_id: "",
            state_dir: OsStr::new(""),
            profile,
        };
        let mut vars = env::build(&(self.env_source)(), &tab);
        vars.retain(|(name, _)| !name.to_string_lossy().starts_with("DOGEAR_"));
        vars
    }

    /// Ends a terminal of the tab older than `generation` and waits until every earlier one
    /// is gone, so that nothing they still do is taken for the new one's. Blocks; not for the
    /// UI thread.
    pub fn end_older(&self, tab_id: &str, generation: u64) {
        let closing = {
            let mut table = lock(&self.table);
            if table
                .tabs
                .get(tab_id)
                .is_some_and(|slot| slot.generation < generation)
            {
                let slot = table.tabs.remove(tab_id);
                table.retire(tab_id, slot);
            }
            table.still_closing(|retired| retired.tab_id == tab_id)
        };
        wait_all(&closing);
    }

    /// Notes that the Claude session `id` runs in the tab's terminal.
    pub fn hold(&self, tab_id: &str, id: &str) {
        if let Some(slot) = lock(&self.table).tabs.get_mut(tab_id) {
            slot.holds.push(id.into());
        }
    }

    /// Waits for the closing terminals that hold the Claude session `id`. `false` when one
    /// is still there. Blocks; not for the UI thread.
    pub fn wait_for_session(&self, id: &str) -> bool {
        let closing = lock(&self.table).still_closing(|retired| {
            retired
                .holds
                .iter()
                .any(|held| held.eq_ignore_ascii_case(id))
        });
        wait_all(&closing)
    }

    /// From here on [`start`](Self::start) fails with [`PtyError::Closing`]. A start that is
    /// spawning goes on, and [`kill_all`](Self::kill_all) waits for it and ends it.
    pub fn refuse_starts(&self) {
        lock(&self.table).refusing = true;
    }

    /// Starts the terminal of a tab, replacing an older generation. A request that is not newer
    /// than what the tab has is ignored.
    ///
    /// `sink` receives the output, in order, from one thread. `on_exit` is called once, on that
    /// thread, after the last output, when the shell ends by itself. It is never called after
    /// [`kill`](Self::kill), [`kill_all`](Self::kill_all) or a replacement. Neither is called
    /// after a failed start.
    ///
    /// Blocks while the process is created; call it off the UI thread.
    pub fn start(
        &self,
        request: StartRequest,
        sink: impl FnMut(Vec<u8>) + Send + 'static,
        on_exit: impl FnOnce(u32) + Send + 'static,
    ) -> Result<(), PtyError> {
        self.end_older(&request.tab_id, request.generation);
        if let Some(id) = &request.session {
            self.wait_for_session(id);
        }
        let gone = Arc::new(Done::default());
        let ticket = {
            let mut table = lock(&self.table);
            if table.refusing {
                return Err(PtyError::Closing);
            }
            let newest = table.tabs.get(&request.tab_id).map(|slot| slot.generation);
            if newest.is_some_and(|newest| newest >= request.generation) {
                return Ok(());
            }
            table.tickets += 1;
            let ticket = table.tickets;
            let slot = Slot {
                generation: request.generation,
                ticket,
                session: None,
                resized: None,
                holds: request.session.iter().cloned().collect(),
                gone: gone.clone(),
            };
            let old = table.tabs.insert(request.tab_id.clone(), slot);
            table.retire(&request.tab_id, old);
            ticket
        };

        let spawned = spawn(&request, &(self.env_source)(), gone.clone());
        let mut table = lock(&self.table);
        let slot = table
            .tabs
            .get_mut(&request.tab_id)
            .filter(|slot| slot.ticket == ticket);
        let spawned = match spawned {
            Ok(spawned) => spawned,
            Err(error) => {
                gone.set();
                if slot.is_some() {
                    table.tabs.remove(&request.tab_id);
                }
                return Err(error);
            }
        };
        let session = spawned.session.clone();
        // Installed before any output exists, so that replies to it find the session.
        let resized = match slot {
            Some(slot) => {
                slot.session = Some(session.clone());
                slot.resized.take()
            }
            // Killed or replaced while spawning; the threads still run to tear it down.
            None => {
                session.kill(table.deadline());
                None
            }
        };
        drop(table);
        if let Some((cols, rows)) = resized {
            session.resize(cols, rows);
        }
        spawned.run(sink, on_exit);
        Ok(())
    }

    fn session(&self, tab_id: &str, generation: u64) -> Option<Arc<Session>> {
        lock(&self.table)
            .tabs
            .get(tab_id)
            .filter(|slot| slot.generation == generation)
            .and_then(|slot| slot.session.clone())
    }

    fn current(&self, tab_id: &str) -> Option<Arc<Session>> {
        lock(&self.table)
            .tabs
            .get(tab_id)
            .and_then(|slot| slot.session.clone())
    }

    /// Queues input; never blocks.
    pub fn write(&self, tab_id: &str, generation: u64, bytes: Vec<u8>) {
        if let Some(session) = self.session(tab_id, generation) {
            session.write(bytes);
        }
    }

    pub fn resize(&self, tab_id: &str, generation: u64, cols: u16, rows: u16) {
        let session = {
            let mut table = lock(&self.table);
            match table
                .tabs
                .get_mut(tab_id)
                .filter(|slot| slot.generation == generation)
            {
                Some(slot) if slot.session.is_none() => {
                    slot.resized = Some((cols, rows));
                    None
                }
                Some(slot) => slot.session.clone(),
                None => None,
            }
        };
        if let Some(session) = session {
            session.resize(cols, rows);
        }
    }

    /// The terminal has processed `bytes` of output.
    pub fn ack(&self, tab_id: &str, generation: u64, bytes: usize) {
        if let Some(session) = self.session(tab_id, generation) {
            session.flow.ack(bytes);
        }
    }

    /// The processes of the tab's terminal that `wanted` accepts; see [`Job::parts`].
    pub fn parts(&self, tab_id: &str, wanted: impl Fn(u32, &str) -> bool) -> Vec<Part> {
        self.current(tab_id)
            .map(|session| session.job.parts(session.root_pid, wanted))
            .unwrap_or_default()
    }

    /// Every process in the tab's job, the shell included.
    pub fn processes(&self, tab_id: &str) -> Vec<ProcessInfo> {
        self.current(tab_id)
            .map(|session| session.job.processes())
            .unwrap_or_default()
    }

    /// The tabs, out of `tab_ids`, that run something ending them would stop, besides their
    /// shell. Windowed programs and theirs stay alive, so they do not count. Work done inside
    /// the shell itself (a cmdlet) is not visible.
    pub fn busy<S: AsRef<str>>(&self, tab_ids: &[S]) -> Vec<TabBusy> {
        self.busy_by(tab_ids, Session::busy)
    }

    /// [`Self::busy`] for a poll: a terminal whose processes stay the same is soon not
    /// looked at again, which costs far less with many idle tabs. Before ending a
    /// terminal, ask `busy`.
    pub fn busy_polled<S: AsRef<str>>(&self, tab_ids: &[S]) -> Vec<TabBusy> {
        self.busy_by(tab_ids, Session::busy_if_changed)
    }

    fn busy_by<S: AsRef<str>>(
        &self,
        tab_ids: &[S],
        look: fn(&Session) -> Vec<String>,
    ) -> Vec<TabBusy> {
        tab_ids
            .iter()
            .filter_map(|tab_id| {
                let processes = look(&*self.current(tab_id.as_ref())?);
                (!processes.is_empty()).then(|| TabBusy {
                    tab_id: tab_id.as_ref().to_string(),
                    processes,
                })
            })
            .collect()
    }

    /// Every process of the tab's terminal. Much cheaper than [`Self::busy`], whose
    /// answer can only change when this list does.
    pub fn process_ids(&self, tab_id: &str) -> Vec<u32> {
        self.current(tab_id)
            .map(|session| session.pids())
            .unwrap_or_default()
    }

    /// Ends the tab's terminal: closes its console, then ends the shell and the console
    /// programs that are still there after a grace of 2 seconds. Returns without waiting.
    pub fn kill(&self, tab_id: &str) {
        let mut table = lock(&self.table);
        let slot = table.tabs.remove(tab_id);
        table.retire(tab_id, slot);
    }

    /// Ends every terminal, all at once, those still spawning included, and waits, at most
    /// 3 seconds in total, for them to close.
    pub fn kill_all(&self) {
        let closing = {
            let mut table = lock(&self.table);
            if table.refusing {
                table.ending = Some(table.deadline());
            }
            let slots: Vec<(String, Slot)> = table.tabs.drain().collect();
            for (tab_id, slot) in slots {
                table.retire(&tab_id, Some(slot));
            }
            table.still_closing(|_| true)
        };
        wait_all(&closing);
    }
}

impl Drop for PtyManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    let clamp = |n: u16| n.clamp(1, i16::MAX as u16);
    PtySize {
        cols: clamp(cols),
        rows: clamp(rows),
        pixel_width: 0,
        pixel_height: 0,
    }
}

struct Spawned {
    session: Arc<Session>,
    child: Box<dyn Child + Send + Sync>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    input: Receiver<Vec<u8>>,
}

fn spawn(
    request: &StartRequest,
    sources: &Sources,
    closed: Arc<Done>,
) -> Result<Spawned, PtyError> {
    // portable-pty would silently start in the home folder instead.
    if !request.cwd.is_dir() {
        return Err(PtyError::MissingCwd(request.cwd.clone()));
    }
    let tab = TabEnv {
        tab_id: &request.tab_id,
        state_dir: request.state_dir.as_os_str(),
        profile: &request.env,
    };
    let vars = env::build(sources, &tab);
    let path = vars
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.as_os_str())
        .unwrap_or(OsStr::new(""));
    let (program, launch, processes) = match &request.own_shell {
        Some(line) => {
            let distributions = installed::distributions();
            let own = own_shell::resolve(line, path, distributions.as_deref())
                .map_err(PtyError::OwnShell)?;
            let launch = shell::Launch {
                args: own.args,
                input: None,
            };
            (own.program, launch, own.processes)
        }
        None => {
            let shell = shell::resolve(request.shell.as_deref(), path).ok_or_else(|| {
                PtyError::ShellNotFound(request.shell.clone().unwrap_or_else(|| "pwsh".into()))
            })?;
            let launch = shell::launch(shell.kind, request.command.as_deref());
            (shell.path, launch, Processes::Seen)
        }
    };

    let mut command = CommandBuilder::new(&program);
    command.args(&launch.args);
    command.cwd(&request.cwd);
    // The builder pre-fills its own merge of the process and registry environment.
    command.env_clear();
    for (name, value) in vars {
        command.env(name, value);
    }

    let failed = |error: &dyn std::fmt::Display| PtyError::Spawn(error.to_string());
    let job = Job::kill_on_close().map_err(PtyError::Job)?;
    let pair = native_pty_system()
        .openpty(size(request.cols, request.rows))
        .map_err(|e| failed(&e))?;
    let reader = pair.master.try_clone_reader().map_err(|e| failed(&e))?;
    let writer = pair.master.take_writer().map_err(|e| failed(&e))?;
    let mut child = pair.slave.spawn_command(command).map_err(|e| failed(&e))?;
    drop(pair.slave);

    // portable-pty cannot create the process suspended or inside a job, so it runs unowned for
    // an instant; whatever it managed to start in between is adopted afterwards.
    let assigned = match (child.as_raw_handle(), child.process_id()) {
        // SAFETY: the handle stays open while `child` lives.
        (Some(handle), Some(pid)) => unsafe {
            job.assign(handle).map(|()| {
                job.adopt_descendants(pid, handle);
                pid
            })
        },
        _ => Err(std::io::Error::other("the process has no handle")),
    };
    let root_pid = match assigned {
        Ok(pid) => pid,
        Err(error) => {
            let _ = child.kill();
            // Closing ConPTY can block until its output is drained.
            drain_in_background(reader);
            return Err(PtyError::Job(error));
        }
    };

    let (send_input, input) = mpsc::channel();
    if let Some(bytes) = launch.input {
        let _ = send_input.send(bytes);
    }
    let session = Arc::new(Session {
        job,
        root_pid,
        processes,
        killer: Mutex::new(child.clone_killer()),
        input: Mutex::new(Some(send_input)),
        master: Mutex::new(Some(pair.master)),
        flow: Flow::default(),
        killed: AtomicBool::new(false),
        polled: Mutex::default(),
        exited: Done::default(),
        end: Once::new(),
        closed,
    });
    Ok(Spawned {
        session,
        child,
        reader,
        writer,
        input,
    })
}

fn drain_in_background(mut reader: Box<dyn Read + Send>) {
    std::thread::spawn(move || std::io::copy(&mut reader, &mut std::io::sink()));
}

impl Spawned {
    fn run(
        self,
        mut sink: impl FnMut(Vec<u8>) + Send + 'static,
        on_exit: impl FnOnce(u32) + Send + 'static,
    ) {
        let Spawned {
            session,
            mut child,
            mut reader,
            mut writer,
            input,
        } = self;

        std::thread::spawn(move || {
            for bytes in input {
                if writer
                    .write_all(&bytes)
                    .and_then(|_| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
        });

        let (output, chunks) = mpsc::channel::<Vec<u8>>();
        let (send_code, code) = mpsc::channel::<u32>();

        let reading = session.clone();
        std::thread::spawn(move || {
            let mut buffer = vec![0u8; 16 * 1024];
            loop {
                let read = match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => read,
                };
                if reading.flow.produced(read) {
                    // Keep draining even if nobody listens any more.
                    let _ = output.send(buffer[..read].to_vec());
                    reading.flow.wait_for_room();
                }
            }
        });

        let sending = session.clone();
        std::thread::spawn(move || {
            batch(chunks, |bytes| {
                if !sending.killed() {
                    sink(bytes);
                }
            });
            if let Ok(code) = code.recv() {
                if !sending.killed() {
                    on_exit(code);
                }
            }
        });

        std::thread::spawn(move || {
            let status = child.wait();
            session.exited.set();
            // The shell is gone: end the console programs it left behind, then flush and close
            // ConPTY, which is what ends the reader. A killed terminal is the closer's to end:
            // its programs may still be leaving.
            if session.killed() {
                session.end.wait();
            } else {
                session
                    .end
                    .call_once(|| session.job.end_terminal(session.root_pid));
            }
            session.flow.release();
            settle(&session);
            let _ = send_code.send(status.map_or(1, |status| status.exit_code()));
            lock(&session.input).take();
            let master = lock(&session.master).take();
            drop(master);
            session.closed.set();
        });
    }
}

/// Waits for ConPTY to hand over what the process wrote last.
fn settle(session: &Session) {
    let deadline = Instant::now() + SETTLE_MAX;
    let mut total = session.flow.total();
    while !session.killed() && Instant::now() < deadline {
        std::thread::sleep(SETTLE);
        let now = session.flow.total();
        if now == total {
            break;
        }
        total = now;
    }
}

/// ConPTY hands out output about a line at a time; one message per line is too slow for the
/// webview. Output that follows a quiet spell, such as a key echo, goes out at once, because a
/// timed wait lasts a whole Windows timer tick.
fn batch(chunks: Receiver<Vec<u8>>, mut emit: impl FnMut(Vec<u8>)) {
    let mut last_sent: Option<Instant> = None;
    let mut held: Option<Vec<u8>> = None;
    while let Some(mut batch) = held.take().or_else(|| chunks.recv().ok()) {
        let busy = last_sent.is_some_and(|sent| sent.elapsed() < QUIET);
        let deadline = Instant::now() + if busy { BATCH_WINDOW } else { Duration::ZERO };
        while batch.len() < BATCH_MAX {
            match chunks.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(more) if batch.len() + more.len() <= BATCH_MAX => batch.extend(more),
                Ok(more) => {
                    held = Some(more);
                    break;
                }
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
            }
        }
        last_sent = Some(Instant::now());
        emit(batch);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn batched(chunks: Vec<Vec<u8>>) -> Vec<Vec<u8>> {
        let (send, receive) = mpsc::channel();
        chunks
            .into_iter()
            .for_each(|chunk| send.send(chunk).unwrap());
        drop(send);
        let mut out = Vec::new();
        batch(receive, |bytes| out.push(bytes));
        out
    }

    #[test]
    fn batching_passes_split_utf8_through_byte_exact() {
        let text = "ăîșț€𝄞".repeat(20_000).into_bytes();
        let out = batched(text.chunks(7).map(<[u8]>::to_vec).collect());
        assert!(out.iter().all(|batch| batch.len() <= BATCH_MAX));
        assert!(out.len() < 10);
        assert_eq!(out.concat(), text);
    }

    #[test]
    fn output_after_a_quiet_spell_is_not_delayed() {
        let (send, receive) = mpsc::channel();
        let (emitted, seen) = mpsc::channel();
        let thread = std::thread::spawn(move || batch(receive, |b| emitted.send(b).unwrap()));
        std::thread::sleep(QUIET * 2);
        let sent = Instant::now();
        send.send(b"k".to_vec()).unwrap();
        assert_eq!(seen.recv_timeout(Duration::from_secs(5)).unwrap(), b"k");
        assert!(sent.elapsed() < Duration::from_millis(10));
        drop(send);
        thread.join().unwrap();
    }
}
