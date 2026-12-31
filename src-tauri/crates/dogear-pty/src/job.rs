//! Job Object that owns the processes of one terminal.
//!
//! Ending a terminal ([`Job::end_terminal`]) stops its console programs and leaves windowed ones
//! alive: a GUI-subsystem program survives together with everything it started. If the hosting
//! process dies abruptly, closing the handle still kills everything, windowed programs included:
//! an accepted limitation.

use std::collections::{HashMap, HashSet};
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};

use dogear_core::{subsystem, SUBSYSTEM_CONSOLE};
use windows_sys::Wdk::System::Threading::NtQueryInformationProcess;
use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_INVALID_PARAMETER, ERROR_MORE_DATA, FILETIME, HANDLE, INVALID_HANDLE_VALUE,
    WAIT_OBJECT_0,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob, JobObjectBasicProcessIdList,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_BASIC_PROCESS_ID_LIST, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
    WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA, PROCESS_SYNCHRONIZE,
    PROCESS_TERMINATE,
};

/// Most passes over the job while ending a terminal, against programs that keep starting others.
const STOP_ROUNDS: usize = 16;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessInfo {
    pub pid: u32,
    /// Image file name; `?` when it may not be queried.
    pub name: String,
}

/// A process that is one of those looked for, or runs one of them.
#[derive(Debug)]
pub struct Part {
    pub pid: u32,
    pub name: String,
    /// Set for those whose command line was recognised.
    pub ending: Option<Ending>,
}

/// Holds a process so that its exit code can be read once it has ended.
#[derive(Debug)]
pub struct Ending(OwnedHandle);

impl Ending {
    /// `None` while it runs.
    pub fn code(&self) -> Option<u32> {
        let handle = self.0.as_raw_handle();
        // SAFETY: the handle is owned and was opened with the rights both calls need.
        unsafe {
            if WaitForSingleObject(handle, 0) != WAIT_OBJECT_0 {
                return None;
            }
            let mut code = 0;
            (GetExitCodeProcess(handle, &mut code) != 0).then_some(code)
        }
    }
}

pub struct Job(OwnedHandle);

/// A process of the job as far as ending the terminal is concerned.
#[derive(Debug)]
struct Member {
    pid: u32,
    parent: u32,
    created: u64,
    /// Image file name; `?` when it may not be queried.
    name: String,
    /// Has a window of its own to live in: kept alive, with its descendants.
    windowed: bool,
}

/// A member with the handle that keeps its PID from being reused while it is looked at.
struct Seen {
    member: Member,
    handle: Option<OwnedHandle>,
    stopped: bool,
}

pub fn is_console_host(name: &str) -> bool {
    name.eq_ignore_ascii_case("conhost.exe") || name.eq_ignore_ascii_case("OpenConsole.exe")
}

/// Whether a process counts as windowed. A program whose type cannot be read does: leaving a
/// stray program running costs less than killing one with unsaved work. Console hosts serve
/// their console programs and are never a reason to keep anything.
fn is_windowed(name: &str, subsystem: Option<u16>) -> bool {
    !is_console_host(name) && subsystem != Some(SUBSYSTEM_CONSOLE)
}

/// The windowed members and all their descendants, the shell (`root`) never being one of them.
/// A parent PID counts only if that member is not younger than the child.
fn survivors<'a>(members: impl Iterator<Item = &'a Member> + Clone, root: u32) -> HashSet<u32> {
    let mut kept: HashMap<u32, u64> = members
        .clone()
        .filter(|m| m.windowed && m.pid != root)
        .map(|m| (m.pid, m.created))
        .collect();
    loop {
        let before = kept.len();
        for m in members.clone() {
            if m.pid != root && kept.get(&m.parent).is_some_and(|&born| m.created >= born) {
                kept.insert(m.pid, m.created);
            }
        }
        if kept.len() == before {
            return kept.into_keys().collect();
        }
    }
}

fn owned(handle: HANDLE) -> Option<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: a fresh handle that nothing else owns.
    Some(unsafe { OwnedHandle::from_raw_handle(handle) })
}

impl Job {
    pub fn kill_on_close() -> io::Result<Job> {
        // SAFETY: plain Win32 calls; `info` outlives the call that reads it.
        unsafe {
            let job = owned(CreateJobObjectW(std::ptr::null(), std::ptr::null()))
                .ok_or_else(io::Error::last_os_error)?;
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                std::mem::size_of_val(&info) as u32,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(Job(job))
        }
    }

