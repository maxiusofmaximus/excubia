//! A clean checkout passes `cargo test -p excubia-host` with no manual step: the harness builds
//! `excubia-media-worker` (a binary of another package) before the first host starts.

mod harness;

use harness::media_worker::{ensure, layout};

#[test]
fn the_worker_sits_next_to_the_tests_after_ensure() {
    ensure();
    let (target, triple, profile) = layout();
    let mut dir = target;
    if let Some(triple) = triple {
        dir.push(triple);
    }
    dir.push(profile);
    let worker = dir.join(format!("excubia-media-worker{}", std::env::consts::EXE_SUFFIX));
    assert!(worker.is_file(), "{} is missing", worker.display());
}
