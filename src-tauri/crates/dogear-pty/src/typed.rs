//! Whether a shell was started to be typed into. Only a yes that is certain
//! lets its tab count as free, so anything not known here is a no.

/// `cmd` reads its line itself: switches, then `/c` to run and end or `/k` to
/// run and stay.
pub(crate) fn cmd(rest: &str) -> bool {
    let mut left = rest.trim_start();
    while !left.is_empty() {
        let Some(switch) = left.strip_prefix('/') else {
            return false;
        };
        let mut chars = switch.chars();
        let letter = chars.next().map(|c| c.to_ascii_lowercase());
        let after = chars.as_str();
        left = match letter {
            Some('k') => return true,
            Some('a' | 'u' | 'q' | 'd' | 's' | 'x' | 'y') => after,
            Some('e' | 'f' | 'v' | 't') if after.starts_with(':') => {
                let end = after.find(|c: char| c == '/' || c.is_whitespace());
                &after[end.unwrap_or(after.len())..]
            }
            _ => return false,
        }
        .trim_start();
    }
    true
}

/// PowerShell stays after a command or a script only with `-NoExit` before it.
pub(crate) fn powershell(args: &[String]) -> bool {
    let mut stays = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let Some(name) = arg.strip_prefix(['-', '/']) else {
            return stays;
        };
        let name = name.strip_prefix('-').unwrap_or(name).to_ascii_lowercase();
        // As PowerShell takes them: a name may be cut short.
        let is = |full: &str, least: usize| name.len() >= least && full.starts_with(&name);
        if is("noexit", 3) {
            stays = true;
        } else if is("command", 1)
            || is("file", 1)
            || is("encodedcommand", 1) && !name.starts_with("ex")
            || ["ec", "commandwithargs", "cwa"].contains(&name.as_str())
        {
            return stays;
        } else if is("executionpolicy", 2)
            || is("windowstyle", 1)
            || is("workingdirectory", 2)
            || is("settingsfile", 8)
            || is("inputformat", 3)
            || is("outputformat", 1)
            || ["ep", "wd", "if", "of"].contains(&name.as_str())
        {
            args.next();
        } else if !(is("nologo", 3)
            || is("noprofile", 3)
            || is("noprofileloadtime", 10)
            || is("interactive", 1)
            || is("login", 1)
            || name == "mta"
            || name == "sta")
        {
            return false;
        }
    }
    true
}

/// `bash` and `sh` take commands from the terminal when nothing but these is
/// asked of them.
pub(crate) fn bash(args: &[String]) -> bool {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--login" | "--norc" | "--noprofile" | "--posix" | "--noediting" => {}
            "--rcfile" | "--init-file" => {
                args.next();
            }
            short => {
                let known = short
                    .strip_prefix('-')
                    .is_some_and(|f| !f.is_empty() && f.chars().all(|c| matches!(c, 'i' | 'l')));
                if !known {
                    return false;
                }
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(line: &str) -> Vec<String> {
        line.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn cmd_stays_with_k_and_switches_only() {
        for yes in [
            "",
            "/k",
            "/K echo a",
            "/q /d /k x",
            "/q/d",
            "/e:on /v:off /t:0a",
            "/s /k \"a b\"",
        ] {
            assert!(cmd(yes), "{yes}");
        }
        for no in [
            "/c dir", "/r dir", "/q /c x", "x.cmd", "/e x", "/z", "-c dir", "\"/k\"",
        ] {
            assert!(!cmd(no), "{no}");
        }
    }

    #[test]
    fn powershell_stays_with_noexit_or_nothing_to_run() {
        for yes in [
            "",
            "-NoLogo -NoProfile",
            "-nol -ep Bypass -wd C:\\x -w Hidden",
            "-NoExit -Command ls",
            "-noe -File a.ps1",
            "-NoExit a.ps1",
            "--login -i",
            "/NoLogo /noexit /c ls",
        ] {
            assert!(powershell(&words(yes)), "{yes}");
        }
        for no in [
            "-Command ls",
            "-c ls",
            "-File a.ps1",
            "-f a.ps1",
            "-ec AAAA",
            "-e AAAA",
            "a.ps1",
            "-NonInteractive",
            "-Version",
            "-Command ls -NoExit",
            "-NoExit -NonInteractive",
        ] {
            assert!(!powershell(&words(no)), "{no}");
        }
    }

    #[test]
    fn bash_waits_with_nothing_to_run() {
        for yes in ["", "--login -i", "-il", "--rcfile x --noediting"] {
            assert!(bash(&words(yes)), "{yes}");
        }
        for no in ["-c ls", "-ic ls", "script.sh", "-i script.sh", "-s", "-"] {
            assert!(!bash(&words(no)), "{no}");
        }
    }
}
