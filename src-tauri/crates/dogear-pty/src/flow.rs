//! Output flow control: the reader stops when too many bytes are unacknowledged.

use std::sync::{Condvar, Mutex, MutexGuard};

pub const HIGH_WATERMARK: usize = 512 * 1024;
pub const LOW_WATERMARK: usize = 128 * 1024;

#[derive(Default)]
struct State {
    unacked: usize,
    total: u64,
    released: bool,
    closed: bool,
}

#[derive(Default)]
pub struct Flow {
    state: Mutex<State>,
    changed: Condvar,
}

impl Flow {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Records bytes read from the terminal. Returns false when they are to be discarded.
    pub fn produced(&self, bytes: usize) -> bool {
        let mut state = self.state();
        state.total += bytes as u64;
        if state.closed {
            return false;
        }
        state.unacked = state.unacked.saturating_add(bytes);
        true
    }

    /// Blocks above the high watermark until the low one is reached.
    pub fn wait_for_room(&self) {
        let mut state = self.state();
        if state.unacked <= HIGH_WATERMARK {
            return;
        }
        while state.unacked > LOW_WATERMARK && !state.released && !state.closed {
            state = self
                .changed
                .wait(state)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }

    pub fn ack(&self, bytes: usize) {
        let mut state = self.state();
        state.unacked = state.unacked.saturating_sub(bytes);
        self.changed.notify_all();
    }

    /// Stops pausing, for good: what is left of a finished process is still delivered.
    pub fn release(&self) {
        self.state().released = true;
        self.changed.notify_all();
    }

    /// Stops pausing and discards everything read from now on.
    pub fn close(&self) {
        self.state().closed = true;
        self.changed.notify_all();
    }

    pub fn is_closed(&self) -> bool {
        self.state().closed
    }

    /// All bytes ever read, discarded ones included.
    pub fn total(&self) -> u64 {
        self.state().total
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{mpsc, Arc};
    use std::time::Duration;

    fn waiter(flow: &Arc<Flow>) -> mpsc::Receiver<()> {
        let (send, receive) = mpsc::channel();
        let flow = flow.clone();
        std::thread::spawn(move || {
            flow.wait_for_room();
            let _ = send.send(());
        });
        receive
    }

    const SHORT: Duration = Duration::from_millis(100);
    const LONG: Duration = Duration::from_secs(5);

    #[test]
    fn does_not_pause_up_to_the_high_watermark() {
        let flow = Arc::new(Flow::default());
        flow.produced(HIGH_WATERMARK);
        assert!(waiter(&flow).recv_timeout(LONG).is_ok());
    }

    #[test]
    fn resumes_only_at_the_low_watermark() {
        let flow = Arc::new(Flow::default());
        flow.produced(HIGH_WATERMARK + 1);
        let done = waiter(&flow);
        assert!(done.recv_timeout(SHORT).is_err());
        flow.ack(HIGH_WATERMARK - LOW_WATERMARK);
        assert!(done.recv_timeout(SHORT).is_err());
        flow.ack(1);
        assert!(done.recv_timeout(LONG).is_ok());
    }

    #[test]
    fn close_and_release_unblock() {
        for close in [true, false] {
            let flow = Arc::new(Flow::default());
            flow.produced(HIGH_WATERMARK + 1);
            let done = waiter(&flow);
            assert!(done.recv_timeout(SHORT).is_err());
            if close {
                flow.close();
            } else {
                flow.release();
            }
            assert!(done.recv_timeout(LONG).is_ok());
            assert_eq!(flow.produced(1), !close);
        }
    }
}
