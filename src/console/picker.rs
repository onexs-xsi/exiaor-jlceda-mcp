//! Select a file without opening it, changing the process working directory or recording a recent document.
use serde_json::{Value, json};
use windows_sys::Win32::UI::Controls::Dialogs::{
    CommDlgExtendedError, GetOpenFileNameW, OFN_DONTADDTORECENT, OFN_FILEMUSTEXIST,
    OFN_NOCHANGEDIR, OFN_NODEREFERENCELINKS, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};

pub(super) fn choose(owner: isize) -> Value {
    let filter = super::wide("目录工程入口 (*.eprj3)\0*.eprj3\0");
    let title = super::wide("选择 .eprj3 工程入口");
    let mut path = vec![0u16; 32768];
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner as _,
        lpstrFilter: filter.as_ptr(),
        lpstrFile: path.as_mut_ptr(),
        nMaxFile: path.len() as u32,
        lpstrTitle: title.as_ptr(),
        Flags: OFN_NOCHANGEDIR
            | OFN_PATHMUSTEXIST
            | OFN_FILEMUSTEXIST
            | OFN_DONTADDTORECENT
            | OFN_NODEREFERENCELINKS,
        ..Default::default()
    };
    // SAFETY: owner is the live main window. The input buffers are terminated,
    // the mutable output buffer matches nMaxFile, and the dialog is synchronous.
    if unsafe { GetOpenFileNameW(&mut dialog) } == 0 {
        // SAFETY: read the failure of the immediately preceding dialog call.
        return if unsafe { CommDlgExtendedError() } == 0 {
            json!("")
        } else {
            Value::Null
        };
    }
    let n = path.iter().position(|u| *u == 0).unwrap_or(path.len());
    json!(String::from_utf16(&path[..n]).ok())
}
