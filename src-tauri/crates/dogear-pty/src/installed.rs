//! The shells installed on the machine, and which of them profiles already
//! start. Files and the registry are looked at; nothing is started.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use dogear_core::model::{Profile, ProfileKind};

use crate::args::{program_of, quote_program, Dialect, Refused};
use crate::shell::is_program;

/// What counts as one shell: two profiles that start the same one double it,
/// wherever its file is and however it is called.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    PowerShell,
    WindowsPowerShell,
    Cmd,
    GitBash,
    /// A distribution of WSL.
    Wsl(String),
}

impl Kind {
    pub fn name(&self) -> String {
        match self {
            Self::PowerShell => "PowerShell 7".into(),
            Self::WindowsPowerShell => "Windows PowerShell".into(),
            Self::Cmd => "Command Prompt".into(),
            Self::GitBash => "Git Bash".into(),
            Self::Wsl(distribution) => distribution.clone(),
        }
    }

    fn rank(&self) -> u8 {
        match self {
            Self::PowerShell => 0,
            Self::WindowsPowerShell => 1,
            Self::Cmd => 2,
            Self::GitBash => 3,
            Self::Wsl(_) => 4,
        }
    }

    fn matches(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Wsl(a), Self::Wsl(b)) => a.eq_ignore_ascii_case(b),
            _ => self == other,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub kind: Kind,
    /// `wsl.exe` for a distribution.
    pub program: PathBuf,
}

/// Where shells are looked for.
#[derive(Clone, Debug, Default)]
pub struct Machine {
    /// The `PATH` of a new tab.
    pub path: OsString,
    pub system_root: Option<PathBuf>,
    pub program_files: Vec<PathBuf>,
    pub local_app_data: Option<PathBuf>,
    /// Where the registry says Git for Windows is.
    pub git: Vec<PathBuf>,
    /// The distributions the registry lists.
    pub wsl: Vec<String>,
    pub wsl_default: Option<String>,
}

impl Machine {
    /// `vars` is the environment of a new tab.
    pub fn current(vars: &[(OsString, OsString)]) -> Self {
        let var = |wanted: &str| {
            vars.iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(wanted))
                .map(|(_, value)| value.clone())
        };
        let folder = |name: &str| var(name).map(PathBuf::from).filter(|p| p.is_absolute());
        let mut machine = Machine {
            path: var("PATH").unwrap_or_default(),
            system_root: folder("SystemRoot"),
            program_files: ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
                .into_iter()
                .filter_map(folder)
                .collect(),
            local_app_data: folder("LOCALAPPDATA"),
            ..Machine::default()
        };
        read_registry(&mut machine);
        machine
    }

    fn system32(&self) -> Option<PathBuf> {
        self.system_root.as_ref().map(|root| root.join("System32"))
    }

    fn on_path(&self, file: &str) -> Option<PathBuf> {
        on_path(&self.path, file)
    }

    fn system(&self, inside: &str, file: &str) -> Option<PathBuf> {
        self.system32()
            .map(|folder| folder.join(inside).join(file))
            .filter(|path| is_program(path))
            .or_else(|| self.on_path(file))
    }

    /// The `bin\bash.exe` of Git for Windows. The `bash.exe` in `System32`
    /// starts WSL and is never taken.
    fn git_bash(&self) -> Option<PathBuf> {
        // `git.exe` on the `PATH` is in `cmd`, `bin` or `mingw64\bin`.
        let from_path = self.on_path("git.exe").into_iter().flat_map(|git| {
            git.ancestors()
                .skip(2)
                .take(2)
                .map(Path::to_path_buf)
                .collect::<Vec<_>>()
        });
        let known = self.program_files.iter().map(|folder| folder.join("Git"));
        let own = self
            .local_app_data
            .iter()
            .map(|folder| folder.join("Programs").join("Git"));
        self.git
            .iter()
            .cloned()
            .chain(known)
            .chain(own)
            .chain(from_path)
            .filter(|root| root.is_absolute() && is_git(root))
            .map(|root| root.join("bin").join("bash.exe"))
            .find(|bash| is_program(bash))
    }

    fn look(&self, found: &mut dyn FnMut(Kind, PathBuf)) {
        if let Some(program) = self.system("", "cmd.exe") {
            found(Kind::Cmd, program);
        }
        if let Some(program) = self.system(r"WindowsPowerShell\v1.0", "powershell.exe") {
            found(Kind::WindowsPowerShell, program);
        }
        let seven = self.on_path("pwsh.exe").or_else(|| {
            self.program_files
                .iter()
                .map(|folder| folder.join(r"PowerShell\7\pwsh.exe"))
                .find(|path| is_program(path))
        });
        if let Some(program) = seven {
            found(Kind::PowerShell, program);
        }
        if let Some(program) = self.git_bash() {
            found(Kind::GitBash, program);
        }
        if let Some(program) = self.system("", "wsl.exe") {
            for name in self.wsl.iter().filter(|name| offered(name)) {
                found(Kind::Wsl(name.clone()), program.clone());
            }
        }
    }
}

/// Docker keeps its own distributions, which are no shells to work in. A name
/// with other characters than WSL allows would not go into a command line.
fn offered(distribution: &str) -> bool {
    !distribution
        .to_ascii_lowercase()
        .starts_with("docker-desktop")
        && !distribution.is_empty()
        && distribution
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn on_path(path: &OsStr, file: &str) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(file))
        .find(|candidate| is_program(candidate))
}

pub(crate) fn is_git(root: &Path) -> bool {
    is_program(&root.join("cmd").join("git.exe"))
}

