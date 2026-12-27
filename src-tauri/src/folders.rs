//! Whether project folders exist. A dead network drive can take very long to answer, so every
//! check runs on its own thread, one at a time per folder, and the last answer is cached.

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use dogear_core::path_key;

type Probe = dyn Fn(&str) -> bool + Send + Sync;
type Changed = dyn Fn() + Send + Sync;

#[derive(Default)]
struct Cache {
    exists: HashMap<String, bool>,
    /// Folders being checked, with who waits for each.
    running: HashMap<String, Vec<Sender<bool>>>,
}

#[derive(Clone)]
pub struct Folders {
    cache: Arc<Mutex<Cache>>,
    probe: Arc<Probe>,
    changed: Arc<Changed>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Folders {
    /// `changed` is called when an answer changes which folders count as missing.
    pub fn new(
        probe: impl Fn(&str) -> bool + Send + Sync + 'static,
        changed: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        Self {
            cache: Arc::default(),
            probe: Arc::new(probe),
            changed: Arc::new(changed),
        }
    }

    /// A folder not checked yet does not count as missing.
    pub fn is_missing(&self, path: &str) -> bool {
        lock(&self.cache).exists.get(&path_key(path)) == Some(&false)
    }

    /// Checks in the background.
    pub fn refresh(&self, path: &str) {
        drop(self.request(path))
    }

    /// A fresh answer, or `None` if the folder does not respond in time.
    pub fn check(&self, path: &str, timeout: Duration) -> Option<bool> {
        self.request(path).recv_timeout(timeout).ok()
    }

    fn request(&self, path: &str) -> Receiver<bool> {
        let (send, receive) = mpsc::channel();
        let key = path_key(path);
        let mut cache = lock(&self.cache);
        if let Some(waiters) = cache.running.get_mut(&key) {
            waiters.push(send);
            return receive;
        }
        cache.running.insert(key.clone(), vec![send]);
        drop(cache);
        let (this, path) = (self.clone(), path.to_string());
        thread::spawn(move || {
            let exists = (this.probe)(&path);
            let mut cache = lock(&this.cache);
            let was_missing = cache.exists.insert(key.clone(), exists) == Some(false);
            let waiters = cache.running.remove(&key).unwrap_or_default();
            drop(cache);
            for waiter in waiters {
                let _ = waiter.send(exists);
            }
            if was_missing == exists {
                (this.changed)();
            }
        });
        receive
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Condvar;

    const LONG: Duration = Duration::from_secs(5);

    #[test]
    fn answers_are_cached_and_changes_reported_once() {
        let exists = Arc::new(AtomicBool::new(true));
        let changes = Arc::new(AtomicUsize::new(0));
        let (e, c) = (exists.clone(), changes.clone());
        let folders = Folders::new(
            move |_| e.load(Ordering::SeqCst),
            move || {
                c.fetch_add(1, Ordering::SeqCst);
            },
        );
        assert!(!folders.is_missing(r"C:\a"));
        assert_eq!(folders.check(r"C:\a", LONG), Some(true));
        assert_eq!(changes.load(Ordering::SeqCst), 0);
        exists.store(false, Ordering::SeqCst);
        assert_eq!(folders.check(r"c:\A\", LONG), Some(false));
        assert!(folders.is_missing(r"C:\a"));
        assert_eq!(folders.check(r"C:\a", LONG), Some(false));
        // `changed` runs after the waiters are answered.
        thread::sleep(Duration::from_millis(50));
        assert_eq!(changes.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_hanging_folder_times_out_and_is_probed_once() {
        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        let probes = Arc::new(AtomicUsize::new(0));
        let (g, p) = (gate.clone(), probes.clone());
        let folders = Folders::new(
            move |_| {
                p.fetch_add(1, Ordering::SeqCst);
                let open = lock(&g.0);
                drop(g.1.wait_while(open, |open| !*open));
                false
            },
            || {},
        );
        folders.refresh(r"\\dead\share");
        assert_eq!(
            folders.check(r"\\dead\share", Duration::from_millis(30)),
            None
        );
        assert!(!folders.is_missing(r"\\dead\share"));
        assert_eq!(probes.load(Ordering::SeqCst), 1);
        *lock(&gate.0) = true;
        gate.1.notify_all();
        assert_eq!(folders.check(r"\\dead\share", LONG), Some(false));
    }
}