    /// Processes created by `process` from now on belong to the job as well.
    ///
    /// # Safety
    /// `process` must be an open process handle.
    pub unsafe fn assign(&self, process: RawHandle) -> io::Result<()> {
        // SAFETY: both handles are open for the duration of the call.
        if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Brings in descendants that `root` created before it was assigned. A process counts as a
    /// descendant only if it names a known member as parent and is not older than it, which
    /// rules out a reused parent PID. `root` must be a handle that keeps its PID reserved.
    ///
    /// # Safety
    /// `root` must be an open process handle.
    pub unsafe fn adopt_descendants(&self, root_pid: u32, root: RawHandle) {
        let Some(root_time) = creation_time(root) else {
            return;
        };
        let processes = parents();
        let mut members = vec![(root_pid, root_time, None::<OwnedHandle>)];
        let mut index = 0;
        while index < members.len() {
            let (parent, parent_time) = (members[index].0, members[index].1);
            for &(pid, _) in processes.iter().filter(|(_, ppid)| *ppid == parent) {
                if members.iter().any(|member| member.0 == pid) {
                    continue;
                }
                let access =
                    PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION;
                // SAFETY: plain call; failure gives null.
                let Some(process) = owned(unsafe { OpenProcess(access, 0, pid) }) else {
                    continue;
                };
                let Some(time) = creation_time(process.as_raw_handle()) else {
                    continue;
                };
                // The PID may have changed hands between the snapshot and `OpenProcess`; the
                // handle reserves it now, so a second look settles whose child this is.
                if !adoptable(pid, parent, time >= parent_time, &parents()) {
                    continue;
                }
                if !self.contains(process.as_raw_handle()) {
                    // SAFETY: the handle is owned by `process`.
                    let _ = unsafe { self.assign(process.as_raw_handle()) };
                }
                members.push((pid, time, Some(process)));
            }
            index += 1;
        }
    }

    fn contains(&self, process: RawHandle) -> bool {
        let mut result = 0;
        // SAFETY: both handles are open; `result` is a valid out pointer.
        unsafe { IsProcessInJob(process, self.0.as_raw_handle(), &mut result) != 0 && result != 0 }
    }

    pub fn terminate(&self) {
        // SAFETY: the handle is owned by this value.
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }

    pub fn processes(&self) -> Vec<ProcessInfo> {
        let mut seen = HashMap::new();
        if self.scan(&mut seen).is_err() {
            return Vec::new();
        }
        seen.into_values()
            .map(|s| ProcessInfo {
                pid: s.member.pid,
                name: s.member.name,
            })
            .collect()
    }

    /// What ending the terminal would stop, apart from the shell (`root`) and console hosts.
    pub fn busy(&self, root: u32) -> Vec<ProcessInfo> {
        self.busy_behind(root, None)
    }

    /// [`Self::busy`], leaving out a child of the shell's process that has the
    /// name `shell`: see [`crate::own_shell::Processes::Behind`].
    pub fn busy_behind(&self, root: u32, shell: Option<&str>) -> Vec<ProcessInfo> {
        let mut seen = HashMap::new();
        if self.scan(&mut seen).is_err() {
            return Vec::new();
        }
        let kept = survivors(seen.values().map(|s| &s.member), root);
        let mut found: Vec<ProcessInfo> = seen
            .into_values()
            .map(|s| s.member)
            .filter(|m| m.pid != root && !kept.contains(&m.pid) && !is_console_host(&m.name))
            .filter(|m| {
                m.parent != root || !shell.is_some_and(|name| m.name.eq_ignore_ascii_case(name))
            })
            .map(|m| ProcessInfo {
                pid: m.pid,
                name: m.name,
            })
            .collect();
        found.sort_by_key(|p| p.pid);
        found
    }

    /// The processes of the terminal that `wanted` accepts by PID and command line, and those between
    /// them and the shell (`root`), which only run them. A command line that cannot be read
    /// is not accepted.
    pub fn parts(&self, root: u32, wanted: impl Fn(u32, &str) -> bool) -> Vec<Part> {
        let mut members = HashMap::new();
        for pid in self.pids().unwrap_or_default() {
            let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
            // SAFETY: plain call; failure gives null.
            let Some(handle) = owned(unsafe { OpenProcess(access, 0, pid) }) else {
                continue;
            };
            let raw = handle.as_raw_handle();
            // The PID may have been reused since the list was taken.
            if pid == root || !self.contains(raw) {
                continue;
            }
            let found = command_line(raw).is_some_and(|line| wanted(pid, &line));
            members.insert(pid, (handle, creation_time(raw).unwrap_or(0), found));
        }
        if !members.values().any(|(_, _, found)| *found) {
            return Vec::new();
        }
        let parents: HashMap<u32, u32> = parents().into_iter().collect();
        let mut kept: HashSet<u32> = HashSet::new();
        for (&pid, (_, _, found)) in &members {
            let mut at = *found;
            let mut pid = pid;
            while at && kept.insert(pid) {
                let parent = parents.get(&pid).copied().unwrap_or(0);
                // A parent that is younger than its child is a reused PID.
                at = match (members.get(&parent), members.get(&pid)) {
                    (Some((_, born, _)), Some((_, child, _))) => born <= child,
                    _ => false,
                };
                pid = parent;
            }
        }
        members
            .into_iter()
            .filter(|(pid, _)| kept.contains(pid))
            .map(|(pid, (handle, _, found))| {
                let path = image_path(handle.as_raw_handle()).unwrap_or_else(|| "?".into());
                Part {
                    pid,
                    name: path.rsplit('\\').next().unwrap_or_default().to_string(),
                    ending: found.then_some(Ending(handle)),
                }
            })
            .collect()
    }

    /// Stops the console programs of the terminal whose shell is `root`. Windowed programs and
    /// their descendants are released from the job's kill-on-close and keep running.
    pub fn end_terminal(&self, root: u32) {
        // Also the answer when the job cannot be read: then nothing is known to be safe to kill.
        match self.stop_around_windows(root) {
            Ok(false) => self.terminate(),
            Ok(true) | Err(_) => self.release(),
        }
    }

    /// `false` if nothing windowed is there, in which case nothing was touched by the last pass.
    fn stop_around_windows(&self, root: u32) -> io::Result<bool> {
        let mut seen = HashMap::new();
        for _ in 0..STOP_ROUNDS {
            self.scan(&mut seen)?;
            let kept = survivors(seen.values().map(|s| &s.member), root);
            if kept.is_empty() {
                return Ok(false);
            }
            let mut stopped = false;
            for s in seen.values_mut() {
                if s.stopped || kept.contains(&s.member.pid) {
                    continue;
                }
                let Some(handle) = &s.handle else {
                    continue;
                };
                // SAFETY: the handle is owned, and was seen to belong to the job.
                unsafe { TerminateProcess(handle.as_raw_handle(), 1) };
                s.stopped = true;
                stopped = true;
            }
            if !stopped {
                break;
            }
        }
        Ok(true)
    }

    /// Lets the remaining members live on after the job handle is closed.
    fn release(&self) {
        // SAFETY: an all-zero structure is valid and sets no limits; it outlives the call.
        let cleared = unsafe {
            let info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            SetInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                std::mem::size_of_val(&info) as u32,
            ) != 0
        };
        if !cleared {
            // Keep one handle open, so that closing ours does not kill what has to stay.
            std::mem::forget(self.0.try_clone());
        }
    }

