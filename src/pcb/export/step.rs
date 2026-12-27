//! Check a self-contained, single-DATA-section Part 21 exchange file.
//! Entity parameters are checked as exchange syntax, without interpreting a CAD schema.
use std::collections::HashSet;

use serde_json::{Value, json};

const MAX_IDS: usize = 500_000;
const MAX_DEPTH: usize = 64;

struct Reader<'a> {
    rest: &'a [u8],
    declared: HashSet<u64>,
    referenced: HashSet<u64>,
}

impl<'a> Reader<'a> {
    fn advance(&mut self, n: usize) {
        self.rest = &self.rest[n..];
    }

    fn skip(&mut self) -> Option<()> {
        loop {
            self.advance(
                self.rest
                    .iter()
                    .take_while(|c| c.is_ascii_whitespace())
                    .count(),
            );
            let Some(comment) = self.rest.strip_prefix(b"/*") else {
                return Some(());
            };
            let end = comment.windows(2).position(|s| s == b"*/")?;
            self.advance(end + 4);
        }
    }

    fn eat(&mut self, token: &[u8]) -> bool {
        if self.rest.starts_with(token) {
            self.advance(token.len());
            true
        } else {
            false
        }
    }

    fn expect(&mut self, token: &[u8]) -> Option<()> {
        self.skip()?;
        self.eat(token).then_some(())
    }

    fn word(&mut self) -> Option<()> {
        self.skip()?;
        self.rest.first()?.is_ascii_uppercase().then_some(())?;
        let size = self
            .rest
            .iter()
            .take_while(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || **c == b'_')
            .count();
        self.advance(size);
        Some(())
    }

    fn id(&mut self) -> Option<u64> {
        self.expect(b"#")?;
        let count = self.rest.iter().take_while(|c| c.is_ascii_digit()).count();
        let id = std::str::from_utf8(&self.rest[..count])
            .ok()?
            .parse()
            .ok()?;
        self.advance(count);
        Some(id)
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        self.expect(b"'")?;
        let start = self.rest;
        loop {
            let end = self.rest.iter().position(|b| *b == b'\'')?;
            self.advance(end + 1);
            if !self.eat(b"'") {
                return Some(&start[..start.len() - self.rest.len() - 1]);
            }
        }
    }

    fn strings(&mut self, require_nonblank: bool) -> Option<()> {
        self.expect(b"(")?;
        loop {
            let value = self.string()?;
            if require_nonblank && value.iter().all(u8::is_ascii_whitespace) {
                return None;
            }
            self.skip()?;
            if self.eat(b")") {
                return Some(());
            }
            self.expect(b",")?;
        }
    }

    fn header(&mut self) -> Option<()> {
        self.expect(b"ISO-10303-21")?;
        self.expect(b";")?;
        self.expect(b"HEADER")?;
        self.expect(b";")?;
        self.expect(b"FILE_DESCRIPTION")?;
        self.expect(b"(")?;
        self.strings(false)?;
        self.expect(b",")?;
        self.string()?;
        self.expect(b")")?;
        self.expect(b";")?;
        self.expect(b"FILE_NAME")?;
        self.expect(b"(")?;
        self.string()?;
        self.expect(b",")?;
        self.string()?;
        for _ in 0..2 {
            self.expect(b",")?;
            self.strings(false)?;
        }
        for _ in 0..3 {
            self.expect(b",")?;
            self.string()?;
        }
        self.expect(b")")?;
        self.expect(b";")?;
        self.expect(b"FILE_SCHEMA")?;
        self.expect(b"(")?;
        self.strings(true)?;
        self.expect(b")")?;
        self.expect(b";")?;
        self.expect(b"ENDSEC")?;
        self.expect(b";")?;
        self.expect(b"DATA")?;
        self.expect(b";")
    }

    fn digits(&mut self) -> usize {
        let count = self.rest.iter().take_while(|c| c.is_ascii_digit()).count();
        self.advance(count);
        count
    }

    fn number(&mut self) -> Option<()> {
        if matches!(self.rest.first(), Some(b'+' | b'-')) {
            self.advance(1);
        }
        (self.digits() > 0).then_some(())?;
        if self.eat(b".") {
            self.digits();
            if self.eat(b"E") {
                if matches!(self.rest.first(), Some(b'+' | b'-')) {
                    self.advance(1);
                }
                (self.digits() > 0).then_some(())?;
            }
        }
        Some(())
    }

