"""Generate Windows x86_64-pc-windows-msvc notices, offline (Python 3.11+).

Usage: python -B packaging/notices.py BUILD.ndjson OUTPUT_DIR
Capture Cargo stdout for exactly one frozen build using --message-format=json.
Keep its registry sources available. The application build directory may be gone.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import tomllib


ROOT = Path(__file__).resolve().parents[1]
LEGAL = Path(__file__).with_name("licenses")
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
NOTICES = "THIRD-PARTY-NOTICES.txt"
INVENTORY = "THIRD-PARTY-COMPONENTS.json"

# The three Rust crates inherit the workspace license but ship without its text.
# Match each published revision before using the reviewed upstream supplement.
BINDINGS = {
    "webview2-com": ("0.39.1", "edc2caf886175ccaebe86078c9cfe1ae2a187328"),
    "webview2-com-macros": ("0.8.1", "dffa41a8a46d3f5565eefbff2de57d38d399f158"),
    "webview2-com-sys": ("0.39.1", "edc2caf886175ccaebe86078c9cfe1ae2a187328"),
}
SDK = "1.0.3800.47"
# SHA-256 of LF-normalized license text without outer or trailing whitespace.
MIT_HASH = "008f1b11c6d18763126e46b92fe95de75dc318df884a0aaa795a54ea53ad7aa7"
SDK_HASH = "2b39e78c5ea2ac66e1351236372b7d676ceca22b432fd9275f10b77f64abc3ef"
STATIC_HASH = "89c6b872783b8f6c3cedbff618adb42082d455c615453ae10cfc753f1e8f25d8"

# Exact, reviewed comment blocks shipped inside the crate, outside LICENSE*.
# Keep original attribution wording. Never include implementation code.
EMBEDDED = {
    "futures-channel": ("0.3.34", "src/mpsc/queue.rs", 1, 26,
                        "Dmitry Vyukov", "policies, either expressed or implied", "BSD-2-Clause"),
    "ident_case": ("1.0.1", "src/lib.rs", 17, 23,
                   "Copyright 2017 Serde Developers", "according to those terms", "MIT OR Apache-2.0"),
    "schemars": ("1.2.3", "src/_private/regex_syntax.rs", 3, 30,
                 "Copied from regex_syntax", "DEALINGS IN THE SOFTWARE", "MIT"),
    "tao": ("0.38.0", "src/keyboard.rs", 1, 74,
            "UI Events", "END OF W3C SHORT NOTICE", "W3C Software and Document"),
}

# License choices used for this lock set. Cargo's old slash notation means OR.
# Keep *all* accompanying texts, even when only one alternative is needed.
TERMS = {
    "MIT": ("permission is hereby granted", "the software is provided"),
    "CC0-1.0": ("cc0 1.0 universal", "waiver", "fallback"),
    "Apache-2.0": ("apache license", "version 2.0, january 2004", "end of terms and conditions"),
    "Unicode-3.0": ("unicode license v3", "copyright and permission notice"),
}
MATERIAL = re.compile(r"(?:licen[cs]e|copyright|notice|copying|unlicense|third[-_]?party|patents?)(?:[-.].+)?", re.I)
PRIVATE = re.compile(r"""(?im)(?:^|[\s"'(])(?:[a-z]:[/\\]|\\\\|/(?:users|home|root|tmp|mnt|work|workspace|var)/)|file://|[\x00-\x08\x0b\x0c\x0e-\x1f]""")


class Invalid(ValueError):
    """A build cannot be attributed from these inputs."""


def require(condition, message):
    if not condition:
        raise Invalid(message)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def text(path):
    require(path.is_file() and not path.is_symlink(), "许可或来源材料缺失")
    value = path.read_text("utf-8-sig").strip()
    require(value and not PRIVATE.search(value), "许可材料为空或含有本地路径、控制字符")
    return value


def select_license(expression):
    """Choose one supported OR alternative. Preserve both sides of audited ANDs."""
    if expression == "Apache-2.0 AND MIT":
        return expression
    if expression == "(MIT OR Apache-2.0) AND Unicode-3.0":
        return "MIT AND Unicode-3.0"
    choices = expression.replace("/", " OR ").split(" OR ")
    # adler2 also offers 0BSD. Select its MIT option and retain all three
    # accompanying texts. Standalone unselected terms still fail below.
    require(set(choices) <= TERMS.keys() | {"Unlicense", "MIT-0", "Zlib", "0BSD"},
            "许可表达式含未经核对的选项")
    for kind in TERMS:
        if kind in choices:
            return kind
    raise Invalid("许可表达式未经核对")


def unique_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "构建日志含重复键")
    return result