    /// Adds the members not seen before, each with a handle checked to be in the job.
    fn scan(&self, seen: &mut HashMap<u32, Seen>) -> io::Result<()> {
        let mut added = Vec::new();
        for pid in self.pids()? {
            if seen.contains_key(&pid) {
                continue;
            }
            let access =
                PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
            // SAFETY: plain call; failure gives null.
            let handle = unsafe { OpenProcess(access, 0, pid) };
            // SAFETY: reads the error of the call above.
            let error = unsafe { GetLastError() };
            let handle = owned(handle);
            let mut member = Member {
                pid,
                parent: 0,
                created: 0,
                name: "?".into(),
                windowed: true,
            };
            match &handle {
                // The PID may have been reused since the list was taken.
                Some(process) if !self.contains(process.as_raw_handle()) => continue,
                Some(process) => {
                    let process = process.as_raw_handle();
                    member.created = creation_time(process).unwrap_or(0);
                    let path = image_path(process);
                    if let Some(path) = &path {
                        member.name = path.rsplit('\\').next().unwrap_or_default().to_string();
                    }
                    // SAFETY: the handle is open. An ended process keeps nothing alive, and
                    // its image may no longer be asked for.
                    member.windowed = unsafe { WaitForSingleObject(process, 0) } != WAIT_OBJECT_0
                        && is_windowed(&member.name, path.as_deref().and_then(subsystem));
                }
                None if error == ERROR_INVALID_PARAMETER => continue,
                None => {}
            }
            added.push(pid);
            seen.insert(
                pid,
                Seen {
                    member,
                    handle,
                    stopped: false,
                },
            );
        }
        if added.is_empty() {
            return Ok(());
        }
        // Taken while the handles are held, so each PID still means the process looked at.
        let parents: HashMap<u32, u32> = parents().into_iter().collect();
        for pid in added {
            if let Some(s) = seen.get_mut(&pid) {
                s.member.parent = parents.get(&pid).copied().unwrap_or(0);
            }
        }
        Ok(())
    }

