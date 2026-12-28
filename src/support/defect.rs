//! An in-memory draft built solely from the eight form fields and build constants.
use std::io::Read;

use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

use super::{BODY_LIMIT, Problem, fresh_id, hex, matching_bytes, payload, review, submit};

// The input can contain escaped Unicode and harmless JSON whitespace. The
// report's byte budgets apply to compact, validated UTF-8, including metadata.
const INPUT_LIMIT: usize = 8 * 1024;
const DATA_LIMIT: usize = 1500;
const BAD_FORM: Problem = Problem {
    code: "invalid_defect",
    message: "Check the eight defect fields, title, actual result, text lengths, version and related report ID.",
};
const SENSITIVE: Problem = Problem {
    code: "defect_sensitive",
    message: "Replace private paths, credentials, keys and pairing codes with placeholders before review.",
};
const TOO_LARGE: Problem = Problem {
    code: "defect_too_large",
    message: "Shorten the report. Compact report data including build information must fit in 1500 UTF-8 bytes.",
};

// Never read an environment variable, file, crash journal, endpoint or editor
// state here. A defect must not trigger an automatic environment probe.
pub(crate) struct Defect(Value);

impl Defect {
    pub(super) fn stdin() -> Result<Self, Problem> {
        let mut bytes = Vec::new();
        std::io::stdin()
            .lock()
            .take(INPUT_LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| BAD_FORM)?;
        Self::parse(&bytes)
    }

    fn parse(bytes: &[u8]) -> Result<Self, Problem> {
        if bytes.len() > INPUT_LIMIT {
            return Err(TOO_LARGE);
        }
        Self::new(crate::json_input::parse(bytes).ok_or(BAD_FORM)?)
    }

    pub(crate) fn new(mut form: Value) -> Result<Self, Problem> {
        // Exact keys and strings only. Do not accept prebuilt report bodies or
        // optional fields for caller-chosen identity, transport or consent.
        const FIELDS: [(&str, usize); 8] = [
            ("channel", 7),
            ("module", 11),
            ("title", 80),
            ("steps", 480),
            ("expected", 240),
            ("actual", 480),
            ("client_version", 23),
            ("related", 32),
        ];
        let fields = form
            .as_object_mut()
            .filter(|m| m.len() == FIELDS.len())
            .ok_or(BAD_FORM)?;
        for (key, limit) in FIELDS {
            let Some(Value::String(text)) = fields.get_mut(key) else {
                return Err(BAD_FORM);
            };
            let normalized = text.replace("\r\n", "\n");
            if normalized.chars().any(forbidden) {
                return Err(BAD_FORM);
            }
            let s = normalized.trim();
            if s.chars().count() > limit {
                return Err(BAD_FORM);
            }
            match key {
                "channel" if !matches!(s, "cli" | "plugin" | "file" | "general") => {
                    return Err(BAD_FORM);
                }
                "module"
                    if !matches!(
                        s,
                        "main"
                            | "terminal"
                            | "mcp"
                            | "console"
                            | "catalog"
                            | "editor"
                            | "schematic"
                            | "pcb"
                            | "project"
                            | "parts"
                            | "file"
                            | "state"
                            | "diagnostics"
                            | "other"
                    ) =>
                {
                    return Err(BAD_FORM);
                }
                "title" | "actual" if s.is_empty() => return Err(BAD_FORM),
                "client_version" if !s.is_empty() && !version(s) => return Err(BAD_FORM),
                "related" if !s.is_empty() && !hex::<32>(s) => return Err(BAD_FORM),
                "title" | "steps" | "expected" | "actual" if sensitive(s) => return Err(SENSITIVE),
                _ => {}
            }
            *text = s.to_owned();
        }

        fields.insert("version".into(), json!(crate::VERSION));
        fields.insert(
            "revision".into(),
            json!(crate::build_info::source_revision()),
        );
        fields.insert(
            "os".into(),
            json!(match std::env::consts::OS {
                os @ ("windows" | "linux" | "macos") => os,
                _ => "other",
            }),
        );
        fields.insert(
            "arch".into(),
            json!(match std::env::consts::ARCH {
                arch @ ("x86" | "x86_64" | "aarch64") => arch,
                _ => "other",
            }),
        );
        if form.to_string().len() > DATA_LIMIT {
            return Err(TOO_LARGE);
        }
        Ok(Self(form))
    }

