//! `excubia-host engines`: asks whether a CLI that can answer Alfred is installed on this PC.

use std::path::PathBuf;

use super::parse::resolve_data_dir;
use super::types::Command;

pub(super) fn engines(mut args: impl Iterator<Item = String>) -> Result<Command, String> {
    let mut data_dir = None;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--data-dir" => {
                data_dir = Some(PathBuf::from(
                    args.next().ok_or("--data-dir needs a value")?,
                ))
            }
            other => return Err(format!("unknown argument for engines: {other}")),
        }
    }
    Ok(Command::Engines {
        data_dir: resolve_data_dir(data_dir)?,
    })
}
