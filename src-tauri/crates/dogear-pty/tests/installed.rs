//! Which shells are found, how their profiles are written, and which of them
//! profiles start already.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use dogear_core::model::{Profile, ProfileKind};
use dogear_pty::args::Dialect;
use dogear_pty::installed::{command, find, in_use, is_among, Found, Kind, Machine};

const LIMIT: Duration = Duration::from_secs(10);

fn make(root: &Path, file: &str) -> PathBuf {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, "").unwrap();
    path
}

/// A machine with every shell, in folders with spaces.
fn machine(root: &Path) -> Machine {
    for file in [
        r"Windows\System32\cmd.exe",
        r"Windows\System32\bash.exe",
        r"Windows\System32\wsl.exe",
        r"Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
        r"Program Files\PowerShell\7\pwsh.exe",
        r"Program Files\Git\bin\bash.exe",
        r"Program Files\Git\usr\bin\bash.exe",
        r"Program Files\Git\cmd\git.exe",
        r"msys\usr\bin\bash.exe",
    ] {
        make(root, file);
    }
    Machine {
        path: root.join(r"Windows\System32").into_os_string(),
        system_root: Some(root.join("Windows")),
        program_files: vec![root.join("Program Files")],
        wsl: [
            "Ubuntu",
            "docker-desktop",
            "docker-desktop-data",
            "bad name",
        ]
        .map(String::from)
        .to_vec(),
        wsl_default: Some("Ubuntu".into()),
        ..Machine::default()
    }
}

fn found(machine: &Machine) -> Vec<Found> {
    let machine = machine.clone();
    find(move || machine, LIMIT)
}

fn kinds(found: &[Found]) -> Vec<Kind> {
    found.iter().map(|one| one.kind.clone()).collect()
}

#[test]
fn the_shells_are_found_in_their_folders() {
    let dir = tempfile::tempdir().unwrap();
    let machine = machine(dir.path());
    let all = found(&machine);
    assert_eq!(
        kinds(&all),
        [
            Kind::PowerShell,
            Kind::WindowsPowerShell,
            Kind::Cmd,
            Kind::GitBash,
            Kind::Wsl("Ubuntu".into())
        ]
    );
    assert_eq!(
        all[3].program,
        dir.path().join(r"Program Files\Git\bin\bash.exe")
    );
    assert!(found(&Machine::default()).is_empty());
}

#[test]
fn git_is_found_by_the_registry_or_the_path_and_system32_is_never_git_bash() {
    let dir = tempfile::tempdir().unwrap();
    let mut machine = machine(dir.path());
    let git = dir.path().join(r"Program Files\Git");
    machine.program_files.clear();
    assert!(!kinds(&found(&machine)).contains(&Kind::GitBash));
    machine.git = vec![git.clone()];
    assert!(kinds(&found(&machine)).contains(&Kind::GitBash));
    machine.git.clear();
    for folder in ["cmd", "bin"] {
        make(&git, &format!(r"{folder}\git.exe"));
        machine.path =
            std::env::join_paths([git.join(folder), dir.path().join("Windows")]).unwrap();
        let all = found(&machine);
        let bash = all.iter().find(|one| one.kind == Kind::GitBash).unwrap();
        assert_eq!(bash.program, git.join(r"bin\bash.exe"), "{folder}");
    }
}

#[test]
fn looking_stops_at_the_time_limit() {
    let found = find(
        || {
            std::thread::sleep(Duration::from_secs(30));
            Machine::default()
        },
        Duration::from_millis(50),
    );
    assert!(found.is_empty());
}

#[test]
fn the_command_is_quoted_for_the_default_shell() {
    let dir = tempfile::tempdir().unwrap();
    let machine = machine(dir.path());
    let all = found(&machine);
    let path = machine.path.as_os_str();
    let line = |at: usize, dialect| command(&all[at], dialect, path).unwrap();
    let bash = dir.path().join(r"Program Files\Git\bin\bash.exe");
    let bash = bash.to_string_lossy();
    assert_eq!(line(3, Dialect::Pwsh), format!("& '{bash}' --login -i"));
    assert_eq!(line(3, Dialect::Cmd), format!("\"{bash}\" --login -i"));
    // On the `PATH`: by name.
    assert!(line(1, Dialect::Cmd).ends_with("powershell.exe\""));
    assert_eq!(line(2, Dialect::Pwsh), "cmd");
    assert_eq!(line(4, Dialect::Cmd), "wsl -d Ubuntu");
    // Not on the `PATH`: by its whole path.
    assert!(line(0, Dialect::Pwsh).starts_with("& '"));
    let seven = all[0].program.parent().unwrap().as_os_str();
    assert_eq!(command(&all[0], Dialect::Pwsh, seven).unwrap(), "pwsh");
    let nowhere = command(&all[2], Dialect::Cmd, OsStr::new("")).unwrap();
    assert!(nowhere.ends_with("cmd.exe\""), "{nowhere}");
}

fn profile(command: Option<&str>) -> Profile {
    Profile {
        id: "a".into(),
        name: "Anything".into(),
        command: command.map(String::from),
        ..Profile::default()
    }
}

#[test]
fn a_profile_counts_by_the_program_it_starts() {
    let dir = tempfile::tempdir().unwrap();
    let machine = machine(dir.path());
    let at = |file: &str| dir.path().join(file).to_string_lossy().into_owned();
    let of = |command: &str| in_use(&[profile(Some(command))], None, &machine);
    let one = |command: &str, kind: Kind| assert_eq!(of(command), [kind], "{command}");
    one("pwsh -NoProfile", Kind::PowerShell);
    one(r"& 'D:\a folder\PWSH.EXE'", Kind::PowerShell);
    one("powershell.exe", Kind::WindowsPowerShell);
    one("\"C:\\Windows\\System32\\cmd.exe\" /K x", Kind::Cmd);
    let bash = at(r"Program Files\Git\bin\bash.exe");
    one(&format!("\"{bash}\" --login -i"), Kind::GitBash);
    let inner = at(r"Program Files\Git\usr\bin\bash.exe");
    one(&format!("& '{inner}'"), Kind::GitBash);
    one("git-bash.exe", Kind::GitBash);
    one("wsl -d Ubuntu", Kind::Wsl("Ubuntu".into()));
    one(
        "wsl.exe --distribution \"Debian\"",
        Kind::Wsl("Debian".into()),
    );
    one("wsl ~", Kind::Wsl("Ubuntu".into()));
    // The `bash` of `System32`, which is first on the `PATH` here, is WSL's.
    one("bash", Kind::Wsl("Ubuntu".into()));
    for other in [
        format!("\"{}\"", at(r"msys\usr\bin\bash.exe")),
        "node server.js".into(),
        "npm run cmd".into(),
    ] {
        assert!(of(&other).is_empty(), "{other}");
    }
    assert!(is_among(&Kind::Wsl("ubuntu".into()), &of("wsl")));
}

#[test]
fn the_default_shell_is_what_a_profile_without_a_command_starts() {
    let claude = Profile {
        kind: ProfileKind::Claude,
        ..profile(Some("powershell"))
    };
    let profiles = [Profile::shell(), claude];
    let configured = PathBuf::from(r"C:\x\pwsh.exe");
    let machine = Machine {
        path: OsString::new(),
        ..Machine::default()
    };
    assert_eq!(
        in_use(&profiles, Some(&configured), &machine),
        [Kind::PowerShell]
    );
    assert!(in_use(&profiles, None, &machine).is_empty());
}