    pub(crate) fn preview(&self) -> Result<Value, Problem> {
        let id = fresh_id()?;
        let body = payload("defect", &id, &self.0);
        if body.to_string().len() > BODY_LIMIT {
            return Err(TOO_LARGE);
        }
        Ok(review("defect", &id, body))
    }

    fn checked(&self, id: &str, sha: &str) -> Result<Vec<u8>, Problem> {
        if !hex::<32>(id) || !hex::<64>(sha) {
            return Err(super::INVALID);
        }
        matching_bytes("defect", id, sha, std::slice::from_ref(&self.0))
    }

    pub(crate) fn send(&self, id: &str, sha: &str) -> Result<Value, Problem> {
        submit(id, self.checked(id, sha)?)
    }
}

fn version(s: &str) -> bool {
    let mut parts = s.split('.');
    (3..=4).contains(&parts.clone().count())
        && parts.all(|part| part.parse::<u16>().is_ok_and(|n| n.to_string() == part))
}

fn forbidden(c: char) -> bool {
    (c.is_control() && !matches!(c, '\n' | '\t'))
        || matches!(c as u32,
        0x00ad|0x061c|0x180e|0x200b..=0x200f|0x2028..=0x202e|0x2060..=0x206f
        |0xfdd0..=0xfdef|0xfeff|0xfff9..=0xfffb)
        || (c as u32 & 0xffff) >= 0xfffe
}

