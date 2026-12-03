//! The image tests decode in `excubia-media-worker`, a binary of `excubia-media` that cargo does not
//! build for `cargo test -p excubia-host`. Before the first host of a test binary starts, build it
//! into the target directory of this very run, with its flags and profile, so a clean checkout passes
//! with only `cargo test -p excubia-host`. A worker that is already built and current costs one
//! no-op `cargo build`, and the dependency graph is the host's own, so nothing compiles twice.

use std::path::PathBuf;
use std::process::Command;
use std::sync::Once;

static BUILT: Once = Once::new();

pub fn ensure() {
    BUILT.call_once(build);
}

/// Where this test executable lives: `<target>[/<triple>]/<profile>/deps/<test>.exe`.
pub fn layout() -> (PathBuf, Option<String>, String) {
    let exe = std::env::current_exe().expect("test executable path");
    let profile_dir = exe
        .parent()
        .and_then(|deps| deps.parent())
        .expect("the test sits in <profile>/deps")
        .to_path_buf();
    let profile = profile_dir
        .file_name()
        .expect("profile directory")
        .to_string_lossy()
        .into_owned();
    // `CARGO_TARGET_TMPDIR` is `<target>/tmp`, whatever the triple.
    let target = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .parent()
        .expect("target directory")
        .to_path_buf();
    let triple = profile_dir
        .parent()
        .filter(|parent| *parent != target.as_path())
        .and_then(|parent| parent.file_name())
        .map(|name| name.to_string_lossy().into_owned());
    (target, triple, profile)
}

fn build() {
    let (target, triple, profile) = layout();
    let mut cargo = Command::new(std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into()));
    cargo
        .args(["build", "-p", "excubia-media", "--bin", "excubia-media-worker"])
        .arg("--manifest-path")
        .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/../../Cargo.toml"))
        .env("CARGO_TARGET_DIR", &target)
        .env("CARGO_BUILD_JOBS", "1");
    match profile.as_str() {
        "debug" => {}
        "release" => {
            cargo.arg("--release");
        }
        other => {
            cargo.args(["--profile", other]);
        }
    }
    if let Some(triple) = triple {
        cargo.args(["--target", &triple]);
    }
    let flags = env!("EXCUBIA_ENCODED_RUSTFLAGS");
    if !flags.is_empty() {
        cargo.env("CARGO_ENCODED_RUSTFLAGS", flags.replace("<US>", "\u{1f}"));
    }
    let status = cargo.status().expect("cargo could not be started");
    assert!(status.success(), "excubia-media-worker did not build");
}
