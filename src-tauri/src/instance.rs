//! Which state folder this process uses, and what tells two instances apart.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use dogear_core::path_key;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Location {
    pub dir: PathBuf,
    /// The default folder under `%APPDATA%`.
    pub is_default: bool,
    /// The folder of the old name, when this one may take its state over: only
    /// without `--state-dir`.
    pub old_dir: Option<PathBuf>,
}

/// `--state-dir <path>` (or `--state-dir=<path>`), else `%APPDATA%\DogEar`.
///
/// Deliberately not read from the environment: a terminal of the application inherits
/// `DOGEAR_STATE_DIR`, and a second copy started from it must not follow it.
pub fn state_location(args: &[OsString], appdata: Option<OsString>) -> Result<Location, String> {
    let appdata = appdata.filter(|value| !value.is_empty()).map(PathBuf::from);
    let default = appdata.as_ref().map(|appdata| appdata.join("DogEar"));
    match folder_flag(args, "--state-dir")? {
        Some(dir) => {
            let is_default = default.is_some_and(|default| same_folder(&default, &dir));
            Ok(Location {
                dir,
                is_default,
                old_dir: None,
            })
        }
        None => Ok(Location {
            dir: default.ok_or("APPDATA is not set; use --state-dir <folder>")?,
            is_default: true,
            old_dir: appdata.map(|appdata| appdata.join("Organisator")),
        }),
    }
}

/// The absolute path given as `<name> <path>` or `<name>=<path>`, the last one if repeated.
pub fn folder_flag(args: &[OsString], name: &str) -> Result<Option<PathBuf>, String> {
    let mut given = None;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let text = arg.to_string_lossy();
        let value = if text == name {
            args.next()
                .filter(|v| !v.to_string_lossy().starts_with("--"))
                .cloned()
        } else if let Some(value) = text.strip_prefix(name).and_then(|t| t.strip_prefix('=')) {
            Some(OsString::from(value))
        } else {
            continue;
        };
        given = Some(
            value
                .filter(|v| !v.is_empty())
                .ok_or_else(|| format!("{name} needs a path"))?,
        );
    }
    given
        .map(|value| std::path::absolute(value).map_err(|e| format!("invalid {name}: {e}")))
        .transpose()
}

impl Location {
    /// Whether nothing of this folder's instance goes into the user's profile or
    /// meets the instance of the default folder. The test build keeps apart even
    /// with the default folder, which a test places under its own `%APPDATA%`.
    pub fn is_apart(&self) -> bool {
        !self.is_default || cfg!(feature = "e2e")
    }

    /// Added to the application identifier, so that the single-instance guard is per folder.
    pub fn identifier_suffix(&self) -> Option<String> {
        if !self.is_apart() {
            return None;
        }
        // FNV-1a: both instances must compute the same value.
        let hash = path_key(&self.dir.to_string_lossy())
            .bytes()
            .fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
                (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3)
            });
        Some(format!(".s{hash:016x}"))
    }
}

fn same_folder(a: &Path, b: &Path) -> bool {
    path_key(&a.to_string_lossy()) == path_key(&b.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locate(args: &[&str]) -> Result<Location, String> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        state_location(&args, Some(r"C:\Users\u\AppData\Roaming".into()))
    }

    #[test]
    fn default_is_under_appdata() {
        let location = locate(&["--other"]).unwrap();
        assert_eq!(
            location.dir,
            PathBuf::from(r"C:\Users\u\AppData\Roaming\DogEar")
        );
        assert!(location.is_default);
        assert_eq!(
            location.identifier_suffix().is_some(),
            cfg!(feature = "e2e")
        );
    }

    #[test]
    fn only_the_default_folder_takes_over_the_old_state() {
        let old = PathBuf::from(r"C:\Users\u\AppData\Roaming\Organisator");
        assert_eq!(locate(&[]).unwrap().old_dir, Some(old));
        assert_eq!(locate(&["--state-dir", r"D:\s"]).unwrap().old_dir, None);
        // Named by the flag, the default folder gets nothing either.
        let named = r"C:\Users\u\AppData\Roaming\DogEar";
        let location = locate(&["--state-dir", named]).unwrap();
        assert!(location.is_default);
        assert_eq!(location.old_dir, None);
    }

    #[test]
    fn the_environment_does_not_choose_the_folder() {
        std::env::set_var("DOGEAR_STATE_DIR", r"C:\elsewhere");
        assert!(locate(&[]).unwrap().is_default);
    }

    #[test]
    fn argument_in_both_forms() {
        for args in [&["--state-dir", r"D:\s"][..], &[r"--state-dir=D:\s"][..]] {
            let location = locate(args).unwrap();
            assert_eq!(location.dir, PathBuf::from(r"D:\s"));
            assert!(!location.is_default);
        }
        assert!(locate(&["--state-dir", "rel"]).unwrap().dir.is_absolute());
    }

    #[test]
    fn a_missing_value_is_an_error_not_the_default() {
        assert!(locate(&["--state-dir"]).is_err());
        assert!(locate(&["--state-dir="]).is_err());
        assert!(locate(&["--state-dir", "--x"]).is_err());
        assert!(state_location(&[], None).is_err());
    }

    #[test]
    fn the_claude_folder_is_read_the_same_way() {
        let flag = |args: &[&str]| {
            let args: Vec<OsString> = args.iter().map(OsString::from).collect();
            folder_flag(&args, "--claude-dir")
        };
        assert_eq!(flag(&["--state-dir", r"D:\s"]), Ok(None));
        let both = ["--state-dir", r"D:\s", "--claude-dir", r"D:\c"];
        assert_eq!(flag(&both), Ok(Some(PathBuf::from(r"D:\c"))));
        assert_eq!(
            flag(&[r"--claude-dir=D:\c"]),
            Ok(Some(PathBuf::from(r"D:\c")))
        );
        assert!(flag(&["--claude-dir"]).is_err());
    }

    #[test]
    fn suffix_depends_on_the_folder_not_its_spelling() {
        let suffix = |dir: &str| locate(&["--state-dir", dir]).unwrap().identifier_suffix();
        assert_eq!(suffix(r"D:\State"), suffix("d:/state/"));
        assert_ne!(suffix(r"D:\State"), suffix(r"D:\State2"));
        let default = suffix(r"c:\users\U\appdata\roaming\dogear");
        assert_eq!(default.is_some(), cfg!(feature = "e2e"));
    }
}
