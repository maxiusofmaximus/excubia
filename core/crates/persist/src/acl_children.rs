//! Extra grants that children of the data dir keep (M5 of the admin bridge, finding F4.1).
//!
//! `acl::restrict_dir_to_owner` gives the folder a protected owner-only DACL and Windows hands the
//! inherited entries down, but a file or folder that already carried an **explicit** entry of its own
//! (`CodexSandboxUsers` with Modify, another group's SID) keeps it: inheritance never removes what a
//! child set for itself. `reset_children` asks `icacls` to put every child back to the plain inherited
//! list, so the only entries left below the folder are the ones the folder hands down. The root is not
//! touched, and junctions and symlinks are skipped by our own walk (`icacls /T` would follow them):
//! nothing outside the folder changes.
//!
//! `reset_children_once` does it a single time per data dir, leaving a marker file, because the
//! recursive walk costs a second or two on a data dir with a toolchain in it. Elsewhere than Windows
//! the owner-only file modes already protect the files and both calls do nothing.

use std::io;
use std::path::Path;

/// Written inside the folder once the children were reset.
pub const MARKER: &str = "acl-children-v1";

/// Resets the children of `dir` to inherited permissions, once. Returns `true` when it ran and
/// `false` when the marker says it already did. A failure leaves no marker, so the next start retries.
pub fn reset_children_once(dir: &Path) -> io::Result<bool> {
    let marker = dir.join(MARKER);
    if marker.exists() {
        return Ok(false);
    }
    reset_children(dir)?;
    std::fs::write(&marker, b"1")?;
    Ok(true)
}

#[cfg(not(windows))]
pub fn reset_children(_dir: &Path) -> io::Result<()> {
    Ok(())
}

/// Puts every file and folder below `dir` back to inherited permissions. `dir` itself keeps its own
/// DACL. The walk is ours, not `icacls /T`: `/T` (even with `/L`) follows junctions, so a junction
/// planted in the folder would make it rewrite the permissions of whatever it points at. Reparse
/// points (junctions, symlinks) are never entered and never touched. Each real folder gets one
/// `icacls <folder>\* /reset` (no `/T`) when it holds no reparse point; if it does, its other
/// entries are reset one by one.
#[cfg(windows)]
pub fn reset_children(dir: &Path) -> io::Result<()> {
    let mut failed = 0usize;
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        let mut plain = Vec::new();
        let mut has_link = false;
        for entry in std::fs::read_dir(&folder)? {
            let path = entry?.path();
            let meta = std::fs::symlink_metadata(&path)?;
            if is_reparse(&meta) {
                has_link = true;
                continue;
            }
            if meta.is_dir() {
                folders.push(path.clone());
            }
            plain.push(path);
        }
        if plain.is_empty() {
            continue;
        }
        if has_link {
            for path in &plain {
                if !icacls_reset(path)? {
                    failed += 1;
                }
            }
        } else if !icacls_reset(&folder.join("*"))? {
            failed += 1;
        }
    }
    if failed == 0 {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "icacls /reset failed on {failed} folder(s) or file(s); some children keep their own permissions"
        )))
    }
}

/// `FILE_ATTRIBUTE_REPARSE_POINT`: a junction or symlink.
#[cfg(windows)]
fn is_reparse(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_attributes() & 0x400 != 0
}