    pub(crate) fn pids(&self) -> io::Result<Vec<u32>> {
        let mut capacity = 64usize;
        loop {
            // `usize` elements give the alignment the structure needs.
            let mut buffer = vec![0usize; capacity + 2];
            let bytes = std::mem::size_of_val(buffer.as_slice()) as u32;
            // SAFETY: the buffer is as large as stated and suitably aligned.
            let ok = unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectBasicProcessIdList,
                    buffer.as_mut_ptr().cast(),
                    bytes,
                    std::ptr::null_mut(),
                )
            };
            // SAFETY: reads the error of the call above.
            if ok == 0 && unsafe { GetLastError() } == ERROR_MORE_DATA && capacity < 1 << 16 {
                capacity *= 4;
                continue;
            }
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            let list = buffer.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>();
            // SAFETY: the call filled `NumberOfProcessIdsInList` entries inside the buffer.
            unsafe {
                let count = (*list).NumberOfProcessIdsInList as usize;
                let first = (&raw const (*list).ProcessIdList).cast::<usize>();
                return Ok(std::slice::from_raw_parts(first, count)
                    .iter()
                    .map(|&pid| pid as u32)
                    .collect());
            }
        }
    }
}

fn image_path(process: RawHandle) -> Option<String> {
    let mut buffer = [0u16; 1024];
    let mut length = buffer.len() as u32;
    // SAFETY: `length` holds the buffer size on the way in.
    if unsafe { QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length) } == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buffer[..length as usize]))
}

/// What the process was started with, as Windows keeps it.
fn command_line(process: RawHandle) -> Option<String> {
    /// `ProcessCommandLineInformation`, which needs no right to read the process's memory.
    const COMMAND_LINE: i32 = 60;
    #[repr(C)]
    struct Text {
        length: u16,
        capacity: u16,
        chars: *const u16,
    }
    // A command line is at most 32767 characters; `usize` gives the alignment of the header.
    let mut buffer = vec![0usize; 0x10000 / size_of::<usize>() + 4];
    let bytes = size_of_val(buffer.as_slice()) as u32;
    let mut needed = 0;
    // SAFETY: the buffer is as large as stated and suitably aligned.
    let status = unsafe {
        NtQueryInformationProcess(
            process,
            COMMAND_LINE,
            buffer.as_mut_ptr().cast(),
            bytes,
            &mut needed,
        )
    };
    if status < 0 {
        return None;
    }
    // SAFETY: on success the buffer starts with the header, whose pointer leads into the
    // buffer, to `length` bytes of UTF-16.
    let text = unsafe {
        let header = &*buffer.as_ptr().cast::<Text>();
        if header.chars.is_null() {
            return None;
        }
        std::slice::from_raw_parts(header.chars, usize::from(header.length) / 2)
    };
    Some(String::from_utf16_lossy(text))
}

/// Whether the process opened as `pid` is still the child of `parent` it was listed as.
fn adoptable(pid: u32, parent: u32, not_older: bool, now: &[(u32, u32)]) -> bool {
    not_older && now.contains(&(pid, parent))
}

fn creation_time(process: RawHandle) -> Option<u64> {
    let mut times = [FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    }; 4];
    let [created, exited, kernel, user] = &mut times;
    // SAFETY: four valid out pointers.
    if unsafe { GetProcessTimes(process, created, exited, kernel, user) } == 0 {
        return None;
    }
    Some(u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
}

