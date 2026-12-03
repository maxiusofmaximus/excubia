//! Hands the rustflags of this build to the tests. `cargo test -p excubia-host` does not build
//! `excubia-media-worker` (it is a binary of another package), so the test harness builds it with
//! the same flags, profile and target directory (`tests/harness/media_worker.rs`).

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=CARGO_ENCODED_RUSTFLAGS");
    // The flags are separated by the control character 0x1f, which a `cargo:` line should not carry.
    let flags = std::env::var("CARGO_ENCODED_RUSTFLAGS")
        .unwrap_or_default()
        .replace('\u{1f}', "<US>");
    println!("cargo:rustc-env=EXCUBIA_ENCODED_RUSTFLAGS={flags}");
}
