//! Test helper: writes its arguments, after the first, as JSON to the file the
//! first one names.

fn main() {
    let mut args = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned());
    let out = args.next().expect("output file");
    let rest: Vec<String> = args.collect();
    let temp = format!("{out}.tmp");
    std::fs::write(&temp, serde_json::to_string(&rest).expect("json")).expect("write");
    std::fs::rename(&temp, &out).expect("rename");
}
