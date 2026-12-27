//! Which URLs may be handed to the system.

use tauri::Url;

/// The normalised form of an `http` or `https` URL; anything else is refused.
pub fn web_url(url: &str) -> Result<String, String> {
    let parsed = Url::parse(url).map_err(|e| format!("invalid URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("only http and https links can be opened".into());
    }
    Ok(parsed.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_urls_pass() {
        assert_eq!(
            web_url("HTTPS://Example.com/a b").unwrap(),
            "https://example.com/a%20b"
        );
        assert!(web_url("http://localhost:1/?q=1#x").is_ok());
        for bad in [
            "file:///C:/x.exe",
            "javascript:alert(1)",
            "ms-settings:",
            r"C:\Windows\System32\calc.exe",
            r"\\server\share",
            "example.com",
            "http://",
            "",
        ] {
            assert!(web_url(bad).is_err(), "{bad}");
        }
    }
}