// This is a guard against obvious accidental disclosure, not a substitute for
// reviewing the final JSON. Normalize for matching only, never for submission.
fn sensitive(original: &str) -> bool {
    let text = original.nfkc().collect::<String>().to_ascii_lowercase();
    let bytes = text.as_bytes();
    if text.contains(r"\\")
        || [
            "/users/",
            "/home/",
            "/root/",
            "/mnt/",
            "/documents and settings/",
        ]
        .iter()
        .any(|&s| text.contains(s))
        || bytes.windows(3).enumerate().any(|(i, w)| {
            w[0].is_ascii_lowercase()
                && w[1] == b':'
                && matches!(w[2], b'/' | b'\\')
                && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
        })
        || (text.contains("-----begin") && text.contains("private key"))
        || bytes.windows(34).any(|w| {
            w[0].is_ascii_digit() && w[1] == b'-' && w[2..].iter().all(u8::is_ascii_hexdigit)
        })
        || text.match_indices("bearer").any(|(i, _)| {
            let tail = &text[i + 6..];
            tail.starts_with(char::is_whitespace) && !tail.trim().is_empty()
        })
    {
        return true;
    }
    const LABELS: &[&str] = &[
        "authorization",
        "cookie",
        "token",
        "secret",
        "password",
        "passwd",
        "apikey",
        "api_key",
        "api-key",
        "api key",
        "privatekey",
        "private_key",
        "private-key",
        "private key",
        "paircode",
        "pair_code",
        "pair-code",
        "pair code",
        "配对码",
        "密钥",
        "令牌",
        "密码",
    ];
    for &key in LABELS {
        if text.match_indices(key).any(|(i, _)| {
            let tail = text[i + key.len()..]
                .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '\'' | '"'));
            tail.starts_with([':', '='])
                || (key == "配对码" && tail.as_bytes().first().is_some_and(u8::is_ascii_digit))
        }) {
            return true;
        }
    }
    ["sk-", "ghp_", "github_pat_", "xoxb-"]
        .iter()
        .any(|&prefix| {
            text.match_indices(prefix).any(|(i, _)| {
                bytes[i + prefix.len()..].get(..8).is_some_and(|v| {
                    v.iter()
                        .all(|&c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                })
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> Value {
        json!({"channel":"plugin","module":"diagnostics","title":"  选择图纸 ",
            "steps":"选择名称\r\n\t打开", "expected":"","actual":" 缺少图纸 ",
            "related":"", "client_version":"3.2.1.0"})
    }

    fn rejects(value: Value, error: Problem) {
        assert!(matches!(Defect::new(value),Err(e) if e==error));
    }

    #[test]
    fn draft_is_exactly_the_normalized_fields_and_build_metadata() {
        let draft = Defect::parse(input().to_string().as_bytes()).unwrap();
        let v = draft.preview().unwrap();
        let id = v["report_id"].as_str().unwrap();
        let digest = v["sha256"].as_str().unwrap();
        assert_eq!(v["target"], "defect");
        assert!(hex::<32>(id));
        assert_ne!(draft.preview().unwrap()["report_id"], id);
        let body = &v["payload"];
        let data = &body["data"];
        assert_eq!(data.as_object().unwrap().len(), 12);
        assert_eq!(data["version"], crate::VERSION);
        assert_eq!(data["revision"], crate::build_info::source_revision());
        assert_eq!(data["title"], "选择图纸");
        assert_eq!(data["steps"], "选择名称\n\t打开");
        assert_eq!(data["actual"], "缺少图纸");
        assert_eq!(
            body,
            &json!({"schema":1,"report_id":id,"consent":"once","kind":"defect","data":data})
        );
        assert_eq!(
            draft.checked(id, digest).unwrap(),
            body.to_string().into_bytes()
        );
        let mut changed = input();
        changed["actual"] = json!("Another issue");
        assert_eq!(
            Defect::new(changed).unwrap().checked(id, digest),
            Err(super::super::CHANGED)
        );
        let key = json!({"target":"defect","report_id":id,"sha256":digest});
        assert!(super::super::resume(key.to_string().as_bytes()).is_err());
    }

    #[test]
    fn no_implicit_fields_or_private_text_reach_the_envelope() {
        let mut missing = input();
        missing.as_object_mut().unwrap().remove("steps");
        rejects(missing, BAD_FORM);
        let duplicate = input()
            .to_string()
            .replacen('{', r#"{"tit\u006ce":"x","#, 1);
        assert!(Defect::parse(duplicate.as_bytes()).is_err());
        for (key, value) in [
            ("revision", "unknown"),
            ("consent", "once"),
            ("title", "\t \n"),
            ("steps", "\u{2067}ab"),
            ("actual", ""),
            ("actual", "actual\0name"),
            ("channel", "local"),
            ("module", "arbitrary"),
            ("related", "abc"),
            ("client_version", "03.0.1"),
            ("client_version", "3.0.65536"),
        ] {
            let mut form = input();
            form[key] = json!(value);
            rejects(form, BAD_FORM);
        }
        for value in [
            "-----BEGIN TEST PRIVATE KEY-----",
            "Authorization: example",
            "Bearer example",
            "api_key=test",
            "配对码：123",
            "密钥 = example",
            "51234-0123456789abcdef0123456789abcdef",
            "Cookie: example",
            r"窗口 D:\private\page",
            r"\\host\folder",
            "/home/person/",
            "/Users/person/",
        ] {
            let mut form = input();
            form["actual"] = json!(value);
            rejects(form, SENSITIVE);
        }
    }

    #[test]
    fn counts_characters_separately_from_the_utf8_budget() {
        let mut value = input();
        value["title"] = json!("图".repeat(80));
        value["related"] = json!("a".repeat(32));
        value["client_version"] = json!("0.0.0");
        assert!(Defect::new(value.clone()).is_ok());
        value["steps"] = json!("图".repeat(480));
        rejects(value.clone(), TOO_LARGE);
        value["title"] = json!("图".repeat(81));
        rejects(value, BAD_FORM);
    }
}
