//! Whether the hook runs for the tab's own Claude: a program with windows, such
//! as an editor started from the tab, hands the tab's variables on to whatever
//! runs inside it.

/// More parents than any real chain has.
const DEPTH: usize = 64;

/// What the walk needs of a running process.
#[derive(Debug, Clone, Copy)]
pub struct Process {
    pub parent: u32,
    /// When it started; a parent can not be younger than its child.
    pub created: u64,
}

/// `false` only when a windowed program is met on the way from `me` up to the
/// application `app`. Whatever can not be told counts as the tab's own.
pub fn own_session(
    me: u32,
    app: u32,
    look: impl Fn(u32) -> Option<Process>,
    windowed: impl Fn(u32) -> Option<bool>,
) -> bool {
    let Some(mut current) = look(me) else {
        return true;
    };
    for _ in 0..DEPTH {
        let pid = current.parent;
        let Some(parent) = look(pid) else {
            return true;
        };
        // Younger than the child: the PID has changed hands.
        if parent.created > current.created || pid == app {
            return true;
        }
        match windowed(pid) {
            Some(false) => current = parent,
            Some(true) => return false,
            None => return true,
        }
    }
    true
}

/// [`own_session`] for this process and the application `app`.
#[cfg(windows)]
pub fn started_by_the_tab(app: u32) -> bool {
    let parents = system::parents();
    own_session(
        std::process::id(),
        app,
        |pid| {
            Some(Process {
                parent: *parents.get(&pid)?,
                created: system::creation_time(pid)?,
            })
        },
        |pid| {
            let image = system::image_path(pid)?;
            Some(dogear_core::subsystem(&image)? == dogear_core::SUBSYSTEM_GUI)
        },
    )
}

/// The processes of this computer, listed when first asked about and then kept: listing
/// them is what costs, so one list serves all of a look.
#[cfg(windows)]
#[derive(Default)]
pub struct Processes(std::cell::OnceCell<std::collections::HashMap<u32, u32>>);

#[cfg(windows)]
impl Processes {
    /// Whether a process has this PID, and when it was created as far as that can be told.
    pub fn look_up(&self, pid: u32) -> Option<Option<u64>> {
        self.0
            .get_or_init(system::parents)
            .contains_key(&pid)
            .then(|| system::creation_time(pid))
    }
}

#[cfg(windows)]
mod system {
    use std::collections::HashMap;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

    use windows_sys::Win32::Foundation::{FILETIME, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    fn owned(handle: HANDLE) -> Option<OwnedHandle> {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return None;
        }
        // SAFETY: a fresh handle that nothing else owns.
        Some(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    fn open(pid: u32) -> Option<OwnedHandle> {
        // SAFETY: plain call; failure gives null.
        owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })
    }

    #[cfg(test)]
    thread_local! {
        pub static LISTED: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
    }

    /// The parent of every process.
    pub fn parents() -> HashMap<u32, u32> {
        #[cfg(test)]
        LISTED.set(LISTED.get() + 1);
        let mut found = HashMap::new();
        // SAFETY: plain call; failure gives an invalid handle.
        let Some(snapshot) = owned(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })
        else {
            return found;
        };
        // SAFETY: `entry` carries its own size, as the API requires.
        unsafe {
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot.as_raw_handle(), &mut entry);
            while more != 0 {
                found.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                more = Process32NextW(snapshot.as_raw_handle(), &mut entry);
            }
        }
        found
    }

    pub fn creation_time(pid: u32) -> Option<u64> {
        let process = open(pid)?;
        let mut times = [FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        }; 4];
        let [created, exited, kernel, user] = &mut times;
        // SAFETY: an open handle and four valid out pointers.
        let ok = unsafe { GetProcessTimes(process.as_raw_handle(), created, exited, kernel, user) };
        (ok != 0)
            .then(|| u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
    }

    pub fn image_path(pid: u32) -> Option<String> {
        let process = open(pid)?;
        let mut buffer = [0u16; 1024];
        let mut length = buffer.len() as u32;
        // SAFETY: an open handle; `length` holds the buffer size on the way in.
        let ok = unsafe {
            QueryFullProcessImageNameW(process.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut length)
        };
        (ok != 0).then(|| String::from_utf16_lossy(&buffer[..length as usize]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[cfg(windows)]
    #[test]
    fn one_list_of_processes_serves_every_file_of_a_look() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let listed = |look: &dyn Fn()| {
            let before = system::LISTED.get();
            look();
            system::LISTED.get() - before
        };
        let live = || drop(crate::background::live_here(dir.path()));
        assert_eq!(listed(&live), 0, "nothing to look up");
        let me = std::process::id();
        for n in 0..5 {
            let file = format!(r#"{{"pid":{me},"sessionId":"{n}","kind":"bg"}}"#);
            std::fs::write(sessions.join(format!("{n}.json")), file).unwrap();
        }
        assert_eq!(listed(&live), 1);
        let running = || drop(crate::session_files::running_here(dir.path()));
        assert_eq!(listed(&running), 1);
        let shared = || {
            let processes = Processes::default();
            for _ in 0..4 {
                crate::background::live(dir.path(), |pid| processes.look_up(pid));
                crate::background::parked(dir.path(), "ab12", |pid| processes.look_up(pid));
            }
        };
        assert_eq!(listed(&shared), 1);
    }

    /// `(pid, parent, created, windowed)`.
    fn own(table: &[(u32, u32, u64, Option<bool>)]) -> bool {
        let table: HashMap<_, _> = table.iter().map(|p| (p.0, (p.1, p.2, p.3))).collect();
        own_session(
            1,
            100,
            |pid| {
                table
                    .get(&pid)
                    .map(|&(parent, created, _)| Process { parent, created })
            },
            |pid| table.get(&pid).and_then(|p| p.2),
        )
    }

    const HOOK: (u32, u32, u64, Option<bool>) = (1, 2, 50, Some(false));
    const APP: (u32, u32, u64, Option<bool>) = (100, 0, 10, Some(true));

    #[test]
    fn only_a_windowed_program_below_the_application_says_no() {
        let console = (2, 100, 40, Some(false));
        assert!(own(&[HOOK, console, APP]));
        let editor = [HOOK, (2, 3, 40, Some(false)), (3, 100, 30, Some(true)), APP];
        assert!(!own(&editor));
        // Also with the application gone.
        assert!(!own(&editor[..3]));
    }

    #[test]
    fn whatever_can_not_be_told_counts_as_the_tab() {
        assert!(own(&[]));
        // A broken chain.
        assert!(own(&[HOOK, (2, 7, 40, Some(false)), APP]));
        // A reused PID: the "parent" is younger than the child.
        assert!(own(&[HOOK, (2, 100, 60, Some(true)), APP]));
        assert!(own(&[HOOK, (2, 100, 40, None), APP]));
        // A loop ends.
        assert!(own(&[HOOK, (2, 1, 40, Some(false))]));
    }
}
