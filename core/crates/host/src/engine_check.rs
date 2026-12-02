//! `excubia-host engines`: does this PC have a CLI that can answer Alfred? The daemon decides the same
//! thing once, at start-up (`profile::select` and the `excubia-mcp` file next to it); this command asks
//! the question again on demand, so the app can tell a new user what is missing before the first message
//! and check again after they install it. One JSON line on stdout; nothing is started or changed.

use std::path::Path;

use anyhow::Result;
use excubia_seat::{probe, select, CliProfile, Version};
use serde_json::{json, Value};

use crate::agents::{configured_profiles, load_or_create};

/// One CLI the host can run, as found on this PC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundEngine {
    pub name: String,
    pub version: String,
}

/// What the check found. `available` is exactly the daemon's rule for answering a turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineReport {
    /// A CLI is installed and new enough, and the MCP companion is next to the host.
    pub available: bool,
    /// Every supported CLI that answers `--version` and is new enough.
    pub found: Vec<FoundEngine>,
    /// Supported CLIs that answer, but are older than the host needs.
    pub outdated: Vec<String>,
    /// `excubia-mcp` is not next to the host: a broken install, not something to download.
    pub companion_missing: bool,
}

impl EngineReport {
    pub fn to_json(&self) -> Value {
        json!({
            "available": self.available,
            "found": self
                .found
                .iter()
                .map(|engine| json!({ "name": engine.name, "version": engine.version }))
                .collect::<Vec<_>>(),
            "outdated": self.outdated,
            "companion_missing": self.companion_missing,
        })
    }
}

/// The check over a list of profiles. `probe` is `--version` in production and a table in the tests.
pub fn check<F>(profiles: &[CliProfile], companion_present: bool, probe: F) -> EngineReport
where
    F: Fn(&CliProfile) -> Option<Version>,
{
    let mut found = Vec::new();
    let mut outdated = Vec::new();
    for profile in profiles.iter().filter(|profile| profile.is_consistent()) {
        let Some(version) = probe(profile) else {
            continue;
        };
        if version < profile.min_version {
            outdated.push(profile.id.as_str().to_owned());
        } else {
            found.push(FoundEngine {
                name: profile.id.as_str().to_owned(),
                version: version.to_string(),
            });
        }
    }
    // The daemon's own rule, kept in one place: the first usable profile answers.
    let available = companion_present && select(profiles, |profile| probe(profile)).is_some();
    EngineReport {
        available,
        found,
        outdated,
        companion_missing: !companion_present,
    }
}

fn companion_present() -> bool {
    let name = if cfg!(windows) {
        "excubia-mcp.exe"
    } else {
        "excubia-mcp"
    };
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|directory| directory.join(name)))
        .is_some_and(|path| path.is_file())
}

pub fn run(data_dir: &Path) -> Result<()> {
    let catalog = load_or_create(data_dir)?;
    let profiles = configured_profiles(&catalog);
    let report = check(&profiles, companion_present(), probe);
    println!("{}", report.to_json());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use excubia_seat::{shipped, CliId};

    fn table(claude: Option<&str>, opencode: Option<&str>) -> impl Fn(&CliProfile) -> Option<Version> {
        let claude = claude.map(str::to_owned);
        let opencode = opencode.map(str::to_owned);
        move |profile| match profile.id {
            CliId::Claude => claude.as_deref().and_then(Version::parse),
            CliId::OpenCode => opencode.as_deref().and_then(Version::parse),
            _ => None,
        }
    }

    #[test]
    fn a_clean_pc_has_no_engine_and_says_so() {
        let report = check(&shipped(), true, table(None, None));
        assert!(!report.available);
        assert!(report.found.is_empty());
        assert!(report.outdated.is_empty());
        assert!(!report.companion_missing);
        assert_eq!(report.to_json()["available"], false);
    }

    #[test]
    fn an_installed_cli_that_is_new_enough_makes_it_available() {
        let report = check(&shipped(), true, table(None, Some("2.2.6")));
        assert!(report.available);
        assert_eq!(
            report.found,
            vec![FoundEngine {
                name: "opencode".to_owned(),
                version: "2.2.6".to_owned()
            }]
        );
    }

    #[test]
    fn a_cli_older_than_the_minimum_is_named_but_does_not_count() {
        let report = check(&shipped(), true, table(None, Some("1.0.0")));
        assert!(!report.available);
        assert_eq!(report.outdated, vec!["opencode".to_owned()]);
    }

    #[test]
    fn without_the_companion_nothing_is_available_even_with_a_cli() {
        let report = check(&shipped(), false, table(Some("2.1.305"), None));
        assert!(!report.available);
        assert!(report.companion_missing);
        assert_eq!(report.found.len(), 1);
    }
}
