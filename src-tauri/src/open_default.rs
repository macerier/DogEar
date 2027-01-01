//! "Open in default app": what a double click in Explorer does, asked of Windows directly.
//! The program started belongs to no tab: it is in none of their Job Objects.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use serde::Serialize;
use windows::core::PCWSTR;
use windows::Win32::Security::AppLocker::SaferiIsExecutableFileType;
use windows::Win32::UI::Shell::AssocIsDangerous;

use crate::commands::{blocking, Answer};

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Outcome {
    Opened,
    /// Windows would run the file and that was not agreed to; nothing was started. `path` is the
    /// one that would be opened.
    Runs {
        path: PathBuf,
    },
    Missing,
    NoApp,
}

const CANCELLED: u32 = 1223;
const NO_ASSOCIATION: u32 = 1155;
const FILE_NOT_FOUND: u32 = 2;
const PATH_NOT_FOUND: u32 = 3;

/// What the two ways to ask Windows, and `PATHEXT`, may miss.
const RUN_TYPES: &str = "exe com bat cmd ps1 psm1 psc1 msi msp mst msu lnk scr pif vbs vbe js jse \
     ws wsf wsh wsc sct hta reg jar cpl msc url scf inf chm xll gadget diagcab jnlp \
     settingcontent-ms appref-ms application msix msixbundle appx appxbundle appinstaller \
     py pyw pyc pyo pyz pyzw rb rbw pl sh ahk au3 a3x lua tcl phar wsl xbap vsix diagpkg";

/// Where the launch goes, so that the tests open nothing.
trait Launcher {
    /// With the default verb. The error is the code of Windows.
    fn launch(&self, path: &Path) -> Result<(), u32>;
}

/// The name as Windows reads it: it drops dots and spaces at the end.
fn extension(name: &str) -> Option<&str> {
    let name = name.trim_end_matches(['.', ' ']);
    name.rsplit_once('.').map(|(_, ext)| ext)
}

