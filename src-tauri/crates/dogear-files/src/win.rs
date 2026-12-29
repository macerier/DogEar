//! The calls into Windows that the standard library does not offer.

use std::ffi::{c_void, OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_INVALID_PARAMETER, HANDLE, INVALID_HANDLE_VALUE, STILL_ACTIVE,
};
use windows_sys::Win32::Storage::FileSystem::{
    CopyFileExW, FindClose, FindFirstFileW, GetDriveTypeW, GetFileInformationByHandle,
    GetFinalPathNameByHandleW, MoveFileExW, QueryDosDeviceW, ReplaceFileW,
    BY_HANDLE_FILE_INFORMATION, COPYPROGRESSROUTINE_PROGRESS, COPY_FILE_FAIL_IF_EXISTS,
    FILE_FLAG_BACKUP_SEMANTICS, LPPROGRESS_ROUTINE_CALLBACK_REASON, MOVEFILE_REPLACE_EXISTING,
    PROGRESS_CANCEL, PROGRESS_CONTINUE, WIN32_FIND_DATAW,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

/// `MAX_PATH` less room for what Windows appends.
const LONG: usize = 240;

/// NUL-terminated, in the `\\?\` form when too long for the plain one.
pub(crate) fn wide(path: &Path) -> Vec<u16> {
    let text: Vec<u16> = path.as_os_str().encode_wide().collect();
    let drive = text.len() > 2 && text[1] == u16::from(b':');
    let mut out = Vec::with_capacity(text.len() + 5);
    if text.len() >= LONG && drive {
        out.extend(OsStr::new(r"\\?\").encode_wide());
        let slash = |c| {
            if c == u16::from(b'/') {
                u16::from(b'\\')
            } else {
                c
            }
        };
        out.extend(text.into_iter().map(slash));
    } else {
        out.extend(text);
    }
    out.push(0);
    out
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// Puts `new` in the place of `target`, which keeps its permissions, attributes, creation time
/// and alternate streams. What was there is renamed to `backup`.
pub(crate) fn replace_file(target: &Path, new: &Path, backup: Option<&Path>) -> io::Result<()> {
    let (target, new) = (wide(target), wide(new));
    let backup = backup.map(wide);
    let backup = backup.as_ref().map_or(std::ptr::null(), |b| b.as_ptr());
    // SAFETY: the strings are NUL-terminated and outlive the call; the rest is unused.
    check(unsafe {
        ReplaceFileW(
            target.as_ptr(),
            new.as_ptr(),
            backup,
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    })
}

/// A rename that fails when the new name is taken. A change of case alone works.
pub(crate) fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both strings are NUL-terminated and outlive the call.
    check(unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) })
}

/// A rename over the file that has the name, in one step. Not over a read-only one.
pub(crate) fn move_over(from: &Path, to: &Path) -> io::Result<()> {
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both strings are NUL-terminated and outlive the call.
    check(unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_REPLACE_EXISTING) })
}

unsafe extern "system" fn go_on(
    _: i64,
    _: i64,
    _: i64,
    _: i64,
    _: u32,
    _: LPPROGRESS_ROUTINE_CALLBACK_REASON,
    _: HANDLE,
    _: HANDLE,
    stop: *const c_void,
) -> COPYPROGRESSROUTINE_PROGRESS {
    // SAFETY: `copy_new` passes its flag, which outlives the copy.
    let stop = unsafe { &*stop.cast::<AtomicBool>() };
    if stop.load(Ordering::Relaxed) {
        PROGRESS_CANCEL
    } else {
        PROGRESS_CONTINUE
    }
}

/// A copy under a name that is free, with attributes and alternate streams. Setting `stop`
/// ends it and takes the part written away.
pub(crate) fn copy_new(from: &Path, to: &Path, stop: &AtomicBool) -> io::Result<()> {
    let (from, to) = (wide(from), wide(to));
    // SAFETY: the strings are NUL-terminated, and they and the flag outlive the call.
    check(unsafe {
        CopyFileExW(
            from.as_ptr(),
            to.as_ptr(),
            Some(go_on),
            std::ptr::from_ref(stop).cast(),
            std::ptr::null_mut(),
            COPY_FILE_FAIL_IF_EXISTS,
        )
    })
}

/// The volume and the number of a file or folder on it; `None` where there is none to tell.
pub(crate) fn file_id(path: &Path) -> Option<(u32, u64)> {
    let file = File::options()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is open and `info` is a valid place for the answer.
    check(unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) }).ok()?;
    let number = u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow);
    (number != 0).then_some((info.dwVolumeSerialNumber, number))
}

/// Whether a process of this machine has this id. One that cannot be asked about counts.
pub(crate) fn process_runs(pid: u32) -> bool {
    // SAFETY: no handle is inherited; a failed call gives none to close.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return io::Error::last_os_error().raw_os_error() != Some(ERROR_INVALID_PARAMETER as i32);
    }
    let mut code = 0;
    // SAFETY: the handle was just opened and is closed once.
    let answered = unsafe { GetExitCodeProcess(process, &mut code) };
    unsafe { CloseHandle(process) };
    answered == 0 || code == STILL_ACTIVE as u32
}

/// The name of the last part of `path` as the folder has it.
pub(crate) fn name_on_disk(path: &Path) -> Option<OsString> {
    let pattern = wide(path);
    let mut data = WIN32_FIND_DATAW::default();
    // SAFETY: the pattern is NUL-terminated and `data` is a valid place for the answer.
    let found = unsafe { FindFirstFileW(pattern.as_ptr(), &mut data) };
    if found == INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: the handle came from FindFirstFileW just now.
    unsafe { FindClose(found) };
    let length = data.cFileName.iter().position(|&c| c == 0)?;
    Some(OsString::from_wide(&data.cFileName[..length]))
}

/// What the drive letter stands for in the object manager. Asks nobody outside this machine.
pub(crate) fn drive_device(letter: char) -> Option<String> {
    let name = wide(Path::new(&format!("{letter}:")));
    let mut target = [0u16; 1024];
    // SAFETY: the name is NUL-terminated and the length given is that of the buffer.
    let written =
        unsafe { QueryDosDeviceW(name.as_ptr(), target.as_mut_ptr(), target.len() as u32) };
    if written == 0 {
        return None;
    }
    let length = target.iter().position(|&c| c == 0)?;
    Some(String::from_utf16_lossy(&target[..length]))
}

pub(crate) fn drive_type(letter: char) -> u32 {
    let root = wide(Path::new(&format!("{letter}:\\")));
    // SAFETY: the string is NUL-terminated.
    unsafe { GetDriveTypeW(root.as_ptr()) }
}

/// Where the open file or folder is now; `None` where the file system cannot say.
pub(crate) fn final_path(file: &File) -> Option<OsString> {
    let mut path = vec![0u16; 32 * 1024];
    // SAFETY: the handle is open and the length given is that of the buffer.
    let length = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            0,
        )
    } as usize;
    (length > 0 && length < path.len()).then(|| OsString::from_wide(&path[..length]))
}
