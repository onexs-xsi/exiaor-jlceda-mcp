use super::*;
use std::fs;
use tempfile::TempDir;

const HEAD: &str = r#"{"type":"DOCHEAD"}||{"uuid":"p","docType":"SCH_PAGE","client":"b"}|"#;
const SYMBOL: &str = r#"{"type":"DOCHEAD"}||{"uuid":"sym","docType":"SYMBOL","client":"a"}|
{"type":"META","ticket":7}||{"title":"符号"}|"#;
fn project() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("示例.eprj3"), r#"{"format":"folder","profile":{"sheets":{"p":{"title":"1","schematic_uuid":"s"}}},"future":17}"#).unwrap();
    dir
}

fn write(root: &Path, path: &str, data: impl AsRef<[u8]>) {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, data).unwrap();
}

fn inspect(args: Value) -> Outcome {
    serde_json::from_value::<Inspect>(args).unwrap().read()
}

#[test]
fn index_rejects_repeated_keys_before_resolving_declared_documents() {
    let dir = project();
    let file = dir.path().join("示例.eprj3");
    for raw in [
        r#"{"format":"other","format":"folder"}"#,
        r#"{"format":"folder","profile":{"sheets":{"id":{},"\u0069d":{}}}}"#,
        r#"{"format":"folder","other":[{"name":"a","name":"b"}]}"#,
    ] {
        fs::write(&file, raw).unwrap();
        assert_eq!(inspect(json!({"path":file})).unwrap_err(), INDEX);
        assert_eq!(fs::read_to_string(&file).unwrap(), raw);
    }
}

fn records(args: Value) -> Outcome {
    serde_json::from_value::<Records>(args).unwrap().read()
}

#[test]
fn large_embedded_data_requires_one_explicit_document_row() {
    let dir = project();
    let root = dir.path();
    write(
        root,
        "示例.eprj3",
        r#"{"format":"folder","name":"索引名称"}"#,
    );
    let data = json!({"data":"A".repeat(17 * 1024)});
    let head = r#"{"type":"DOCHEAD"}||{"uuid":"blob","docType":"BLOB","client":"c"}|"#;
    let meta = r#"{"type":"META","ticket":1,"id":"image"}"#;
    write(root, "sch/s/p.esch2", format!("{head}\n{meta}||{data}"));
    let page = records(json!({"path":root})).unwrap();
    assert_eq!(page["project"]["name"], "索引名称");
    let preview = &page["items"][0];
    assert_eq!(preview["data_omitted"], true);
    assert_eq!(preview["data_bytes"], data.to_string().len());
    assert_eq!(
        preview["data_sha256"],
        crate::outputs::sha256(data.to_string().as_bytes())
    );
    assert!(preview["data"].is_null());
    assert!(records(json!({"path":root,"include_large_data":true,"limit":1})).is_err());
    assert!(records(json!({"path":root,"include_large_data":true,"document_id":"blob"})).is_err());
    let full =
        records(json!({"path":root,"include_large_data":true,"document_id":"blob","limit":1}))
            .unwrap();
    assert_eq!(full["items"][0]["data"], data);
}

#[test]
fn folder_and_entry_scope_files_and_profile_independently() {
    let dir = project();
    let root = dir.path();
    let empty = inspect(json!({"path":root})).unwrap();
    assert_eq!(empty["total"], 0);
    for relative in [
        "sch/s/a.ecfg",
        "sch/s/a.evar",
        "sch/s/a.esch2",
        "pcb/a.epcb2",
        "panel/a.epan2",
    ] {
        write(root, relative, SYMBOL);
    }
    write(root, "outside/invalid.esch2", [0xff]);
    let files = inspect(json!({"path":root,"view":"files","limit":1})).unwrap();
    assert_eq!(files["total"], 6);
    assert_eq!(files["project"]["ignored_entries"], 1);
    assert_eq!(files["next_offset"], 1);
    assert!(files["items"][0].get("raw").is_none());
    let detail = inspect(json!({"path":root.join("示例.eprj3"),"document_id":"sym"})).unwrap();
    assert_eq!(files["project"], detail["project"]);
    assert_ne!(files["project"]["sha256"], empty["project"]["sha256"]);
    assert_eq!(detail["items"][0]["files"].as_array().unwrap().len(), 5);
    assert_eq!(detail["items"][0]["effective_records"], 1);
    let profile = inspect(json!({"path":root,"view":"profile","doc_type":"SCH_PAGE"})).unwrap();
    assert_eq!(profile["items"][0]["fields"]["schematic_uuid"], "s");
}

