use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::catalog::Problem;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
pub struct Paging {
    /// Number of matching rows to skip.
    #[serde(default)]
    pub offset: u32,
    /// Maximum number of rows (1 to 100).
    #[serde(default = "default_limit")]
    #[schemars(range(min = 1, max = 100))]
    pub limit: u32,
}
fn default_limit() -> u32 {
    20
}

impl Paging {
    pub fn check(&self) -> Result<(), Problem> {
        if !(1..=100).contains(&self.limit) {
            return Err(Problem {
                code: "invalid_args",
                message: "limit must be from 1 to 100.",
            });
        }
        Ok(())
    }
    pub fn rows<T: Serialize>(&self, items: &[T]) -> Value {
        let start = (self.offset as usize).min(items.len());
        let end = (start + self.limit as usize).min(items.len());
        json!({"total":items.len(),"offset":self.offset,"items":&items[start..end],
            "next_offset":(end<items.len()).then_some(end)})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn end_and_large_offsets_are_empty_not_wrapped() {
        let page = Paging {
            offset: u32::MAX,
            limit: 1,
        };
        assert_eq!(page.rows(&[1, 2])["items"], json!([]));
        assert!(page.rows(&[1, 2])["next_offset"].is_null());
        let first = Paging {
            offset: 0,
            limit: 2,
        };
        assert_eq!(first.rows(&[1, 2, 3])["next_offset"], 2);
        assert!(
            Paging {
                offset: 0,
                limit: 101
            }
            .check()
            .is_err()
        );
    }
}