#[cfg(windows)]
fn icacls_reset(target: &Path) -> io::Result<bool> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    /// `CREATE_NO_WINDOW`: no console flashes when the host runs without one.
    const NO_WINDOW: u32 = 0x0800_0000;

    let status = Command::new(icacls_path())
        .arg(target)
        .args(["/reset", "/C", "/L", "/Q"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(NO_WINDOW)
        .status()?;
    Ok(status.success())
}

/// The system's `icacls`, by absolute path: a bare name would be searched in the current directory
/// first, and an agent can write there.
#[cfg(windows)]
fn icacls_path() -> std::path::PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    Path::new(&root).join("System32").join("icacls.exe")
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::acl::restrict_dir_to_owner;
    use excubia_test_dir::TestDir;
    use std::fs;
    use std::process::Command;

    /// `BUILTIN\Users`, by SID so the test does not depend on the Windows language.
    const USERS: &str = "*S-1-5-32-545";

    fn icacls(args: &[&std::ffi::OsStr]) {
        let out = Command::new(icacls_path())
            .args(args)
            .output()
            .expect("run icacls");
        assert!(
            out.status.success(),
            "icacls {args:?}: {}",
            String::from_utf8_lossy(&out.stdout)
        );
    }

    fn grant_users(path: &Path) {
        icacls(&[
            path.as_os_str(),
            "/grant".as_ref(),
            format!("{USERS}:(M)").as_ref(),
        ]);
    }

    /// The permissions of `path` as SDDL text (`icacls /save`), which names `BUILTIN\Users` as `BU`
    /// whatever the language of Windows.
    fn sddl(path: &Path, scratch: &Path) -> String {
        let out = scratch.join(format!(
            "sddl-{}.txt",
            path.file_name().unwrap().to_string_lossy()
        ));
        icacls(&[path.as_os_str(), "/save".as_ref(), out.as_os_str()]);
        let bytes = fs::read(&out).expect("read saved ACL");
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    }

    fn has_users(text: &str) -> bool {
        text.contains(";;;BU)")
    }

    #[test]
    fn a_child_with_its_own_extra_group_goes_back_to_the_inherited_list() {
        let scratch = TestDir::new("acl-children-scratch");
        let root_holder = TestDir::new("acl-children");
        let root = root_holder.path().join("data");
        fs::create_dir(&root).expect("data dir");
        restrict_dir_to_owner(&root).expect("restrict root");
        let file = root.join("devices.json");
        fs::write(&file, b"{}").expect("write file");
        let sub = root.join("sub");
        fs::create_dir(&sub).expect("sub");
        let deep = sub.join("chat.db");
        fs::write(&deep, b"db").expect("write deep");
        for path in [&file, &sub, &deep] {
            grant_users(path);
            assert!(
                has_users(&sddl(path, scratch.path())),
                "setup: {path:?} should carry the extra group"
            );
        }

        reset_children(&root).expect("reset");

        for path in [&file, &sub, &deep] {
            let text = sddl(path, scratch.path());
            assert!(!has_users(&text), "{path:?} still has the extra group: {text}");
        }
        // The folder itself kept its protected owner-only list.
        let root_text = sddl(&root, scratch.path());
        assert!(root_text.contains("D:P"), "the root lost protection: {root_text}");
        assert!(!has_users(&root_text), "{root_text}");
        // And the owner still reads and writes.
        assert_eq!(fs::read(&deep).expect("read"), b"db");
        fs::write(&file, b"{\"a\":1}").expect("write after reset");
    }

    #[test]
    fn it_runs_once_and_leaves_a_marker() {
        let holder = TestDir::new("acl-children-once");
        let root = holder.path().join("data");
        fs::create_dir(&root).expect("data dir");
        fs::write(root.join("x.txt"), b"x").expect("file");
        assert!(reset_children_once(&root).expect("first"));
        assert!(root.join(MARKER).exists());
        assert!(!reset_children_once(&root).expect("second"));
    }

    #[test]
    fn an_empty_folder_is_fine() {
        let holder = TestDir::new("acl-children-empty");
        assert!(reset_children_once(holder.path()).expect("empty"));
    }

    #[test]
    fn a_link_out_of_the_folder_is_not_followed() {
        let scratch = TestDir::new("acl-children-link-scratch");
        let holder = TestDir::new("acl-children-link");
        let outside = holder.path().join("outside");
        fs::create_dir(&outside).expect("outside");
        let outside_file = outside.join("keep.txt");
        fs::write(&outside_file, b"keep").expect("outside file");
        grant_users(&outside_file);
        let root = holder.path().join("data");
        fs::create_dir(&root).expect("data dir");
        let link = root.join("link");
        let made = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .expect("run mklink");
        assert!(made.status.success(), "mklink: {made:?}");

        reset_children(&root).expect("reset");

        let text = sddl(&outside_file, scratch.path());
        assert!(has_users(&text), "a file outside the folder was changed: {text}");
    }
}