#[test]
fn mixed_documents_escaped_delimiters_and_reference_filters() {
    let dir = project();
    let root = dir.path();
    let data = concat!(
        r#"{"type":"META","ticket":8}||{"title":"页","schematic":"s"}|"#,
        "\n",
        r#"{"type":"ATTR","id":"a||\"b","ticket":4,"custom":-7}||{"key":"Symbol","value":"sym","parentId":"c"}|"#,
        "\n",
        r#"{"type":"FUTURE","id":1,"ticket":2}||{"text":"甲||乙|\"丙\n丁|"}|"#,
        "\n",
        r#"{"type":"FUTURE","id":"1","ticket":2}||{"text":"2"}"#
    );
    let raw = format!("\u{feff}{SYMBOL}\r\n{HEAD}\r\n{data}");
    write(root, "sch/s/p.esch2", &raw);
    let project = Project::read(root).unwrap();
    assert_eq!(project.source.files[1].raw, raw);
    assert_eq!(project.log.docs["p"].parent_id.as_deref(), Some("s"));
    let row = records(json!({"path":root,"document_id":"p","record_type":"ATTR","parent_id":"c","record_id":"a||\"b"})).unwrap();
    assert_eq!(row["total"], 1);
    assert_eq!(row["items"][0]["header"]["custom"], -7);
    assert_eq!(row["items"][0]["data"]["value"], "sym");
    let page = records(json!({"path":root,"doc_type":"SCH_PAGE","record_id":1})).unwrap();
    assert_eq!(page["total"], 1);
    assert_eq!(page["items"][0]["data"]["text"], "甲||乙|\"丙\n丁|");
    let offset = records(json!({"path":root,"record_type":"FUTURE","offset":1,"limit":1})).unwrap();
    assert_eq!(offset["items"][0]["data"]["text"], "2");
}

#[test]
fn duplicate_keys_fail_before_document_identity_and_history_resolution() {
    let dir = project();
    let root = dir.path();
    for bad in [
        r#"{"type":"DOCHEAD"}||{"uuid":"q","uu\u0069d":"p","docType":"SCH_PAGE"}"#,
        r#"{"type":"WIRE","type":"TEXT","ticket":2}||{}"#,
        r#"{"type":"TEXT","id":"x","\u0069d":"y","ticket":2}||{}"#,
        r#"{"type":"TEXT","ticket":3,"ticket":2}||{}"#,
        r#"{"type":"DELETE_DOC","ticket":2}||{"isDelete":true,"isDelete":false}"#,
        r#"{"type":"FUTURE","ticket":2,"meta":[{"x":0,"x":0}]}||null"#,
        r#"{"type":"FUTURE","ticket":2}||[{"x":0,"\u0078":1}]"#,
        r#"{"type":"TEXT","id":"t","ticket":1}||{"locked":true,"locked":false}|
{"type":"TEXT","id":"t","ticket":2}|||"#,
    ] {
        write(root, "sch/s/p.esch2", format!("{HEAD}\n{bad}"));
        let err = records(json!({"path":root})).unwrap_err();
        assert_eq!(err.code, "invalid_project_record", "{bad}");
        assert_eq!(
            records(json!({"path":root,"history":true})).unwrap_err(),
            err
        );
    }
}

#[test]
fn arbitrary_json_bodies_keep_distinct_maps_nulls_and_record_boundaries() {
    let dir = project();
    let root = dir.path();
    let rows = r#"{"type":"FUTURE","ticket":2,"id":"a||\"b","extra":[{"x":"|"},{"x":true}]} || [null,{"x":1},{"x":"||"}] |
{"type":"FUTURE","ticket":3,"id":"b"}||null"#;
    write(root, "sch/s/p.esch2", format!("{HEAD}\n{rows}"));
    let page = records(json!({"path":root})).unwrap();
    assert_eq!(page["total"], 2);
    assert_eq!(page["items"][0]["header"]["id"], "a||\"b");
    assert_eq!(page["items"][0]["data"], json!([null,{"x":1},{"x":"||"}]));
    assert_eq!(page["items"][1].get("data"), Some(&Value::Null));
    for invalid in [
        rows.replace("] |\n", "]\n"),
        rows.replace("||null", "||null false"),
    ] {
        write(root, "sch/s/p.esch2", format!("{HEAD}\n{invalid}"));
        assert_eq!(
            records(json!({"path":root})).unwrap_err().code,
            "invalid_project_record"
        );
    }
}

#[test]
fn highest_ticket_then_smaller_client_and_unresolved_ties() {
    let dir = project();
    let root = dir.path();
    let lines = r#"{"type":"TEXT","id":"x","ticket":12}||{"text":"b"}|
{"type":"DOCHEAD"}||{"uuid":"p","docType":"SCH_PAGE","client":"a"}|
{"type":"TEXT","id":"x","ticket":12}||{"text":"a"}|
{"type":"TEXT","id":"x","ticket":1}||{"text":"old"}|
{"type":"WIRE","id":"x","ticket":4}||{"v":1}|
{"type":"WIRE","id":"x","ticket":4}||{"v":2}|"#;
    write(root, "sch/s/p.esch2", format!("{HEAD}\n{lines}"));
    let rows = records(json!({"path":root})).unwrap();
    assert_eq!(rows["project"]["conflicts"], 1);
    assert_eq!(rows["total"], 1);
    assert_eq!(rows["items"][0]["data"]["text"], "a");
    let history = records(json!({"path":root,"history":true,"record_type":"WIRE"})).unwrap();
    assert_eq!(history["total"], 2);
    assert_eq!(history["items"][0]["status"], "conflict");
}

