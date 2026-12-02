//! Parser tests for the pairing commands: the default code life and `devices recovery`.

use super::*;
use std::path::PathBuf;

fn args(items: &[&str]) -> impl Iterator<Item = String> {
    items
        .iter()
        .map(|item| item.to_string())
        .collect::<Vec<_>>()
        .into_iter()
}

#[test]
fn a_pairing_code_lives_three_minutes_unless_told_otherwise() {
    let Command::PairCode { ttl_seconds, .. } = parse(args(&["pair-code"])).expect("parse") else {
        panic!("expected pair-code");
    };
    assert_eq!(ttl_seconds, 180.0);
    assert!(USAGE.contains("default 180"), "{USAGE}");
}

#[test]
fn pair_code_local_is_for_this_pcs_own_app_and_not_for_pake() {
    let Command::PairCode { local, .. } =
        parse(args(&["pair-code", "--local", "--data-dir", "d"])).expect("parse")
    else {
        panic!("expected pair-code");
    };
    assert!(local);
    let Command::PairCode { local, .. } = parse(args(&["pair-code"])).expect("parse") else {
        panic!("expected pair-code");
    };
    assert!(!local);
    assert!(parse(args(&["pair-code", "--pake", "--local"])).is_err());
    assert!(USAGE.contains("[--local]"), "{USAGE}");
}

#[test]
fn devices_recovery_takes_one_device_id_and_a_data_dir() {
    let Command::Devices { command, data_dir } =
        parse(args(&["devices", "recovery", "dev-abc", "--data-dir", "d"])).expect("parse")
    else {
        panic!("expected devices");
    };
    let DevicesCommand::Recovery { device_id } = command else {
        panic!("expected recovery");
    };
    assert_eq!(device_id, "dev-abc");
    assert_eq!(data_dir, PathBuf::from("d"));
    assert!(USAGE.contains("devices recovery <device_id>"), "{USAGE}");
}

#[test]
fn devices_recovery_needs_a_device_id() {
    assert!(parse(args(&["devices", "recovery"])).is_err());
}

#[test]
fn pair_code_pake_names_the_daemon_port_and_data_dir() {
    let Command::PairCodePake {
        port,
        uri,
        data_dir,
    } = parse(args(&[
        "pair-code",
        "--pake",
        "--port",
        "9000",
        "--data-dir",
        "d",
    ]))
    .expect("parse")
    else {
        panic!("expected pair-code --pake");
    };
    assert_eq!((port, uri, data_dir), (9000, false, PathBuf::from("d")));
    let Command::PairCodePake { port, .. } =
        parse(args(&["pair-code", "--pake", "--data-dir", "d"])).expect("parse")
    else {
        panic!("expected pair-code --pake");
    };
    assert_eq!(port, 8791, "the daemon's default port");
    assert!(USAGE.contains("pair-code --pake"), "{USAGE}");
}

#[test]
fn pair_code_pake_refuses_the_flags_it_would_ignore() {
    for extra in [["--ttl", "60"], ["--lan", "192.168.1.5:8443"]] {
        let mut list = vec!["pair-code", "--pake"];
        list.extend(extra);
        assert!(parse(args(&list)).is_err(), "{list:?}");
    }
    assert!(
        parse(args(&["pair-code", "--port", "9000"])).is_err(),
        "--port is only for --pake"
    );
    assert!(parse(args(&["pair-code", "--pake", "--port", "x"])).is_err());
    assert!(parse(args(&["pair-code", "--pake", "--port"])).is_err());
    // The plain command is what it was.
    assert!(matches!(
        parse(args(&["pair-code", "--ttl", "60"])).expect("parse"),
        Command::PairCode { .. }
    ));
}

#[test]
fn pair_code_pake_prints_the_link_only_when_asked_and_only_with_pake() {
    let Command::PairCodePake { uri, port, .. } = parse(args(&[
        "pair-code",
        "--pake",
        "--uri",
        "--port",
        "9000",
        "--data-dir",
        "d",
    ]))
    .expect("parse") else {
        panic!("expected pair-code --pake");
    };
    assert_eq!((uri, port), (true, 9000));
    assert!(USAGE.contains("pair-code --pake [--uri]"), "{USAGE}");
    // `--uri` alone has no link to print; the LAN flags still do not mix with it.
    assert!(parse(args(&["pair-code", "--uri"])).is_err());
    assert!(parse(args(&["pair-code", "--uri", "--ttl", "60"])).is_err());
    assert!(parse(args(&["pair-code", "--pake", "--uri", "--ttl", "60"])).is_err());
    assert!(parse(args(&[
        "pair-code",
        "--pake",
        "--uri",
        "--lan",
        "192.168.1.5:8443"
    ]))
    .is_err());
}

#[test]
fn pairing_policy_takes_show_confirm_or_auto_and_a_data_dir() {
    let Command::PairingPolicy { command, data_dir } =
        parse(args(&["pairing-policy", "auto", "--data-dir", "d"])).expect("parse")
    else {
        panic!("expected pairing-policy");
    };
    assert_eq!(command, PairingPolicyCommand::Auto);
    assert_eq!(data_dir, PathBuf::from("d"));
    assert!(
        USAGE.contains("pairing-policy show|confirm|auto"),
        "{USAGE}"
    );
}

#[test]
fn pairing_policy_refuses_unknown_subcommands_and_arguments() {
    assert!(parse(args(&["pairing-policy"])).is_err());
    assert!(parse(args(&["pairing-policy", "maybe"])).is_err());
    assert!(parse(args(&["pairing-policy", "show", "--now"])).is_err());
}

#[test]
fn engines_takes_only_a_data_dir_and_refuses_anything_else() {
    let Command::Engines { data_dir } =
        parse(args(&["engines", "--data-dir", "somewhere"])).expect("parse")
    else {
        panic!("not an engines command");
    };
    assert_eq!(data_dir, PathBuf::from("somewhere"));
    assert!(parse(args(&["engines"])).is_ok());
    assert!(parse(args(&["engines", "--lan", "x"])).is_err());
}
