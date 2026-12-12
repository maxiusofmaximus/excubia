//! Decision 3 of the quarantine: the digest of what the host last wrote lives in memory, and no secret
//! store (Credential Manager) holds it. A program of the same user can read the Credential Manager as it
//! can read the host's memory, so keeping the digest there would add a dependency and a place to fail
//! without stopping that program. If a change ever puts it there, this test says so.

use std::path::{Path, PathBuf};

fn sources(dir: &Path, into: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).expect("read dir") {
        let path = entry.expect("entry").path();
        if path.is_dir() {
            sources(&path, into);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            into.push(path);
        }
    }
}

const FORBIDDEN: [&str; 5] = [
    "credential",
    "secretstore",
    "keyring",
    "credwrite",
    "vault::keys",
];

#[test]
fn the_trust_store_has_no_secret_store_behind_it() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let manifest = std::fs::read_to_string(root.join("Cargo.toml")).expect("Cargo.toml");
    assert!(
        !manifest.contains("keyring"),
        "the auth crate depends on a keyring: the trust digest must stay in memory"
    );
    let mut files = Vec::new();
    sources(&root.join("src"), &mut files);
    assert!(!files.is_empty());
    for file in files {
        // Code only: the docs say in words what is not done.
        let text = std::fs::read_to_string(&file)
            .expect("source")
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("
")
            .to_lowercase();
        for forbidden in FORBIDDEN {
            assert!(
                !text.contains(forbidden),
                "{} mentions {forbidden}: the trust digest must stay in memory",
                file.display()
            );
        }
    }
}