def artifacts(raw, app):
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    selected = {}
    finished = False
    binary = None
    for line in raw.decode(encoding).splitlines():
        if not line.strip():
            continue
        require(not finished, "需要一次完整且独立的构建日志")
        item = json.loads(line, object_pairs_hook=unique_object)
        reason = item["reason"]
        if reason == "build-finished":
            require(item["success"] is True, "构建失败")
            finished = True
            continue
        if reason in ("compiler-message", "build-script-executed"):
            continue
        require(reason == "compiler-artifact", "未知的构建消息")
        target = item["target"]
        kinds = set(target["kind"])
        source, _, label = item["package_id"].rpartition("#")
        require(not item.get("profile", {}).get("test"), "请使用正式构建日志，不能混入测试")
        if source.startswith("path+file:"):
            name, version = app
            require(binary is None and label in (version, f"{name}@{version}")
                    and kinds == {"bin"} and target["name"] == name and item["executable"],
                    "首方构建身份不符或包含未审核的本地包")
            binary = {"name": name, "version": version,
                      "desktop": "desktop" in item["features"],
                      "opt_level": item["profile"]["opt_level"]}
            require(binary["opt_level"] in ("0", "1", "2", "3", "s", "z"), "未知优化级别")
            continue
        require(kinds and kinds <= {"lib", "proc-macro", "custom-build", "rlib"},
                "依赖编译类别未经核对")
        name, _, version = label.partition("@")
        require(source == REGISTRY and re.fullmatch(r"[a-zA-Z0-9_-]+", name)
                and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?", version),
                "需要已锁定的 crates.io 包，其他来源需另行核对")
        manifest = Path(item["manifest_path"])
        require(manifest.is_absolute() and manifest.name == "Cargo.toml"
                and manifest.parent.name == f"{name}-{version}", "依赖清单路径与包标识不符")
        key = (name, version)
        if key not in selected:
            selected[key] = (manifest, set())
        previous, roles = selected[key]
        require(previous == manifest, "同一依赖的清单来源有歧义")
        roles.update(kinds)
    require(finished and binary and selected, "缺少构建成功证据、程序产物或依赖")
    if binary["desktop"]:
        names = {name for name, _ in selected}
        require({"tao", "wry", *BINDINGS} <= names, "桌面构建记录不完整")
    return binary, selected


def embedded(name, version, folder):
    expected, file, start, end, first, last, terms = EMBEDDED[name]
    require(version == expected, f"{name} 需要重新核对内嵌许可位置")
    source = folder / file
    require(not source.is_symlink(), f"{name} 声明来源不允许链接")
    lines = source.read_text("utf-8").splitlines()[start - 1:end]
    require(len(lines) == end - start + 1 and
            all(not s.strip() or s.startswith(("//", "/*", " *")) for s in lines),
            f"{name} 内嵌声明边界已变化")
    block = "\n".join(lines)
    require(first in block and last in block, f"{name} 内嵌声明不完整")
    return f"{file}:{start}-{end} ({terms})", block


def supplement(filename, sha):
    body = text(LEGAL / filename)
    require(digest(body.encode()) == sha, "核实过的官方许可补充文本已变化")
    return body


def materials(name, version, folder, declared):
    files = {
        f.name: text(f) for f in sorted(folder.iterdir())
        if MATERIAL.fullmatch(f.name) and f.is_file()
    }
    if name in BINDINGS:
        revision = json.loads((folder / ".cargo_vcs_info.json").read_text("utf-8"))["git"]["sha1"]
        require((version, revision) == BINDINGS[name] and declared == "MIT",
                "WebView2 Rust 绑定的版本或来源变化，请重新核对许可")
        url = f"https://raw.githubusercontent.com/wravery/webview2-rs/{revision}/LICENSE"
        files[url] = supplement("webview2-rs-MIT.txt", MIT_HASH)
    if name == "dpi":
        require("LICENSE-LIBM-MIT" in files, "dpi 缺少 libm 单独许可")
    if name in ("tao", "wry"):
        require("LICENSE.spdx" in files, f"{name} 缺少署名")
    for kind in select_license(declared).split(" AND "):
        require(any(all(marker in content.lower() for marker in TERMS[kind])
                    for content in files.values()), f"{name} 缺少 {kind} 正文")
    # An embedded third-party MIT notice cannot substitute for the main license.
    if name in EMBEDDED:
        label, value = embedded(name, version, folder)
        files[label] = value
    if name == "tao":
        # The Windows backend credits three upstream GPUI excerpts separately.
        for file, locations in [("util.rs", [452, 461]), ("window.rs", [247])]:
            rel = "src/platform_impl/windows/" + file
            rows = (folder / rel).read_text("utf-8").splitlines()
            for line in locations:
                note = "\n".join(rows[line - 1:line]).strip() + "\n" + rows[line].strip()
                require("GPUI" in note and "https://github.com/zed-industries/zed/" in note,
                        "tao 窗口来源声明已变化")
                files[f"{rel}:{line}-{line + 1} (Apache-2.0)"] = note
    if name == "crossbeam-channel":
        # Its supplemental terms refer to particular test/example files.
        # Retain that distinction and the credit accompanying matching.go.
        about = (folder / "README.md").read_text("utf-8")
        _, sep, notice = about.partition("#### Third party software")
        require(sep and "Stefan Nilsson" in notice and "LICENSE-THIRD-PARTY" in files,
                "crossbeam-channel 第三方归属需重新核对")
        files["README.md (examples and tests)"] = notice.strip()
    return files


