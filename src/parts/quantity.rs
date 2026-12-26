//! Exact comparisons for a small set of explicitly labelled scalar/range specs.
//! Unsupported units, tolerances, formulas and unrepresentable values stay unknown.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Range {
    pub unit: &'static str,
    pub low: i128,
    pub high: i128,
}

// Fixed decimal scale keeps 0.1 uF and 100 nF equal at inclusive boundaries.
const SCALE: u32 = 18;

fn unit(s: &str) -> Option<(&'static str, u32, i128)> {
    match s {
        "℃" | "°C" => return Some(("°C", SCALE, 1)),
        "%" => return Some(("%", SCALE, 1)),
        "°" => return Some(("°", SCALE, 1)),
        "mil" => return Some(("m", SCALE - 7, 254)),
        "cm" => return Some(("m", SCALE - 2, 1)),
        _ => {}
    }
    for suffix in [
        "V", "A", "W", "Hz", "F", "H", "Ω", "Ω", "Ohm", "ohm", "s", "m",
    ] {
        let Some(prefix) = s.strip_suffix(suffix) else {
            continue;
        };
        let power = match prefix {
            "f" => SCALE - 15,
            "p" => SCALE - 12,
            "n" => SCALE - 9,
            "u" | "μ" | "µ" => SCALE - 6,
            "m" => SCALE - 3,
            "" => SCALE,
            "k" | "K" => SCALE + 3,
            "M" => SCALE + 6,
            "G" => SCALE + 9,
            _ => return None,
        };
        let name = match suffix {
            "Ohm" | "ohm" | "Ω" => "Ω",
            _ => suffix,
        };
        return Some((name, power, 1));
    }
    None
}

fn scalar<'a>(s: &'a str, default_unit: &'a str) -> Option<(i128, &'static str, &'a str)> {
    let s = s.trim();
    let magnitude = s.strip_prefix(['+', '-']).unwrap_or(s);
    let end = magnitude
        .find(|c: char| !c.is_ascii_digit() && c != '.')
        .unwrap_or(magnitude.len());
    let (number, tail) = magnitude.split_at(end);
    let suffix = if tail.is_empty() {
        default_unit
    } else {
        tail.trim()
    };
    let (name, power, factor) = unit(suffix)?;
    let (whole, fraction) = number.split_once('.').unwrap_or((number, ""));
    if whole.is_empty() && fraction.is_empty() || fraction.contains('.') {
        return None;
    }
    let fraction = fraction.trim_end_matches('0');
    let exponent = power.checked_sub(fraction.len().try_into().ok()?)?;
    let digits = format!("{whole}{fraction}");
    let value = if digits.is_empty() {
        0
    } else {
        digits.parse::<i128>().ok()?
    };
    let ticks = value
        .checked_mul(factor)?
        .checked_mul(10i128.checked_pow(exponent)?)?;
    Some((
        if s.starts_with('-') { -ticks } else { ticks },
        name,
        suffix,
    ))
}

pub(super) fn parse(s: &str) -> Option<Range> {
    if s.len() > 512 || s.contains("...") {
        return None;
    }
    let pair = s.split_once("..").or_else(|| s.split_once(['~', '～']));
    let (low, high, unit) = if let Some((left, right)) = pair {
        let (high, b, suffix) = scalar(right, "")?;
        let (low, a, _) = scalar(left, suffix)?;
        if a != b || low > high {
            return None;
        }
        (low, high, a)
    } else {
        let (n, a, _) = scalar(s, "")?;
        (n, n, a)
    };
    Some(Range { unit, low, high })
}

pub(super) fn decimal(ticks: i128) -> String {
    let scale = 10u128.pow(SCALE);
    let sign = if ticks < 0 { "-" } else { "" };
    let magnitude = ticks.unsigned_abs();
    let whole = magnitude / scale;
    let fraction = magnitude % scale;
    if fraction == 0 {
        return format!("{sign}{whole}");
    }
    format!("{sign}{whole}.{fraction:018}")
        .trim_end_matches('0')
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_units_survive_ranges_and_prefixes() {
        for (left, right) in [
            ("0.1 µF", "100nF"),
            ("47pF", "0.000047μF"),
            ("0.47Ω", "470mOhm"),
            ("1kΩ", "1000ohm"),
            ("100mil", "2.54 mm"),
            ("1.5GHz", "1500MHz"),
            ("-40~+85℃", "-40°C..85°C"),
            ("500mV～1V", "0.5..1 V"),
        ] {
            assert_eq!(parse(left).unwrap(), parse(right).unwrap());
        }
        assert_ne!(parse("10mΩ"), parse("10MΩ"));
        assert_eq!(decimal(parse("-0.125mA").unwrap().low), "-0.000125");
        assert_eq!(decimal(parse(".5nF").unwrap().high), "0.0000000005");
    }

    #[test]
    fn do_not_guess_dimensions_precision_or_tolerance() {
        for s in [
            "1",
            "5V±10%",
            "1e6Ω",
            "a1V",
            "1..2",
            "3..2V",
            "1Hz..5V",
            "1V~2V~3V",
            "3.3V/5V",
            "1.2.3A",
            "NaNA",
            "1...2V",
            "-.V",
            "0.0001fF",
            "9999999999999999999999999999999999999999GHz",
        ] {
            assert_eq!(parse(s), None, "{s}");
        }
    }
}
