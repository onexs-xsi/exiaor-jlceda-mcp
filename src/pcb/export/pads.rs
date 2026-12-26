use crate::outputs;
use serde_json::{Value, json};

// The desktop uses the same complete PADS grammar as pcb.inspect. Here bind
// its bounded evidence to the exact exported bytes and inspect the framing
// independently before local publication.
pub(super) fn validate(bytes: &[u8], content: &Value) -> Option<Value> {
    if content["kind"] != "native_pads_string"
        || content["encoding"] != "UTF-8"
        || content["declarations_repeat_equal"] != true
        || content.get("embedded_pcb_id") != Some(&Value::Null)
        || content["utf8_sha256"].as_str()? != outputs::sha256(bytes)
    {
        return None;
    }
    let captured = content["captured_at_unix_ms"].as_u64()?;
    if !(1..=8_640_000_000_000_000).contains(&captured) {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    if text
        .bytes()
        .any(|b| (b < 32 && !matches!(b, b'\r' | b'\n' | b'\t')) || b == 127)
    {
        return None;
    }
    let bom = text.starts_with('\u{feff}');
    let mut lines = text
        .strip_prefix('\u{feff}')
        .unwrap_or(text)
        .split(['\r', '\n'])
        .map(str::trim)
        .filter(|line| !line.is_empty());
    let header = lines.next()?;
    let (dialect, declaration) = match header {
        "*PADS-PCB*" => ("PADS-PCB", None),
        "*PADS2000*" => ("PADS2000", None),
        power => {
            let suffix = power
                .strip_prefix("!PADS-POWERPCB-V9.0-MILS-CP936! Created by EasyEDA Pro V4.1.140")?;
            if !suffix.is_empty()
                && !suffix
                    .strip_prefix('.')
                    .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric()))
            {
                return None;
            }
            ("PADS-POWERPCB-V9.0", Some("CP936"))
        }
    };
    let mut ended = false;
    let mut nets = false;
    let (mut signals, mut members, mut opaque_members, mut empty_nets) = (0u64, 0u64, 0u64, 0u64);
    let mut has_member = false;
    for line in lines {
        if ended {
            return None;
        }
        if line == "*NET*" {
            if nets {
                return None;
            }
            nets = true;
        } else if nets && line.starts_with("*SIGNAL*") {
            if signals > 0 && !has_member {
                empty_nets += 1;
            }
            signals += 1;
            has_member = false;
        } else if nets
            && (line == "*END*"
                || declaration.is_some()
                    && line
                        .strip_prefix("*END*")
                        .is_some_and(|s| s.trim_start() == "OF ASCII OUTPUT FILE"))
        {
            ended = true;
            if signals > 0 && !has_member {
                empty_nets += 1;
            }
        } else if nets {
            if signals == 0 || line.starts_with('*') {
                return None;
            }
            for member in line.split_whitespace() {
                let dots = member.bytes().filter(|b| *b == b'.').count();
                if dots == 0 {
                    return None;
                }
                members += 1;
                if dots > 1 {
                    opaque_members += 1;
                }
                has_member = true;
            }
        }
    }
    let small = |key: &str| content[key].as_u64().filter(|n| *n <= 60_000);
    let declared = small("declared_terminals")?;
    let opaque = small("opaque_terminals")?;
    let empty = small("empty_signals")?;
    let parts = small("recognized_part_rows")?;
    let opaque_parts = small("opaque_part_rows")?;
    let part_table = content["part_section_present"].as_bool()?;
    if !ended
        || signals != small("signals")?
        || declared != members
        || opaque != opaque_members
        || empty != empty_nets
        || signals + declared > 60_000
        || parts + opaque_parts > 60_000
        || !part_table && parts + opaque_parts != 0
    {
        return None;
    }
    Some(
        json!({"check":"Shared native PADS decoder on two observations; SHA-256, UTF-8 and PADS framing on the file bytes",
        "dialect":dialect,"host_return_type":"string","file_encoding":"UTF-8","header_declared_encoding":declaration,
        "utf8_bom":bom,"original_byte_encoding_known":false,"original_text_preserved":true,
        "captured_at_unix_ms":captured,"declarations_repeat_equal":true,"embedded_pcb_id":null,
        "part_section_present":part_table,"recognized_part_rows":parts,"opaque_part_rows":opaque_parts,
        "signals":signals,"declared_terminals":declared,"opaque_terminals":opaque,"empty_signals":empty,
        "electrical_connectivity_checked":false,"persisted_board_state_checked":false}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(bytes: &[u8]) -> Value {
        json!({"kind":"native_pads_string","encoding":"UTF-8","captured_at_unix_ms":1000,
            "utf8_sha256":outputs::sha256(bytes),"declarations_repeat_equal":true,"embedded_pcb_id":null,
            "signals":1,"declared_terminals":1,"empty_signals":0,"opaque_terminals":0,
            "part_section_present":true,"recognized_part_rows":1,"opaque_part_rows":0})
    }

    #[test]
    fn actual_utf8_and_native_header_encoding_are_reported_separately() {
        let bytes="\u{feff}!PADS-POWERPCB-V9.0-MILS-CP936! Created by EasyEDA Pro V4.1.140\r\n*PART* ITEMS\r\nQ1 封装\r\n*NET*\r\n*SIGNAL* 电源\r\nQ1.01\r\n*END* OF ASCII OUTPUT FILE\r\n".as_bytes();
        let evidence = report(bytes);
        let check = validate(bytes, &evidence).unwrap();
        assert_eq!(check["header_declared_encoding"], "CP936");
        assert_eq!(check["file_encoding"], "UTF-8");
        assert_eq!(check["utf8_bom"], true);
        assert_eq!(check["original_byte_encoding_known"], false);
        for (field, value) in [
            ("utf8_sha256", json!("0".repeat(64))),
            ("signals", json!(9)),
            ("opaque_terminals", json!(2)),
            ("declarations_repeat_equal", json!(false)),
        ] {
            let mut changed = evidence.clone();
            changed[field] = value;
            assert!(validate(bytes, &changed).is_none());
        }
        let unfinished = b"*PADS-PCB*\n*NET*\n*SIGNAL* X\nQ1.01";
        assert!(validate(unfinished, &report(unfinished)).is_none());
        let invalid = b"*PADS2000*\n*NET*\n*SIGNAL* \xff\nQ1.01\n*END*";
        assert!(validate(invalid, &report(invalid)).is_none());
    }
}