def loader(folder):
    lib = folder / "x64" / "WebView2LoaderStatic.lib"
    require(lib.is_file() and not lib.is_symlink() and digest(lib.read_bytes()) == STATIC_HASH,
            "本机静态加载器与已核对的版本不符")
    source = f"https://www.nuget.org/packages/Microsoft.Web.WebView2/{SDK}"
    return {
        "name": "Microsoft.Web.WebView2", "version": SDK, "source": source,
        "license": "LicenseRef-Microsoft-WebView2-SDK", "artifact": lib.name,
        "sha256": STATIC_HASH, "linkage": "static", "architecture": "x64",
        "via": "webview2-com-sys",
    }, {source + "/License": supplement(f"Microsoft.Web.WebView2-{SDK}.txt", SDK_HASH)}


def generate(raw, root=ROOT):
    project = tomllib.loads((root / "Cargo.toml").read_text("utf-8"))["package"]
    app = project["name"], project["version"]
    lock = tomllib.loads((root / "Cargo.lock").read_text("utf-8"))["package"]
    locked = {(p["name"], p["version"]): p for p in lock}
    require(locked[app].get("source") is None, "主包身份与锁定清单不符")
    application, selected = artifacts(raw, app)
    components, native, texts = [], [], {}

    def register(files):
        refs = {}
        for label, body in files.items():
            code = digest(body.encode("utf-8"))
            refs[label] = code
            texts[code] = body
        return refs

    for (name, version), (manifest, kinds) in sorted(selected.items()):
        p = locked.get((name, version))
        require(p and p.get("source") == REGISTRY and re.fullmatch("[0-9a-f]{64}", p["checksum"]),
                f"{name} 的版本或校验信息与锁文件不符")
        require(not manifest.is_symlink() and not manifest.parent.is_symlink(), "依赖清单不允许链接")
        meta = tomllib.loads(manifest.read_text("utf-8"))["package"]
        require((meta["name"], meta["version"]) == (name, version),
                f"{name} 的包身份与日志不符")
        declared = meta["license"]
        files = materials(name, version, manifest.parent, declared)
        components.append({
            "name": name, "version": version, "license": declared,
            "included_terms": select_license(declared), "kinds": sorted(kinds),
            "source": f"https://crates.io/crates/{name}/{version}",
            "crate_sha256": p["checksum"], "notices": register(files),
        })
        if name == "webview2-com-sys":
            sdk, notices = loader(manifest.parent)
            sdk["notices"] = register(notices)
            native.append(sdk)
    report = {
        "format_version": 1, "target": "x86_64-pc-windows-msvc", "application": application,
        "components": components, "native": native,
        "scope": "本次成功构建日志中的依赖，含构建脚本、过程宏及其依赖。编译记录不代表所有代码都链接进可执行文件。",
    }
    notice = render(report, texts)
    require(not PRIVATE.search(notice + json.dumps(report, ensure_ascii=False)),
            "输出包含本地路径或控制字符")
    return notice, report


def render(report, texts):
    app = report["application"]
    lines = [
        "第三方软件许可与署名", "",
        f"应用程序：{app['name']} {app['version']}  /  {report['target']}",
        report["scope"],
        "本清单中的依赖许可仅适用于相应第三方材料。中文说明用于索引，完整条款见下方原文。",
        "相同原文合并收录，序号对应下方正文。请随程序保留本文件及成分清单。",
    ]
    if report["native"]:
        lines += [
            "本程序静态链接微软 WebView2 加载器。桌面中控台另需 WebView2 运行时。",
            "下方微软 SDK 条款适用于加载器。本清单未包含浏览器运行时的再分发授权。",
        ]
    ids = {code: i for i, code in enumerate(sorted(texts), 1)}
    for heading, items in [("本机构建的 Rust 依赖", report["components"]),
                           ("随程序链接的原生组件", report["native"])]:
        if not items:
            continue
        lines += ["", heading]
        for item in items:
            lines += ["", f"{item['name']} {item['version']}  {item['license']}", item["source"]]
            if "artifact" in item:
                lines.append(item["artifact"])
            for label, code in item["notices"].items():
                lines.append(f"  [{ids[code]}] {label}")
    for code, key in ids.items():
        lines += ["", f"[{key}] SHA-256 {code}", "", texts[code]]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        notice, report = generate(args.log.read_bytes())
        encoded = json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        args.output.mkdir(parents=True, exist_ok=True)
        outputs = [(args.output / NOTICES, notice), (args.output / INVENTORY, encoded)]
        require(not any(p.exists() or p.is_symlink() for p, _ in outputs),
                "请选用无同名交付文件的目录")
        for destination, body in outputs:
            with destination.open("xb") as stream:
                stream.write(body.encode("utf-8"))
        print(f"已收录 {len(report['components'])} 个 Rust 依赖和 {len(report['native'])} 个原生组件。")
        return 0
    except Invalid as error:
        print(f"未生成完整交付声明。{error}", file=sys.stderr)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print("无法核实构建日志或许可输入。请检查日志、锁文件、依赖来源及输出目录。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
