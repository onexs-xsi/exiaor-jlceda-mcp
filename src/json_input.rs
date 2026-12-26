//! Decode raw JSON with unique keys, before a map can hide repeated fields.
use serde::{
    Deserialize, Deserializer,
    de::{self, MapAccess, SeqAccess, Visitor},
};
use serde_json::{Map, Value};
use std::fmt;

// Byte limits for a one-shot terminal input or the complete console message.
// Writes must fit a preview's normalized request (including empty page lists)
// plus its plan ID. The independent stdio MCP transport keeps its own framing.
pub(crate) const READ_LIMIT: usize = 1024 * 1024;
pub(crate) const WRITE_LIMIT: usize = 1280 * 1024;

pub(crate) struct Unique(pub(crate) Value);

impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(Decode).map(Unique)
    }
}

struct Decode;
impl<'de> Visitor<'de> for Decode {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON value with unique keys")
    }
    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Value, M::Error> {
        let mut fields = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if fields.contains_key(&key) {
                return Err(de::Error::custom("duplicate object key"));
            }
            fields.insert(key, map.next_value::<Unique>()?.0);
        }
        Ok(Value::Object(fields))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut items = Vec::new();
        while let Some(Unique(value)) = seq.next_element()? {
            items.push(value)
        }
        Ok(Value::Array(items))
    }
    fn visit_bool<E>(self, x: bool) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_i64<E>(self, x: i64) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_u64<E>(self, x: u64) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_f64<E: de::Error>(self, x: f64) -> Result<Value, E> {
        serde_json::Number::from_f64(x)
            .map(Value::Number)
            .ok_or_else(|| de::Error::custom("non-finite number"))
    }
    fn visit_str<E>(self, x: &str) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
}

pub(crate) fn parse(bytes: &[u8]) -> Option<Value> {
    let value = serde_json::from_slice::<Unique>(bytes).ok()?.0;
    value.is_object().then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unrelated_maps_can_reuse_keys_and_values_keep_their_types() {
        let text=r#"{"items":[{"x":-1,"y":1.25,"z":null},{"x":0,"y":1e3,"z":true}],"v":"信号","n":18446744073709551615}"#.as_bytes();
        assert_eq!(parse(text), Some(serde_json::from_slice(text).unwrap()));
    }
}