/// `windows` is what Windows itself says of the type.
fn runs(name: &str, pathext: &str, windows: impl Fn(&str) -> bool) -> bool {
    let Some(ext) = extension(name) else {
        return false;
    };
    let ext = ext.to_lowercase();
    RUN_TYPES.split_whitespace().any(|known| known == ext)
        || pathext
            .split(';')
            .any(|known| known.trim().trim_start_matches('.').to_lowercase() == ext)
        || windows(&ext)
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

fn windows_says(ext: &str) -> bool {
    let dotted = wide(OsStr::new(&format!(".{ext}")));
    let file = wide(OsStr::new(&format!("C:\\file.{ext}")));
    // SAFETY: both strings end in a zero and outlive the calls; no file is touched.
    unsafe {
        AssocIsDangerous(PCWSTR(dotted.as_ptr())).as_bool()
            || SaferiIsExecutableFileType(PCWSTR(file.as_ptr()), false).as_bool()
    }
}

/// For a name without an extension, or with a space in it, the shell may take `name.exe` or the
/// like next to the file instead of the file.
fn shadowed(path: &Path, name: &str) -> bool {
    if extension(name).is_some_and(|ext| !ext.contains(' ')) {
        return false;
    }
    ["pif", "com", "exe", "bat", "lnk", "cmd"]
        .iter()
        .any(|ext| {
            let mut other = path.as_os_str().to_owned();
            other.push(".");
            other.push(ext);
            Path::new(&other).exists()
        })
}

/// One file by its full path: no folder, no stream of a file, no device.
fn checked(path: &Path) -> Result<PathBuf, String> {
    let text = path.to_string_lossy().replace('/', "\\");
    let path = PathBuf::from(&text);
    let refused = || format!("cannot be opened: {text}");
    // Looking up the name on disk would read these as a pattern and take a file that fits it.
    let pattern = text
        .strip_prefix(r"\\?\")
        .unwrap_or(&text)
        .contains(['*', '?', '<', '>', '"']);
    if !path.is_absolute() || text.starts_with(r"\\.\") || text.contains('\0') || pattern {
        return Err(refused());
    }
    dogear_files::exact_name(&path).map_err(|e| e.to_string())?;
    let stream = path.components().any(
        |part| matches!(part, std::path::Component::Normal(name) if name.to_string_lossy().contains(':')),
    );
    if stream || path.file_name().is_none() {
        return Err(refused());
    }
    // A short 8.3 name hides the extension: the file is judged and opened by its own.
    let found = dogear_files::on_disk(&path);
    // It may also stand for a name that a normal path cannot reach.
    dogear_files::exact_name(&found).map_err(|e| e.to_string())?;
    Ok(found)
}

fn open(path: &Path, run: bool, pathext: &str, to: &impl Launcher) -> Result<Outcome, String> {
    let path = checked(path)?;
    match std::fs::metadata(&path) {
        Ok(found) if found.is_file() => {}
        Ok(_) => return Err("That is not a file.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Outcome::Missing),
        Err(e) => return Err(format!("The file cannot be read: {e}")),
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if shadowed(&path, &name) {
        return Err(format!(
            "Windows could start a program next to {name} instead of it, so it was not opened."
        ));
    }
    if !run && runs(&name, pathext, windows_says) {
        return Ok(Outcome::Runs { path });
    }
    match to.launch(&path) {
        Ok(()) | Err(CANCELLED) => Ok(Outcome::Opened),
        Err(NO_ASSOCIATION) => Ok(Outcome::NoApp),
        Err(FILE_NOT_FOUND | PATH_NOT_FOUND) if !path.exists() => Ok(Outcome::Missing),
        Err(code) => {
            let why = std::io::Error::from_raw_os_error(code as i32);
            Err(format!("Windows could not open {name}: {why}"))
        }
    }
}

#[cfg(not(feature = "e2e"))]
mod shell {
    use std::path::Path;
    use std::thread;

    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
        COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        SHParseDisplayName, ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_IDLIST,
        SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    use super::wide;

    pub struct Windows;

    impl super::Launcher for Windows {
        fn launch(&self, path: &Path) -> Result<(), u32> {
            let path = path.to_path_buf();
            // A thread of its own: the shell wants a single-threaded apartment.
            thread::spawn(move || execute(&path))
                .join()
                .unwrap_or(Err(1))
        }
    }

    fn code(error: &windows::core::Error) -> u32 {
        let code = error.code().0 as u32;
        // A Win32 error comes back wrapped in an HRESULT.
        if code >> 16 == 0x8007 {
            code & 0xffff
        } else {
            code
        }
    }

    fn execute(path: &Path) -> Result<(), u32> {
        // SAFETY: the first use of COM on this thread, undone below.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }
            .ok()
            .map_err(|e| code(&e))?;
        let done = execute_item(path);
        // SAFETY: nothing of COM is held any more.
        unsafe { CoUninitialize() };
        done
    }

    /// By the item itself, not by its name: nothing is looked up or guessed from the string.
    fn execute_item(path: &Path) -> Result<(), u32> {
        let file = wide(path.as_os_str());
        let folder = path.parent().map(|folder| wide(folder.as_os_str()));
        let mut item: *mut ITEMIDLIST = std::ptr::null_mut();
        // SAFETY: the strings end in a zero and outlive the calls; `item` is freed once.
        unsafe {
            SHParseDisplayName(PCWSTR(file.as_ptr()), None, &mut item, 0, None)
                .map_err(|e| code(&e))?;
            let pointer = |text: &[u16]| PCWSTR(text.as_ptr());
            let mut info = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                // Errors come back here and the page tells them.
                fMask: SEE_MASK_IDLIST | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
                lpVerb: PCWSTR::null(),
                lpDirectory: folder.as_deref().map_or(PCWSTR::null(), pointer),
                lpIDList: item.cast(),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            let done = ShellExecuteExW(&mut info).map_err(|e| code(&e));
            CoTaskMemFree(Some(item.cast()));
            done
        }
    }
}

/// The end-to-end build starts nothing: what would have gone to Windows is written to a file.
#[cfg(feature = "e2e")]
mod shell {
    use std::io::Write;
    use std::path::Path;

    pub struct Windows;

    impl super::Launcher for Windows {
        fn launch(&self, path: &Path) -> Result<(), u32> {
            let log = std::env::var_os("DOGEAR_E2E_OPENED").ok_or(1_u32)?;
            let line = format!("default\t{}\n", path.display());
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log)
                .and_then(|mut file| file.write_all(line.as_bytes()))
                .map_err(|_| 1)
        }
    }
}

#[tauri::command]
pub async fn path_open_default(path: PathBuf, run: bool) -> Answer<Outcome> {
    blocking(move || {
        let pathext = std::env::var("PATHEXT").unwrap_or_default();
        open(&path, run, &pathext, &shell::Windows)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    /// Stands for Windows: records what it was given and starts nothing.
    #[derive(Default)]
    struct Asked {
        calls: RefCell<Vec<PathBuf>>,
        fails: Option<u32>,
    }

    impl Launcher for Asked {
        fn launch(&self, path: &Path) -> Result<(), u32> {
            self.calls.borrow_mut().push(path.into());
            self.fails.map_or(Ok(()), Err)
        }
    }

    const PATHEXT: &str = ".COM;.EXE;.BAT;.CMD;.FOO";

    #[test]
    fn what_windows_would_run_is_told_apart_by_the_name() {
        let no = |_: &str| false;
        for name in [
            "a.exe",
            "A.EXE",
            "a.Cmd",
            "a.ps1",
            "a.lnk",
            "a.js",
            "a.reg",
            "a.jar",
            "a.py",
            "a.pyc",
            "a.sh",
            "a.appref-ms",
            "a.settingcontent-ms",
            "a.txt.bat",
            "a.exe.",
            "a.exe ",
            "a.exe . .",
            "a.foo",
            ".cmd",
        ] {
            assert!(runs(name, PATHEXT, no), "{name}");
        }
        for name in ["a.txt", "a.md", "a.png", "exe", "a.exe.txt", "a", "a.", ""] {
            assert!(!runs(name, PATHEXT, no), "{name}");
        }
        assert!(runs("a.zzz", "", |ext| ext == "zzz"));
    }

    #[test]
    fn windows_is_asked_too() {
        assert!(windows_says("exe"));
        assert!(!windows_says("txt"));
    }

    #[test]
    fn a_file_goes_to_windows_and_a_program_only_when_agreed() {
        let temp = tempfile::tempdir().unwrap();
        let (text, script) = (temp.path().join("a.txt"), temp.path().join("b.cmd"));
        std::fs::write(&text, "x").unwrap();
        std::fs::write(&script, "x").unwrap();
        let to = Asked::default();
        // The temporary folder may be given by a short name.
        let (text_found, script_found) = (on_disk(&text), on_disk(&script));
        assert_eq!(open(&text, false, PATHEXT, &to), Ok(Outcome::Opened));
        assert_eq!(
            open(&script, false, PATHEXT, &to),
            Ok(Outcome::Runs {
                path: script_found.clone()
            })
        );
        assert_eq!(*to.calls.borrow(), [text_found]);
        assert_eq!(open(&script, true, PATHEXT, &to), Ok(Outcome::Opened));
        assert_eq!(to.calls.borrow()[1], script_found);
    }

    #[test]
    fn only_an_existing_file_by_its_full_path_is_opened() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        let to = Asked::default();
        let full = file.to_string_lossy();
        for refused in [
            "a.txt".to_string(),
            r"C:a.txt".to_string(),
            r"\\.\PhysicalDrive0".to_string(),
            format!("{full}:stream"),
            format!("{full}::$DATA"),
            format!("{full}."),
            format!("{full} "),
            temp.path().to_string_lossy().into_owned(),
            // Each of these fits `a.txt` when Windows looks it up.
            format!(r"{}\*.txt", temp.path().display()),
            format!(r"{}\?.txt", temp.path().display()),
            format!(r"{}\<.txt", temp.path().display()),
            format!(r"{}\>.txt", temp.path().display()),
            format!(r#"{}\a"txt"#, temp.path().display()),
        ] {
            assert!(
                open(Path::new(&refused), true, PATHEXT, &to).is_err(),
                "{refused}"
            );
        }
        let gone = temp.path().join("gone.txt");
        assert_eq!(open(&gone, true, PATHEXT, &to), Ok(Outcome::Missing));
        assert!(to.calls.borrow().is_empty());
    }

    fn on_disk(path: &Path) -> PathBuf {
        dogear_files::on_disk(path)
    }

    fn short_name(long: &Path) -> PathBuf {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetShortPathNameW(long: *const u16, short: *mut u16, len: u32) -> u32;
        }
        let mut short = [0_u16; 1024];
        let given = wide(long.as_os_str());
        // SAFETY: the name ends in a zero and the buffer has the length that is said.
        let len = unsafe { GetShortPathNameW(given.as_ptr(), short.as_mut_ptr(), 1024) } as usize;
        PathBuf::from(String::from_utf16_lossy(&short[..len]))
    }

    #[test]
    fn a_short_name_of_a_name_with_a_dot_at_the_end_is_not_opened() {
        let temp = tempfile::tempdir().unwrap();
        // Only a verbatim path makes such a name.
        let long = PathBuf::from(format!(
            r"\\?\{}\notes-of-the-day.txt.",
            temp.path().display()
        ));
        std::fs::write(&long, "x").unwrap();
        let short = short_name(&long);
        let short = PathBuf::from(short.to_string_lossy().trim_start_matches(r"\\?\"));
        // A volume may keep no short names: there is nothing to see then.
        if short.to_string_lossy().ends_with('.') {
            eprintln!("no short names on this volume");
        } else {
            let to = Asked::default();
            assert!(open(&short, true, "", &to).is_err(), "{}", short.display());
            assert!(to.calls.borrow().is_empty());
        }
        std::fs::remove_file(&long).unwrap();
    }

    #[test]
    fn a_short_name_is_judged_and_opened_as_the_name_on_disk() {
        let temp = tempfile::tempdir().unwrap();
        let long = temp.path().join("notes-of-the-day.settingcontent-ms");
        std::fs::write(&long, "x").unwrap();
        let short = short_name(&long);
        // A volume may keep no short names: there is nothing to see then.
        if short.extension() == long.extension() {
            eprintln!("no short names on this volume");
            return;
        }
        let to = Asked::default();
        let found = on_disk(&long);
        assert_eq!(
            open(&short, false, "", &to),
            Ok(Outcome::Runs { path: found })
        );
        assert_eq!(open(&short, true, "", &to), Ok(Outcome::Opened));
        let opened = to.calls.borrow()[0].clone();
        assert_eq!(opened.file_name(), long.file_name());
    }

    #[test]
    fn a_name_the_shell_could_complete_is_not_opened_next_to_a_program() {
        let temp = tempfile::tempdir().unwrap();
        for name in ["tool", "tool.exe", "a.pdf x", "a.pdf x.cmd", "alone"] {
            std::fs::write(temp.path().join(name), "x").unwrap();
        }
        let to = Asked::default();
        for name in ["tool", "a.pdf x"] {
            assert!(open(&temp.path().join(name), true, PATHEXT, &to).is_err());
        }
        assert!(to.calls.borrow().is_empty());
        let alone = temp.path().join("alone");
        assert_eq!(open(&alone, false, PATHEXT, &to), Ok(Outcome::Opened));
    }

    #[test]
    fn the_answers_of_windows() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        let answer = |code| {
            let to = Asked {
                fails: Some(code),
                ..Default::default()
            };
            open(&file, false, PATHEXT, &to)
        };
        assert_eq!(answer(CANCELLED), Ok(Outcome::Opened));
        assert_eq!(answer(NO_ASSOCIATION), Ok(Outcome::NoApp));
        assert!(answer(5).unwrap_err().contains("a.txt"));
        assert!(answer(FILE_NOT_FOUND).is_err(), "the file is there");
    }
}