    fn arguments(&mut self, depth: usize) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.expect(b"(")?;
        self.skip()?;
        if self.eat(b")") {
            return Some(());
        }
        loop {
            self.skip()?;
            match self.rest.first()? {
                b'#' => {
                    let id = self.id()?;
                    self.referenced.insert(id);
                    (self.referenced.len() <= MAX_IDS).then_some(())?;
                }
                b'$' | b'*' => self.advance(1),
                b'\'' => {
                    self.string()?;
                }
                b'(' => self.arguments(depth + 1)?,
                b'A'..=b'Z' => {
                    self.word()?;
                    self.arguments(depth + 1)?;
                }
                b'.' => {
                    self.advance(1);
                    self.word()?;
                    self.expect(b".")?;
                }
                b'"' => {
                    self.advance(1);
                    matches!(self.rest.first(), Some(b'0'..=b'3')).then_some(())?;
                    let size = self
                        .rest
                        .iter()
                        .take_while(|c| c.is_ascii_hexdigit())
                        .count();
                    self.advance(size);
                    self.eat(b"\"").then_some(())?;
                }
                _ => self.number()?,
            }
            self.skip()?;
            if self.eat(b")") {
                return Some(());
            }
            self.expect(b",")?;
        }
    }

    fn entity(&mut self) -> Option<()> {
        let id = self.id()?;
        (self.declared.len() < MAX_IDS && self.declared.insert(id)).then_some(())?;
        self.expect(b"=")?;
        self.skip()?;
        let complex = self.eat(b"(");
        loop {
            self.word()?;
            self.arguments(0)?;
            self.skip()?;
            if !complex || self.eat(b")") {
                break;
            }
        }
        self.expect(b";")
    }
}

pub(super) fn validate(bytes: &[u8]) -> Option<Value> {
    if bytes
        .iter()
        .any(|b| (*b < 32 && !b.is_ascii_whitespace()) || *b == 127)
    {
        return None;
    }
    let mut r = Reader {
        rest: bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes),
        declared: HashSet::new(),
        referenced: HashSet::new(),
    };
    r.header()?;
    r.skip()?;
    while r.rest.starts_with(b"#") {
        r.entity()?;
        r.skip()?;
    }
    r.expect(b"ENDSEC")?;
    r.expect(b";")?;
    r.expect(b"END-ISO-10303-21")?;
    r.expect(b";")?;
    r.skip()?;
    if !r.rest.is_empty() || r.declared.is_empty() || !r.referenced.is_subset(&r.declared) {
        return None;
    }
    Some(
        json!({"kind":"step_part21","mode_requested":"Outfit","elements_requested":["Component Model"],
        "auto_generate_models_requested":false,"header_sections_checked":true,"entity_records":r.declared.len(),
        "entity_references_resolved":true,"component_coverage_verified":false,"model_transforms_verified":false}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('sample; ENDSEC;'),'2;1');\n\
        FILE_NAME('assembly','',(''),(''),'','','');\nFILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));\nENDSEC;\nDATA;\n";
    const END: &str = "ENDSEC;\nEND-ISO-10303-21;";

    #[test]
    fn checks_simple_and_complex_entities_without_inferring_components() {
        let rows = "#1=ORIENTED_EDGE('don''t count #94;',*,*,#3,.T.);\n\
            #2=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));\n\
            /* #1=IGNORED(); */ #3=CARTESIAN_POINT('',(0.,1.25E-1,-2.));\n";
        let result = validate(format!("{HEADER}{rows}{END}").as_bytes()).unwrap();
        assert_eq!(result["entity_records"], 3);
        assert_eq!(result["component_coverage_verified"], false);
    }

    #[test]
    fn rejects_empty_malformed_or_unresolved_data() {
        for rows in [
            "",
            "/* #1=FAKE(); */",
            "#1=T('ENDSEC;);",
            "#1=T();#1=U();",
            "#1=T(#9);",
            "#1=T(1,,2);",
            "#1=T(1.E-);",
            "#1=();",
            "#1=T();garbage;",
        ] {
            assert!(
                validate(format!("{HEADER}{rows}{END}").as_bytes()).is_none(),
                "{rows}"
            );
        }
        let sample = format!("{HEADER}#1=T();{END}");
        for malformed in [
            sample.replace("HEADER;", ""),
            sample.replace("FILE_SCHEMA", "WRONG"),
            sample.replace("CONFIG_CONTROL_DESIGN", "  "),
            sample.replace("END-ISO-10303-21;", ""),
            format!("{sample}trailing"),
        ] {
            assert!(validate(malformed.as_bytes()).is_none());
        }
    }
}
