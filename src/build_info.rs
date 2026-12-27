//! Optional build metadata, never evidence of authenticity.
//! Share the same bounded representation across the MCP, terminal and UI.

/// Compiled support for the Windows console. Does not inspect the runtime.
pub(crate) const DESKTOP: bool = cfg!(all(windows, feature = "desktop"));

pub(crate) fn source_revision() -> &'static str {
    revision(option_env!("EXIAOR_SOURCE_REVISION"))
}

pub(crate) fn revision(input: Option<&str>) -> &str {
    match input {
        Some(id)
            if matches!(id.len(), 12 | 40)
                && id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')) =>
        {
            &id[..12]
        }
        _ => "unknown",
    }
}
