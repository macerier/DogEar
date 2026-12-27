//! A quoted path through every shell, and through launchers that forward their
//! arguments, to a program that writes down what it got. Needs `node`.

mod support;

use std::path::Path;
use std::sync::Arc;

use dogear_pty::shell::{quote, resolve};
use dogear_pty::PtyManager;
use support::*;

const PATHS: [&str; 2] = [
    r"C:\no\O'Brien & co $x (é)\claude-plugin",
    r"C:\no\Ana’s ^ 100% !x!\claude-plugin",
];

fn launchers(dir: &Path) {
    let write = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
    write(
        "print.js",
        "const fs = require('fs'); const [out, ...args] = process.argv.slice(2);\n\
         fs.writeFileSync(out + '.tmp', JSON.stringify(args)); fs.renameSync(out + '.tmp', out);",
    );
    write("viacmd.cmd", "@node \"%~dp0print.js\" %*\r\n");
    write("viaps.ps1", "& node \"$PSScriptRoot\\print.js\" @args\r\n");
    // `cmd` does not run a `.ps1` by itself.
    write(
        "cmdps.cmd",
        "@powershell -NoProfile -ExecutionPolicy Bypass -File \"%~dp0viaps.ps1\" %*\r\n",
    );
}

#[test]
fn a_quoted_path_reaches_the_program_as_it_is() {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir) = temp_dir();
    launchers(&dir);
    let path = std::env::var_os("PATH").unwrap();
    let mut runs = 0;
    for name in ["pwsh", "powershell", "cmd"] {
        let Some(shell) = resolve(Some(name), &path) else {
            eprintln!("{name} is not installed: not checked");
            continue;
        };
        let ps1 = match name {
            "cmd" => r".\cmdps.cmd",
            _ => r".\viaps.ps1",
        };
        for launcher in ["node print.js", r".\viacmd.cmd", ps1] {
            for given in PATHS {
                runs += 1;
                let out = dir.join(format!("{runs}.json"));
                let tab = format!("t{runs}");
                let mut request = request(&tab, 1, &dir, name);
                request.command = Some(format!(
                    "{launcher} {runs}.json --plugin-dir {}",
                    quote(shell.kind, given)
                ));
                // For this process only: the machine may not run scripts.
                request.env = vec![("PSExecutionPolicyPreference".into(), "Bypass".into())];
                let term = Term::start(&manager, request, true);
                wait_until(&format!("{name} {launcher} {given}"), || out.is_file());
                let got = std::fs::read_to_string(&out).unwrap();
                let got: Vec<String> = serde_json::from_str(&got).unwrap();
                assert_eq!(got, ["--plugin-dir", given], "{name} {launcher}");
                term.manager.kill(&tab);
            }
        }
    }
    assert!(runs > 0);
}
