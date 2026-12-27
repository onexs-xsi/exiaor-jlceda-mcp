//! Read the small, fixed package layout of native assembly workbooks.
//! No paths are extracted. Do not follow links or open nested packages.
use super::MAX_BYTES;
use crate::export::transfer::{crc32, inflate_exact};
use rawzip::{CompressionMethod, ZipArchive};
use std::collections::{BTreeMap, BTreeSet};

const TOTAL: usize = 24 * 1024 * 1024;
const SHEET: usize = 16 * 1024 * 1024;
const STRINGS: usize = 8 * 1024 * 1024;

fn policy(name: &str) -> Option<(usize, bool)> {
    Some(match name {
        "[Content_Types].xml"
        | "_rels/.rels"
        | "xl/workbook.xml"
        | "xl/_rels/workbook.xml.rels" => (256 * 1024, true),
        "xl/worksheets/sheet1.xml" => (SHEET, true),
        "xl/sharedStrings.xml" => (STRINGS, true),
        "xl/styles.xml" | "xl/theme/theme1.xml" | "docProps/core.xml" | "docProps/app.xml" => {
            (1024 * 1024, false)
        }
        "_rels/" | "docProps/" | "xl/" | "xl/_rels/" | "xl/theme/" | "xl/worksheets/" => (0, false),
        _ => return None,
    })
}

pub(super) fn xml(bytes: &[u8]) -> Option<BTreeMap<String, String>> {
    if bytes.len() > MAX_BYTES || !bytes.starts_with(b"PK\x03\x04") {
        return None;
    }
    let archive = ZipArchive::from_slice(bytes).ok()?;
    if !(5..=16).contains(&archive.entries_hint()) || archive.end_offset() != bytes.len() as u64 {
        return None;
    }
    let mut result = BTreeMap::new();
    let mut names = BTreeSet::new();
    let mut ranges = BTreeMap::new();
    let mut entries = archive.entries();
    let mut budget = TOTAL;
    while let Some(file) = entries.next_entry().ok()? {
        let name = std::str::from_utf8(file.file_path().as_bytes()).ok()?;
        let (limit, keep) = policy(name)?;
        let size = usize::try_from(file.uncompressed_size_hint()).ok()?;
        // Native files have complete local headers and no data descriptors.
        if !names.insert(name)
            || size > limit
            || (size == 0) != name.ends_with('/')
            || file.flags().bits() & !0x0806 != 0
        {
            return None;
        }
        budget = budget.checked_sub(size)?;
        let entry = archive.get_entry(file.wayfinder()).ok()?;
        let header = entry.local_header();
        let (_, end) = entry.compressed_data_range();
        if header.file_path().as_bytes() != name.as_bytes()
            || header.flags().bits() != file.flags().bits()
            || header.compression_method() != file.compression_method()
            || header.crc32() != file.crc32()
            || header.uncompressed_size_hint() != file.uncompressed_size_hint()
            || header.compressed_size_hint() != file.compressed_size_hint()
            || end > archive.directory_offset()
            || ranges.insert(file.local_header_offset(), end).is_some()
        {
            return None;
        }
        let data = entry.data();
        let plain = match file.compression_method() {
            CompressionMethod::STORE if data.len() == size && crc32(data) == file.crc32() => {
                data.to_vec()
            }
            CompressionMethod::DEFLATE => inflate_exact(data, size, file.crc32(), false)?,
            _ => return None,
        };
        if keep {
            result.insert(name.to_owned(), String::from_utf8(plain).ok()?);
        }
    }
    // Require contiguous non-overlapping members even if the directory is unordered.
    let mut cursor = 0;
    for (start, end) in ranges {
        if start != cursor {
            return None;
        }
        cursor = end;
    }
    (names.len() as u64 == archive.entries_hint() && cursor == archive.directory_offset())
        .then_some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_rejects_unlisted_parts_and_bounds_decompressed_members() {
        for name in [
            "xl/externalLinks/externalLink1.xml",
            "xl/worksheets/sheet2.xml",
            "xl/vbaProject.bin",
            "xl/../xl/workbook.xml",
            "xl/worksheets/_rels/sheet1.xml.rels",
        ] {
            assert!(policy(name).is_none());
        }
        let data = b"<table/>";
        let mut packed = miniz_oxide::deflate::compress_to_vec(data, 5);
        let crc = crc32(data);
        assert_eq!(
            inflate_exact(&packed, data.len(), crc, false).as_deref(),
            Some(&data[..])
        );
        assert!(inflate_exact(&packed, data.len() - 1, crc, false).is_none());
        assert!(inflate_exact(&packed, data.len(), crc ^ 1, false).is_none());
        packed.push(0);
        assert!(inflate_exact(&packed, data.len(), crc, false).is_none());
        assert!(xml(b"PK\x03\x04").is_none());
    }
}
