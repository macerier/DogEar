fn main() {
    // Set by `scripts/release.mjs`; a build without them says it is a local one.
    for name in ["DOGEAR_BUILD_DATE", "DOGEAR_COMMIT"] {
        println!("cargo:rerun-if-env-changed={name}");
        if let Some(value) = std::env::var(name).ok().filter(|v| !v.is_empty()) {
            println!("cargo:rustc-env={name}={value}");
        }
    }
    tauri_build::build()
}
