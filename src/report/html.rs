//! Static markup only. Dynamic values occur in escaped text nodes.
use serde_json::Value;
use std::io::{self, Write};

fn show(value: &Value) -> String {
    match value {
        Value::Number(x) => x.to_string(),
        Value::String(s) if !s.trim().is_empty() => s
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&#39;"),
        _ => "—".to_owned(),
    }
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn table(out: &mut impl Write, title: &str, headers: &[&str]) -> io::Result<()> {
    write!(
        out,
        r#"<div class="scroll" tabindex="0" role="region" aria-label="{title}"><table><thead><tr>"#
    )?;
    for header in headers {
        write!(out, r#"<th scope="col">{header}</th>"#)?;
    }
    write!(out, "</tr></thead><tbody>")
}
const END: &str = "</tbody></table></div>";

fn expectations(out: &mut impl Write, checks: &[Value]) -> io::Result<()> {
    if checks.is_empty() {
        return write!(out, "<p>未提供预期清单，本次不进行用量或规格对照。</p>");
    }
    write!(
        out,
        "<p>按料号精确对照。下表各列均先列预期，再列网表观测值。出现多组时请按下方 BOM 明细核对。</p>"
    )?;
    table(
        out,
        "预期清单",
        &["供应商料号", "用量", "厂商型号", "封装", "观测结果"],
    )?;
    for c in checks {
        let status = match c["status"].as_str() {
            Some("different") => r#"<span class="warn">存在差异</span>"#,
            Some("not_observed") => r#"<span class="warn">未见明确加入</span>"#,
            Some("observed_equal") => "观测值一致",
            _ => r#"<span class="warn">资料不足</span>"#,
        };
        write!(
            out,
            "<tr><td>{}<small>BOM 分组 {}</small></td>",
            show(&c["supplier_part"]),
            show(&c["bom_groups"])
        )?;
        for (expected, actual, check) in [
            ("quantity", "observed_quantity", "quantity_check"),
            (
                "manufacturer_part",
                "observed_manufacturer_part",
                "manufacturer_part_check",
            ),
            ("footprint", "observed_footprint", "footprint_check"),
        ] {
            let note = match c[check].as_str() {
                Some("not_requested") => "未指定",
                Some("different") => "有差异",
                Some("unresolved") => "待核对",
                Some("not_observed") => "未见加入",
                _ => "观测一致",
            };
            write!(
                out,
                "<td>{} → {}<small>{note}</small></td>",
                show(&c[expected]),
                show(&c[actual])
            )?;
        }
        write!(
            out,
            "<td>{status}<small>排除 {} · 标志不明 {}</small></td></tr>",
            show(&c["excluded"]),
            show(&c["unknown_bom_flags"])
        )?;
    }
    out.write_all(END.as_bytes())
}

fn materials(out: &mut impl Write, groups: &[Value]) -> io::Result<()> {
    if groups.is_empty() {
        return write!(out, "<p>网表中没有明确加入 BOM 的记录。</p>");
    }
    table(
        out,
        "物料明细",
        &[
            "料号 / 供应商",
            "型号 / 厂商",
            "封装",
            "用量",
            "位号 / 网表标识",
        ],
    )?;
    for g in groups {
        let m = &g["material"];
        let note = if g["listed"] == false {
            "<small>未列入预期清单</small>"
        } else if m["ungrouped_id"].is_string() {
            "<small>标识不足，单独列出</small>"
        } else {
            ""
        };
        write!(
            out,
            "<tr><td>{}<small>{}</small>{note}</td><td>{}<small>{}</small></td><td>{}</td><td>{}</td><td>",
            show(&m["supplier_part"]),
            show(&m["supplier"]),
            show(&m["manufacturer_part"]),
            show(&m["manufacturer"]),
            show(&m["footprint"]),
            show(&g["quantity"])
        )?;
        for c in list(&g["components"]) {
            write!(
                out,
                "<div>{}<small>{}</small></div>",
                show(&c["designator"]),
                show(&c["id"])
            )?;
        }
        write!(out, "</td></tr>")?;
    }
    out.write_all(END.as_bytes())
}

fn finding(f: &Value) -> (&'static str, String) {
    let component = || format!("{} · {}", show(&f["designator"]), show(&f["id"]));
    match f["issue"].as_str() {
        Some("empty_designator") => ("位号为空", show(&f["id"])),
        Some("repeated_designator") => (
            "位号重复",
            format!(
                "{} · {}",
                show(&f["designator"]),
                list(&f["ids"])
                    .iter()
                    .map(show)
                    .collect::<Vec<_>>()
                    .join("、")
            ),
        ),
        Some("missing_supplier_part") => ("未注明供应商料号", component()),
        Some("missing_manufacturer_part") => ("未注明厂商型号", component()),
        Some("unknown_bom_flag") => (
            "加入 BOM 标志不明",
            format!("{} · 料号 {}", component(), show(&f["supplier_part"])),
        ),
        Some("missing_pin_map") => ("引脚资料不可用", component()),
        Some("pin_without_net" | "pin_net_unknown") => {
            let title = if f["issue"] == "pin_without_net" {
                "引脚网名为空"
            } else {
                "未读到引脚网名"
            };
            let pins = list(&f["pins"])
                .iter()
                .map(|p| format!("{}（{}）", show(&p["number"]), show(&p["entry"])))
                .collect::<Vec<_>>()
                .join("、");
            (
                title,
                format!("{} · 引脚编号（记录键） {pins}", component()),
            )
        }
        Some("single_pin_net") => ("仅观察到一个引脚的网络", show(&f["net"])),
        Some("incomplete_variants") => ("同料号的分组资料不全", show(&f["supplier_part"])),
        Some("supplier_part_conflict") => {
            let fields = list(&f["fields"])
                .iter()
                .map(|v| match v.as_str() {
                    Some("supplier") => "供应商",
                    Some("manufacturer") => "厂商",
                    Some("manufacturer_part") => "型号",
                    _ => "封装",
                })
                .collect::<Vec<_>>()
                .join("、");
            (
                "同料号资料冲突",
                format!("{} · {fields} 不同", show(&f["supplier_part"])),
            )
        }
        _ => ("待核对", component()),
    }
}

pub(super) fn render(out: &mut impl Write, report: &Value) -> io::Result<()> {
    let s = &report["summary"];
    let source = &report["source"];
    write!(
        out,
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>原理图用料核对</title><style>{}</style></head><body><main>"#,
        include_str!("style.css")
    )?;
    write!(
        out,
        r#"<header><h1>原理图用料核对</h1><p><b>{}</b> · 活动页 {} · {}</p></header><dl class="stats">"#,
        show(&source["project"]),
        show(&source["active_page_name"]),
        show(&source["finished_at"])
    )?;
    for (name, key) in [
        ("网表器件", "components"),
        ("加入 BOM", "bom_parts"),
        ("物料分组", "bom_groups"),
        ("排除", "excluded"),
        ("标志不明", "unknown_bom_flags"),
        ("待核对记录", "review_items"),
    ] {
        write!(out, "<div><dt>{name}</dt><dd>{}</dd></div>", show(&s[key]))?;
    }
    write!(out, r#"</dl><div class="notice"><ul>"#)?;
    for note in list(&report["notes"]) {
        write!(out, "<li>{}</li>", show(note))?;
    }
    write!(out, "</ul></div><h2><span>01</span>预期清单对照</h2>")?;
    expectations(out, list(&report["expectations"]))?;
    write!(out, "<h2><span>02</span>物料明细</h2>")?;
    materials(out, list(&report["bom"]))?;
    write!(
        out,
        "<h2><span>03</span>设计观察</h2><p>位号为空 {} 条 · 重复位号 {} 个 · 料号冲突 {} 个 · 已见引脚 {} 个 · 有名称的网络 {} 个</p>",
        show(&s["missing_designators"]),
        show(&s["repeated_designators"]),
        show(&s["supplier_part_conflicts"]),
        show(&s["pins"]),
        show(&s["nets"])
    )?;
    let findings = list(&report["findings"]);
    if findings.is_empty() {
        write!(out, "<p>本次可见记录中未发现所检查的情形。</p>")?;
    } else {
        table(out, "设计观察", &["观察项", "位号、网表标识或相关记录"])?;
        for f in findings {
            let (title, detail) = finding(f);
            write!(out, "<tr><td>{title}</td><td>{detail}</td></tr>")?;
        }
        out.write_all(END.as_bytes())?;
    }
    write!(
        out,
        r#"<h2><span>04</span>来源与时间</h2><dl class="source">"#
    )?;
    for (name, key) in [
        ("工程标识", "project_id"),
        ("原理图标识", "schematic_id"),
        ("活动图页标识", "active_page_id"),
        ("所在原理图的图页数", "context_pages"),
        ("客户端版本", "editor_version"),
        ("原生接口", "method"),
        ("网表版本", "netlist_version"),
        ("开始时间", "started_at"),
        ("结束时间", "finished_at"),
        ("网表 SHA-256", "netlist_sha256"),
    ] {
        write!(out, "<dt>{name}</dt><dd>{}</dd>", show(&source[key]))?;
    }
    write!(
        out,
        "</dl><aside>破折号表示值为空、不适用或无法确认。网表摘要针对本次原生返回的字节，未另存原始网表。</aside></main></body></html>"
    )
}
