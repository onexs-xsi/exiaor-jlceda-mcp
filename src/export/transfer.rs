//! One in-memory response from the desktop. The CLI caps the entire JSON reply
//! at 8 MiB, including base64 expansion and the board's format evidence.
use base64::{Engine, engine::general_purpose::STANDARD};
use miniz_oxide::inflate::{
    TINFLStatus,
    core::{DecompressorOxide, decompress, inflate_flags},
};
use serde_json::{Value, json};

use crate::{catalog::Problem, editor::INVALID_REPLY};

const INLINE_LIMIT: usize = 5 * 1024 * 1024;
const PACKED_LIMIT: usize = 6 * 1024 * 1024 - 64 * 1024;
const MISMATCH: Problem = Problem {
    code: "transfer_mismatch",
    message: "The compressed export failed decoding, size or checksum checks. No file was published.",
};

pub(crate) fn crc32(bytes: &[u8]) -> u32 {
    const TABLE: [u32; 256] = {
        let mut table = [0u32; 256];
        let mut i = 0;
        while i < 256 {
            let mut word = i as u32;
            let mut bit = 0;
            while bit < 8 {
                word = (word >> 1) ^ if word & 1 == 1 { 0xedb88320 } else { 0 };
                bit += 1;
            }
            table[i] = word;
            i += 1;
        }
        table
    };
    !bytes.iter().fold(u32::MAX, |crc, b| {
        (crc >> 8) ^ TABLE[((crc ^ u32::from(*b)) & 255) as usize]
    })
}

pub(crate) fn decode(data: &mut Value, limit: usize) -> Result<(Vec<u8>, Value), Problem> {
    let size = data["size"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= limit as u64)
        .ok_or(INVALID_REPLY)? as usize;
    let encoded = data["encoded"].take();
    let text = encoded.as_str().ok_or(INVALID_REPLY)?;
    if size <= INLINE_LIMIT {
        if data.get("transfer").is_some() || text.len() != 4 * size.div_ceil(3) {
            return Err(INVALID_REPLY);
        }
        let bytes = STANDARD.decode(text).map_err(|_| INVALID_REPLY)?;
        if bytes.len() != size {
            return Err(INVALID_REPLY);
        }
        return Ok((
            bytes,
            json!({"method":"inline_base64","payload_bytes":size,"blob_crc32_verified":false}),
        ));
    }
    let transfer = &data["transfer"];
    if transfer["method"] != "zlib_base64"
        || text.is_empty()
        || text.len() > 4 * PACKED_LIMIT.div_ceil(3)
    {
        return Err(INVALID_REPLY);
    }
    let crc = transfer["crc32"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or(INVALID_REPLY)?;
    let packed = STANDARD.decode(text).map_err(|_| MISMATCH)?;
    drop(encoded);
    if packed.len() > PACKED_LIMIT {
        return Err(MISMATCH);
    }
    let bytes = unpack(&packed, size, crc)?;
    Ok((
        bytes,
        json!({"method":"zlib_base64","payload_bytes":packed.len(),"blob_crc32_verified":true}),
    ))
}

fn unpack(packed: &[u8], size: usize, crc: u32) -> Result<Vec<u8>, Problem> {
    inflate_exact(packed, size, crc, true).ok_or(MISMATCH)
}

// Callers bound the original size before allocating. ZIP entries have no zlib
// wrapper. Require one complete stream and CRC32 in either case.
pub(crate) fn inflate_exact(packed: &[u8], size: usize, crc: u32, zlib: bool) -> Option<Vec<u8>> {
    let mut bytes = vec![0; size.checked_add(1)?];
    let mut flags = inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
    if zlib {
        flags |= inflate_flags::TINFL_FLAG_PARSE_ZLIB_HEADER;
    }
    let (status, consumed, produced) =
        decompress(&mut DecompressorOxide::new(), packed, &mut bytes, 0, flags);
    if status != TINFLStatus::Done || consumed != packed.len() || produced != size {
        return None;
    }
    bytes.truncate(size);
    (crc32(&bytes) == crc).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use miniz_oxide::deflate::compress_to_vec_zlib;

    #[test]
    fn verifies_exactly_one_native_payload_and_both_checksums() {
        let original = b"DATA;\n#1 = PRODUCT('A','','',());\nENDSEC;\n";
        let size = original.len();
        let crc = crc32(original);
        let mut data = compress_to_vec_zlib(original, 6);
        assert_eq!(unpack(&data, size, crc).unwrap(), original);
        assert!(unpack(&data, size, crc ^ 1).is_err());
        assert!(unpack(&data, size - 1, crc).is_err());
        assert!(unpack(&data, size + 1, crc).is_err());
        assert!(unpack(&data[..data.len() - 1], size, crc).is_err());
        data.push(0);
        assert!(unpack(&data, size, crc).is_err());
        data.pop();
        *data.last_mut().unwrap() ^= 1;
        assert!(unpack(&data, size, crc).is_err());
    }

    #[test]
    fn binds_transport_to_original_size_and_rejects_missing_evidence() {
        let original = vec![42; INLINE_LIMIT + 1];
        let packed = compress_to_vec_zlib(&original, 1);
        let mut data = json!({"size":original.len(),"encoded":STANDARD.encode(&packed),
            "transfer":{"method":"zlib_base64","crc32":crc32(&original)}});
        assert!(decode(&mut data.clone(), INLINE_LIMIT).is_err());
        let (bytes, info) = decode(&mut data.clone(), 32 * 1024 * 1024).unwrap();
        assert_eq!(bytes, original);
        assert_eq!(info["payload_bytes"], packed.len());
        assert_eq!(info["blob_crc32_verified"], true);
        data.as_object_mut().unwrap().remove("transfer");
        assert!(decode(&mut data, 32 * 1024 * 1024).is_err());
        let (small, info) = decode(&mut json!({"size":3,"encoded":"YWJj"}), 3).unwrap();
        assert_eq!(small, b"abc");
        assert_eq!(info["method"], "inline_base64");
        assert!(decode(&mut json!({"size":2,"encoded":"YWJj"}), 3).is_err());
    }
}
