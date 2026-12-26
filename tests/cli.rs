use std::process::Command;

const EXE: &str = env!("CARGO_BIN_EXE_exiaor-jlceda-mcp");

#[test]
fn version_matches_package_metadata() {
    let output = Command::new(EXE).arg("--version").output().unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        concat!(env!("CARGO_PKG_NAME"), " ", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn invalid_arguments_do_not_write_to_stdout() {
    let output = Command::new(EXE)
        .args(["--version", "extra"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    assert!(!output.stderr.is_empty());
}

#[test]
fn inspect_fails_closed_before_launching_an_untrusted_relative_path() {
    for (name, code) in [("   ", "invalid_target"), ("Example", "cli_unavailable")] {
        let output = Command::new(EXE)
            .env("EXIAOR_JLCEDA_CLI", "relative/lceda-pro.exe")
            .args(["inspect", "--project", name])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8(output.stderr).unwrap().starts_with(code));
    }
}