/// `(pid, parent pid)` of every process.
fn parents() -> Vec<(u32, u32)> {
    let mut found = Vec::new();
    // SAFETY: plain call; failure gives an invalid handle.
    let Some(snapshot) = owned(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return found;
    };
    // SAFETY: `entry` carries its own size, as the API requires.
    unsafe {
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot.as_raw_handle(), &mut entry);
        while more != 0 {
            found.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot.as_raw_handle(), &mut entry);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn wait_for(job: &Job, count: usize) -> Vec<ProcessInfo> {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let found = job.processes();
            if found.len() >= count || Instant::now() > deadline {
                return found;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn member(pid: u32, parent: u32, created: u64, windowed: bool) -> Member {
        Member {
            pid,
            parent,
            created,
            name: "x.exe".into(),
            windowed,
        }
    }

    #[test]
    fn a_windowed_program_keeps_its_descendants_and_nothing_else() {
        let members = [
            member(10, 1, 100, false),  // the shell
            member(11, 10, 110, false), // a console launcher
            member(12, 11, 120, true),  // the windowed program
            member(15, 14, 150, false), // grandchild of it, listed before its parent
            member(14, 12, 140, false),
            member(16, 10, 160, false), // a console server
            member(17, 12, 90, false),  // older than its "parent": a reused PID
        ];
        let kept = survivors(members.iter(), 10);
        assert_eq!(kept, HashSet::from([12, 14, 15]));
    }

    #[test]
    fn the_shell_is_never_a_survivor() {
        let members = [member(10, 1, 100, true), member(11, 10, 110, false)];
        assert!(survivors(members.iter(), 10).is_empty());
    }

    #[test]
    fn only_console_programs_and_console_hosts_are_not_windowed() {
        assert!(is_windowed("code.exe", Some(2)));
        assert!(is_windowed("x.exe", None), "unreadable: left alive");
        assert!(!is_windowed("node.exe", Some(SUBSYSTEM_CONSOLE)));
        assert!(!is_windowed("conhost.exe", Some(2)));
        assert!(!is_windowed("OpenConsole.exe", None));
    }

    #[test]
    fn a_pid_that_changed_hands_is_not_adopted() {
        let now = [(20, 10), (21, 99)];
        assert!(adoptable(20, 10, true, &now));
        assert!(!adoptable(20, 10, false, &now), "older than the parent");
        assert!(!adoptable(21, 10, true, &now), "somebody else's child now");
        assert!(!adoptable(22, 10, true, &now), "gone");
    }

    #[test]
    fn finds_a_process_by_its_command_line_with_what_runs_it_and_its_exit_code() {
        let mut shell = Command::new("cmd")
            .args(["/d", "/c", "cmd /d /c ping -n 30 127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let job = Job::kill_on_close().unwrap();
        // SAFETY: the handle stays open while `shell` lives.
        unsafe {
            job.assign(shell.as_raw_handle()).unwrap();
            job.adopt_descendants(shell.id(), shell.as_raw_handle());
        }
        wait_for(&job, 3);
        let ping = |_: u32, line: &str| line.starts_with("ping ");
        let parts = job.parts(shell.id(), ping);
        let mut names: Vec<_> = parts.iter().map(|p| p.name.to_lowercase()).collect();
        names.sort();
        assert_eq!(
            names,
            ["cmd.exe", "ping.exe"],
            "the shell is not one of them"
        );
        let ending = parts.iter().find_map(|p| p.ending.as_ref()).unwrap();
        assert_eq!(ending.code(), None);
        assert!(job.parts(shell.id(), |_, _| false).is_empty());
        job.terminate();
        shell.wait().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while ending.code().is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(ending.code(), Some(1));
    }

    #[test]
    fn adopts_a_child_created_before_the_assignment_and_kills_it_on_drop() {
        let mut shell = Command::new("cmd")
            .args(["/d", "/c", "ping -n 30 127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        // Wait for the grandchild to exist while nothing is in a job yet.
        let deadline = Instant::now() + Duration::from_secs(10);
        while !parents().iter().any(|(_, parent)| *parent == shell.id()) {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        let job = Job::kill_on_close().unwrap();
        // SAFETY: the handle stays open while `shell` lives.
        unsafe {
            job.assign(shell.as_raw_handle()).unwrap();
            job.adopt_descendants(shell.id(), shell.as_raw_handle());
        }
        let found = wait_for(&job, 2);
        assert!(
            found
                .iter()
                .any(|p| p.name.eq_ignore_ascii_case("ping.exe")),
            "{found:?}"
        );
        let started = Instant::now();
        drop(job);
        shell.wait().unwrap();
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