#[test]
fn tombstones_document_deletion_and_restoration() {
    let dir = project();
    let root = dir.path();
    let lines = r#"{"type":"TEXT","id":"t","ticket":2}||{"text":"old"}|
{"type":"TEXT","id":"t","ticket":5}|||
{"type":"ATTR","id":"a","ticket":3}||""|
{"type":"WIRE","id":"w","ticket":4}||{}|
{"type":"DELETE_DOC","ticket":7}||{"isDelete":true}|"#;
    write(root, "sch/s/p.esch2", format!("{HEAD}\n{lines}"));
    assert_eq!(records(json!({"path":root})).unwrap()["total"], 0);
    assert_eq!(
        inspect(json!({"path":root})).unwrap()["items"][0]["deleted"],
        true
    );
    let undo = r#"{"type":"DELETE_DOC","ticket":8}||{"isDelete":false}|
{"type":"OTHER","ticket":9}||"#;
    write(root, "sch/s/p.esch2", format!("{HEAD}\n{lines}\n{undo}"));
    let rows = records(json!({"path":root})).unwrap();
    assert_eq!(rows["total"], 1);
    assert_eq!(rows["items"][0]["header"]["type"], "WIRE");
    let conflict = r#"{"type":"DELETE_DOC","ticket":7}||{"isDelete":false}"#;
    write(
        root,
        "sch/s/p.esch2",
        format!("{HEAD}\n{lines}\n{conflict}"),
    );
    assert!(inspect(json!({"path":root})).unwrap()["items"][0]["deleted"].is_null());
    assert_eq!(records(json!({"path":root})).unwrap()["total"], 0);
}

#[test]
fn invalid_encoding_and_incomplete_logs_fail_closed() {
    let dir = project();
    let root = dir.path();
    for bad in [
        "",
        "  \n",
        r#"{"type":"META","ticket":0}||{}"#,
        r#"{"type":"DOCHEAD"}||{}"#,
    ] {
        write(root, "sch/s/p.esch2", bad);
        assert_eq!(
            inspect(json!({"path":root})).unwrap_err().code,
            "invalid_project_document"
        );
    }
    for bad in [
        r#"{"type":"TEXT","ticket":1}||{"#,
        r#"{"type":"TEXT","ticket":1}||{}||"#,
        r#"{"type":"TEXT","ticket":-2}||{}"#,
        r#"{"type":"TEXT","ticket":1}|{}"#,
        r#"{"type":"TEXT"}||{}"#,
    ] {
        write(root, "sch/s/p.esch2", format!("{HEAD}\n{bad}"));
        assert_eq!(
            inspect(json!({"path":root})).unwrap_err().code,
            "invalid_project_record"
        );
    }
    write(root, "sch/s/p.esch2", [0xff]);
    assert_eq!(
        inspect(json!({"path":root})).unwrap_err().code,
        "project_encoding"
    );
}

#[test]
fn reject_ambiguous_entry_traversal_and_invalid_arguments() {
    let dir = project();
    let root = dir.path();
    for path in [
        PathBuf::from("relative.eprj3"),
        root.join("../escape.eprj3"),
    ] {
        assert_eq!(
            inspect(json!({"path":path})).unwrap_err().code,
            "unsafe_project_path"
        );
    }
    assert!(serde_json::from_value::<Inspect>(json!({"path":root,"extra":true})).is_err());
    assert_eq!(
        inspect(json!({"path":root,"view":"files","doc_type":"SCH_PAGE"})).unwrap_err(),
        INVALID
    );
    assert_eq!(
        records(json!({"path":root,"limit":101})).unwrap_err().code,
        "invalid_args"
    );
    write(root, "other.eprj3", "{}");
    assert_eq!(
        inspect(json!({"path":root})).unwrap_err().code,
        "project_entry"
    );
}

#[cfg(any(unix, windows))]
#[test]
fn reject_linked_source_directory() {
    let dir = project();
    let external = tempfile::tempdir().unwrap();
    let link = dir.path().join("sch");
    #[cfg(unix)]
    std::os::unix::fs::symlink(external.path(), &link).unwrap();
    #[cfg(windows)]
    if let Err(err) = std::os::windows::fs::symlink_dir(external.path(), &link) {
        if err.raw_os_error() == Some(1314) {
            eprintln!("Windows cannot create the fixture symlink, skipping the link assertion");
            return;
        } // No symlink privilege.
        panic!("{err}");
    }
    assert_eq!(
        inspect(json!({"path":dir.path()})).unwrap_err().code,
        "unsafe_project_path"
    );
}