/// The shells found within `limit`, in the order of [`Kind`]. The looking is
/// done on a thread of its own; what it has not reported by then is left out.
pub fn find(machine: impl FnOnce() -> Machine + Send + 'static, limit: Duration) -> Vec<Found> {
    let deadline = Instant::now() + limit;
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        machine().look(&mut |kind, program| {
            let _ = send.send(Found { kind, program });
        });
    });
    let mut found = Vec::new();
    while let Ok(one) = receive.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        found.push(one);
    }
    found.sort_by_key(|one: &Found| one.kind.rank());
    found
}

/// The command of a profile that starts `found`, written as the shell of
/// `dialect` reads it.
pub fn command(found: &Found, dialect: Dialect, path: &OsStr) -> Result<String, Refused> {
    let word = |name: &str| {
        let file = format!("{name}.exe");
        let same = on_path(path, &file).is_some_and(|there| {
            there
                .as_os_str()
                .eq_ignore_ascii_case(found.program.as_os_str())
        });
        match same {
            true => Ok(name.to_string()),
            false => quote_program(dialect, &found.program.to_string_lossy()),
        }
    };
    Ok(match &found.kind {
        Kind::PowerShell => word("pwsh")?,
        Kind::WindowsPowerShell => word("powershell")?,
        Kind::Cmd => word("cmd")?,
        // A plain `bash` would be the one of WSL.
        Kind::GitBash => format!(
            "{} --login -i",
            quote_program(dialect, &found.program.to_string_lossy())?
        ),
        Kind::Wsl(distribution) => format!("{} -d {distribution}", word("wsl")?),
    })
}

/// The distribution the arguments of `wsl` name.
pub(crate) fn distribution_in(arguments: &str) -> Option<&str> {
    let mut words = arguments.split_whitespace();
    words.find(|word| matches!(*word, "-d" | "--distribution"))?;
    words.next().map(|name| name.trim_matches(['"', '\'']))
}

/// The shell that a program with these arguments is, `None` for any other.
fn kind_of(program: &str, rest: &str, machine: &Machine) -> Option<Kind> {
    let file = program.rsplit(['\\', '/']).next().unwrap_or_default();
    let file = file.to_ascii_lowercase();
    let default_wsl = || machine.wsl_default.clone().map(Kind::Wsl);
    match file.strip_suffix(".exe").unwrap_or(&file) {
        "pwsh" => Some(Kind::PowerShell),
        "powershell" => Some(Kind::WindowsPowerShell),
        "cmd" => Some(Kind::Cmd),
        "git-bash" => Some(Kind::GitBash),
        "wsl" => match distribution_in(rest) {
            Some(name) => Some(Kind::Wsl(name.into())),
            None => default_wsl(),
        },
        "bash" => {
            let path = match program.contains(['\\', '/']) {
                true => Some(PathBuf::from(program)),
                false => machine.on_path("bash.exe"),
            }?;
            let system = machine.system32();
            if system.is_some_and(|system| {
                path.parent().is_some_and(|folder| {
                    folder.as_os_str().eq_ignore_ascii_case(system.as_os_str())
                })
            }) {
                return default_wsl();
            }
            // In `bin` or `usr\bin` of Git.
            let git = path.ancestors().skip(2).take(2).any(is_git);
            git.then_some(Kind::GitBash)
        }
        _ => None,
    }
}

/// The shells that the profiles start already. `configured` is the program of
/// the default shell, which a profile without a command starts. Claude profiles
/// start no shell of their own.
pub fn in_use(profiles: &[Profile], configured: Option<&Path>, machine: &Machine) -> Vec<Kind> {
    profiles
        .iter()
        .filter(|profile| profile.kind != ProfileKind::Claude)
        .filter_map(|profile| {
            let command = profile.command.as_deref().filter(|c| !c.trim().is_empty());
            match command {
                Some(command) => {
                    let (program, rest) = program_of(command);
                    kind_of(&program, rest, machine)
                }
                None => kind_of(&configured?.to_string_lossy(), "", machine),
            }
        })
        .collect()
}

pub fn is_among(kind: &Kind, kinds: &[Kind]) -> bool {
    kinds.iter().any(|other| other.matches(kind))
}

/// The distributions of WSL, `None` when the registry does not list them.
pub fn distributions() -> Option<Vec<String>> {
    let mut machine = Machine::default();
    read_registry(&mut machine);
    Some(machine.wsl).filter(|all| !all.is_empty())
}

#[cfg(windows)]
fn read_registry(machine: &mut Machine) {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;

    let open = |root, path: &str| {
        RegKey::predef(root)
            .open_subkey_with_flags(path, KEY_READ)
            .ok()
    };
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let path =
            open(root, r"SOFTWARE\GitForWindows").and_then(|key| key.get_value("InstallPath").ok());
        machine.git.extend(path.map(|p: String| PathBuf::from(p)));
    }
    let Some(lxss) = open(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\Lxss",
    ) else {
        return;
    };
    let default: Option<String> = lxss.get_value("DefaultDistribution").ok();
    for id in lxss.enum_keys().flatten() {
        let name = lxss
            .open_subkey_with_flags(&id, KEY_READ)
            .and_then(|key| key.get_value::<String, _>("DistributionName"));
        let Ok(name) = name else { continue };
        if default
            .as_ref()
            .is_some_and(|d| d.eq_ignore_ascii_case(&id))
        {
            machine.wsl_default = Some(name.clone());
        }
        machine.wsl.push(name);
    }
    machine.wsl.sort_by_key(|name| name.to_ascii_lowercase());
}

#[cfg(not(windows))]
fn read_registry(_: &mut Machine) {}
