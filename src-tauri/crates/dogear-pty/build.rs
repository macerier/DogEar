//! Puts the vendored ConPTY next to every executable of the workspace build: the application,
//! the test binaries and the examples. `portable-pty` loads it from the folder of the exe.

use std::path::{Path, PathBuf};
use std::{env, fs};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ARCH").as_deref() != Ok("x86_64")
    {
        return;
    }
    let vendor =
        PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("../../vendor/conpty");
    // OUT_DIR is somewhere under `<target>/<profile>/build/`; how deep depends on Cargo.
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let profile = out
        .ancestors()
        .find(|dir| dir.file_name().is_some_and(|name| name == "build"))
        .and_then(Path::parent)
        .unwrap();
    // Cargo puts this folder on the DLL search path of `cargo test`, whose binaries are not
    // necessarily next to the copies.
    println!("cargo:rustc-link-search=native={}", profile.display());
    for name in ["conpty.dll", "OpenConsole.exe"] {
        let source = vendor.join(name);
        println!("cargo:rerun-if-changed={}", source.display());
        let bytes = fs::read(&source).unwrap();
        for folder in ["", "deps", "examples"] {
            let target = profile.join(folder).join(name);
            // A running application holds its copy open; an identical one can stay.
            if fs::read(&target).is_ok_and(|old| old == bytes) {
                continue;
            }
            fs::create_dir_all(profile.join(folder)).unwrap();
            fs::write(&target, &bytes).unwrap();
        }
    }
}
