//! Return a selected path only. The receiving action validates files independently.
use serde_json::{Value, json};
use windows_sys::Win32::UI::Controls::Dialogs::{
    CommDlgExtendedError, GetOpenFileNameW, GetSaveFileNameW, OFN_DONTADDTORECENT,
    OFN_FILEMUSTEXIST, OFN_HIDEREADONLY, OFN_NOCHANGEDIR, OFN_NODEREFERENCELINKS,
    OFN_NOTESTFILECREATE, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};

pub(super) enum Dialog {
    Project,
    Table(String),
    Output(String),
}

pub(super) fn choose(owner: isize, request: Dialog) -> Value {
    let (filter, title, flags) = match &request {
        Dialog::Project => (
            super::wide("目录工程入口 (*.eprj3)\0*.eprj3\0"),
            super::wide("选择 .eprj3 工程入口"),
            OFN_FILEMUSTEXIST,
        ),
        Dialog::Table(ext) if matches!(ext.as_str(), "csv" | "xlsx") => (
            super::wide(&format!(
                "{} 文件 (*.{ext})\0*.{ext}\0",
                ext.to_ascii_uppercase()
            )),
            super::wide("选择已有的装配清单（只读）"),
            OFN_FILEMUSTEXIST | OFN_HIDEREADONLY,
        ),
        Dialog::Output(ext)
            if matches!(
                ext.as_str(),
                "csv" | "xlsx" | "png" | "svg" | "pdf" | "json" | "html" | "zip" | "asc" | "step"
            ) =>
        {
            (
                super::wide(&format!(
                    "{} 文件 (*.{ext})\0*.{ext}\0",
                    ext.to_ascii_uppercase()
                )),
                super::wide("选择新输出文件名（仅填入路径，不创建或覆盖文件）"),
                // Suppress the common dialog's test-file creation as well.
                OFN_NOTESTFILECREATE | OFN_HIDEREADONLY,
            )
        }
        _ => return Value::Null,
    };
    let extension = match &request {
        Dialog::Output(ext) => Some(super::wide(ext)),
        _ => None,
    };
    let mut path = vec![0u16; 32768];
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner as _,
        lpstrFilter: filter.as_ptr(),
        lpstrDefExt: extension.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
        lpstrFile: path.as_mut_ptr(),
        nMaxFile: path.len() as u32,
        lpstrTitle: title.as_ptr(),
        Flags: OFN_NOCHANGEDIR
            | OFN_PATHMUSTEXIST
            | flags
            | OFN_DONTADDTORECENT
            | OFN_NODEREFERENCELINKS,
        ..Default::default()
    };
    // SAFETY: owner is the live main window. The input buffers are terminated,
    // the mutable output buffer matches nMaxFile, and the dialog is synchronous.
    let selected = unsafe {
        if extension.is_some() {
            GetSaveFileNameW(&mut dialog)
        } else {
            GetOpenFileNameW(&mut dialog)
        }
    };
    if selected == 0 {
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
