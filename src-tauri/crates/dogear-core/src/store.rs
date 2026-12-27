//! The owner of the state and its background saving.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::atomic::{write_atomic, RetryPolicy};
use crate::load::{LoadedState, STATE_FILE};
use crate::model::State;
use crate::notice::Notice;
use crate::snapshot::Snapshot;

#[derive(Debug, Clone, Copy)]
pub struct StoreOptions {
    /// Quiet time after a change before it is saved.
    pub debounce: Duration,
    /// Longest a change waits while others keep arriving.
    pub max_delay: Duration,
    /// Pause before a failed save is tried again.
    pub retry_delay: Duration,
    pub write_retry: RetryPolicy,
}

impl Default for StoreOptions {
    fn default() -> Self {
        Self {
            debounce: Duration::from_millis(500),
            max_delay: Duration::from_secs(2),
            retry_delay: Duration::from_secs(2),
            write_retry: RetryPolicy::default(),
        }
    }
}

pub struct StateStore {
    shared: Arc<Shared>,
    saver: Option<JoinHandle<()>>,
}

struct Shared {
    path: PathBuf,
    options: StoreOptions,
    saving_enabled: bool,
    inner: Mutex<Inner>,
    wake: Condvar,
    /// Held from copying the state until it is on disk, so that an older copy
    /// can never be written after a newer one.
    writing: Mutex<()>,
    on_error: Box<dyn Fn(Notice) + Send + Sync>,
}

struct Inner {
    state: State,
    revision: u64,
    /// Number of the latest change and of the latest one on disk.
    changed: u64,
    saved: u64,
    first_unsaved: Option<Instant>,
    last_change: Instant,
    retry_at: Option<Instant>,
    failing: bool,
    stopping: bool,
}

/// A panic elsewhere must not stop the state from being saved.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl StateStore {
    /// `on_error` is called once when saving starts to fail.
    pub fn new(
        folder: &Path,
        loaded: LoadedState,
        options: StoreOptions,
        on_error: impl Fn(Notice) + Send + Sync + 'static,
    ) -> Self {
        let now = Instant::now();
        let changed = u64::from(loaded.repaired);
        let shared = Arc::new(Shared {
            path: folder.join(STATE_FILE),
            options,
            saving_enabled: loaded.saving_enabled,
            inner: Mutex::new(Inner {
                state: loaded.state,
                revision: 1,
                changed,
                saved: 0,
                first_unsaved: loaded.repaired.then_some(now),
                last_change: now,
                retry_at: None,
                failing: false,
                stopping: false,
            }),
            wake: Condvar::new(),
            writing: Mutex::new(()),
            on_error: Box::new(on_error),
        });
        let saver = shared.saving_enabled.then(|| {
            let shared = shared.clone();
            thread::spawn(move || shared.run_saver())
        });
        Self { shared, saver }
    }

    pub fn saving_enabled(&self) -> bool {
        self.shared.saving_enabled
    }

    pub fn read<T>(&self, f: impl FnOnce(&State) -> T) -> T {
        f(&lock(&self.shared.inner).state)
    }

    /// `missing` runs after the state lock is released.
    pub fn snapshot(&self, missing: impl Fn(&str) -> bool) -> Snapshot {
        let inner = lock(&self.shared.inner);
        let (state, revision) = (inner.state.clone(), inner.revision);
        drop(inner);
        Snapshot::new(&state, revision, missing)
    }

    /// Applies `f` to the state. On error nothing changes. `f` must not call
    /// back into the store; `missing` runs after the state lock is released.
    pub fn mutate<E>(
        &self,
        missing: impl Fn(&str) -> bool,
        f: impl FnOnce(&mut State) -> Result<(), E>,
    ) -> Result<Snapshot, E> {
        let mut inner = lock(&self.shared.inner);
        let mut state = inner.state.clone();
        f(&mut state)?;
        // Even a mutation that changes nothing gets a new revision: the
        // snapshot may carry a fresh `missing` flag.
        inner.revision += 1;
        if state != inner.state {
            inner.state = state.clone();
            inner.changed += 1;
            inner.last_change = Instant::now();
            let now = inner.last_change;
            inner.first_unsaved.get_or_insert(now);
            self.shared.wake.notify_all();
        }
        let revision = inner.revision;
        drop(inner);
        Ok(Snapshot::new(&state, revision, missing))
    }

    /// Writes any unsaved change before returning.
    pub fn flush(&self) -> io::Result<()> {
        self.shared.save()
    }

    /// For the last save: tries again for up to `budget` while another program holds the file.
    pub fn flush_patiently(&self, budget: Duration) -> io::Result<()> {
        let deadline = Instant::now() + budget;
        loop {
            match self.shared.save() {
                Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
                result => return result,
            }
        }
    }
}

impl Drop for StateStore {
    fn drop(&mut self) {
        lock(&self.shared.inner).stopping = true;
        self.shared.wake.notify_all();
        if let Some(saver) = self.saver.take() {
            let _ = saver.join();
        }
        // A failure here has already been reported through `on_error`.
        let _ = self.shared.save();
    }
}

impl Shared {
    fn run_saver(&self) {
        let mut inner = lock(&self.inner);
        while !inner.stopping {
            let Some(first) = inner.first_unsaved else {
                inner = self
                    .wake
                    .wait(inner)
                    .unwrap_or_else(PoisonError::into_inner);
                continue;
            };
            let due = inner.retry_at.unwrap_or_else(|| {
                (inner.last_change + self.options.debounce).min(first + self.options.max_delay)
            });
            let wait = due.saturating_duration_since(Instant::now());
            if wait.is_zero() {
                drop(inner);
                // Failures are reported and scheduled for retry inside.
                let _ = self.save();
                inner = lock(&self.inner);
            } else {
                inner = self
                    .wake
                    .wait_timeout(inner, wait)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0;
            }
        }
    }

    fn save(&self) -> io::Result<()> {
        if !self.saving_enabled {
            return Ok(());
        }
        let writing = lock(&self.writing);
        let mut inner = lock(&self.inner);
        if inner.changed == inner.saved {
            return Ok(());
        }
        let (state, number) = (inner.state.clone(), inner.changed);
        inner.first_unsaved = None;
        drop(inner);

        let result = serde_json::to_vec_pretty(&state)
            .map_err(io::Error::from)
            .and_then(|json| write_atomic(&self.path, &json, &self.options.write_retry));

        let mut report = None;
        let mut inner = lock(&self.inner);
        match &result {
            Ok(()) => {
                inner.saved = number;
                inner.retry_at = None;
                inner.failing = false;
            }
            Err(error) => {
                let now = Instant::now();
                inner.first_unsaved.get_or_insert(now);
                inner.retry_at = Some(now + self.options.retry_delay);
                if !inner.failing {
                    inner.failing = true;
                    report = Some(Notice::new("state_save_failed", error.to_string()));
                }
            }
        }
        drop(inner);
        drop(writing);
        self.wake.notify_all();
        // Outside the locks, so that the callback may use the store.
        if let Some(notice) = report {
            (self.on_error)(notice);
        }
        result
    }
}
