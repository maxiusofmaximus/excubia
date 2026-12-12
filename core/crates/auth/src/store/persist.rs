//! The trust file: re-read when another process rewrote it, and written after
//! every change. A file that cannot be read keeps the last good state.
//!
//! A file this host did not write is not trusted as it stands: `quarantine` compares it with
//! what the host holds, applies what only takes access away and holds the rest.

use std::collections::BTreeMap;

use super::events::StoreEvent;
use super::file::{self, CodeRecord, Digest, TrustFile};
use super::{Device, DeviceStore, EnrollmentCode, Inner, Permission};
use crate::error::StoreError;
use crate::time::unix_seconds;

impl DeviceStore {
    /// Re-read the store when another process (the CLI) rewrote it.
    pub fn reload_if_changed(&self) -> bool {
        let stamp = self.file_stamp();
        if stamp == self.lock().stamp {
            return false;
        }
        self.reload();
        true
    }

    pub(super) fn reload(&self) {
        let Some(path) = self.path.clone() else {
            return;
        };
        let stamp = self.file_stamp();
        if !path.is_file() {
            let mut inner = self.lock();
            inner.stamp = stamp;
            // No file is a baseline too: whatever shows up later is somebody else's.
            inner.loaded = true;
            return;
        }
        match file::read_digested(&path) {
            Ok((file, digest)) => {
                let mut events = Vec::new();
                {
                    let mut inner = self.lock();
                    inner.stamp = stamp;
                    self.absorb(&mut inner, file, digest, &mut events);
                }
                for event in events {
                    self.emit(event);
                }
            }
            Err(error) => {
                // Keep the last good state: a transiently unreadable file must
                // not silently un-pair every device.
                eprintln!("auth: trust store unreadable, keeping previous state: {error}");
            }
        }
    }

    /// Takes a file that was just read into the state. The first read, a read of what this host
    /// wrote and a read of a file already seen change nothing or everything, as they always did;
    /// any other file is somebody else's and goes through the quarantine.
    fn absorb(
        &self,
        inner: &mut Inner,
        file: TrustFile,
        digest: Digest,
        events: &mut Vec<StoreEvent>,
    ) {
        let own = *self.written() == Some(digest);
        if own || inner.seen == Some(digest) {
            // The memory already holds this content (or its safe part): only the stamp moves.
            inner.seen = Some(digest);
            return;
        }
        let first_read = !inner.loaded;
        inner.loaded = true;
        inner.seen = Some(digest);
        // With no admin there is nobody to ask: the file is taken as it stands until one exists, which
        // is how the desktop pairs itself and grants itself on its first run.
        let nobody_to_ask = !inner
            .devices
            .values()
            .any(|device| !device.revoked && device.has(Permission::Admin));
        if first_read || !inner.guard || nobody_to_ask {
            adopt(inner, file);
            inner.pending.clear();
            if !first_read {
                events.push(StoreEvent::Changed);
            }
            return;
        }
        let outcome = self.quarantine(inner, file, unix_seconds());
        events.extend(outcome.events);
        if outcome.changed {
            // What was held or refused must not outlive a restart in the file, so the file goes
            // back to what the host accepted. This write is the host's own.
            match self.persist(inner) {
                // The same bytes written again must be judged again.
                Ok(()) => inner.seen = None,
                Err(error) => {
                    eprintln!("auth: could not rewrite the trust store after a quarantine: {error}")
                }
            }
            events.push(StoreEvent::Changed);
        }
    }

    fn file_stamp(&self) -> Option<std::time::SystemTime> {
        self.path
            .as_ref()
            .and_then(|path| std::fs::metadata(path).ok())
            .and_then(|metadata| metadata.modified().ok())
    }

    /// Writes the state and announces that devices changed.
    pub(super) fn save(&self, inner: &Inner) -> Result<(), StoreError> {
        self.persist(inner)?;
        self.emit(StoreEvent::Changed);
        Ok(())
    }

    /// Writes the state and remembers the digest of the bytes, so the next read of the file knows
    /// it was this host that wrote them.
    pub(super) fn persist(&self, inner: &Inner) -> Result<(), StoreError> {
        let Some(path) = self.path.as_ref() else {
            return Ok(());
        };
        let now = unix_seconds();
        let devices = inner
            .devices
            .values()
            .map(|device| device.to_record())
            .collect();
        // Spent and expired codes are dropped, so single use survives a
        // restart; only live codes are written.
        let codes = inner
            .codes
            .iter()
            .filter(|(_, code)| code.valid_at(now))
            .map(|(hash, code)| CodeRecord {
                code_hash: hash.clone(),
                created_at: code.created_at,
                expires_at: code.expires_at,
                local: code.local,
            })
            .collect();
        let digest = file::write(
            path,
            &TrustFile {
                version: file::VERSION,
                devices,
                codes,
                tailnet_auto_accept: inner.tailnet_auto_accept,
            },
        )?;
        *self.written() = Some(digest);
        Ok(())
    }
}

/// Replaces the state with the file's, as the first read does.
fn adopt(inner: &mut Inner, file: TrustFile) {
    let now = unix_seconds();
    inner.tailnet_auto_accept = file.tailnet_auto_accept;
    inner.devices = file
        .devices
        .into_iter()
        .filter_map(|record| record.into_device().ok())
        .map(|device| (device.device_id.clone(), device))
        .collect::<BTreeMap<String, Device>>();
    inner.codes = file
        .codes
        .into_iter()
        .filter(|record| !record.code_hash.is_empty())
        .map(|record| {
            (
                record.code_hash.clone(),
                EnrollmentCode {
                    created_at: record.created_at,
                    expires_at: record.expires_at,
                    used: false,
                    local: record.local,
                },
            )
        })
        .filter(|(_, code)| code.valid_at(now))
        .collect();
}
