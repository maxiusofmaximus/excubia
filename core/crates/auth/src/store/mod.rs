//! Registered devices and live enrollment codes, persisted as JSON.
//!
//! A leaked trust store hands out no secrets: devices are public keys and codes
//! are stored as SHA-256 digests. The file is shared between the daemon and the
//! host-side CLI, so every operation re-reads it when another process rewrote
//! it (`reload_if_changed`) and spent or expired codes are dropped, not
//! resurrected.

mod device;
mod enrollment;
mod events;
mod file;
mod persist;
mod quarantine;

pub use device::{Device, Permission, PublicDevice};
pub use events::{QuarantineKind, QuarantineView, StoreEvent};
pub use quarantine::QuarantineError;

/// The answer of `DeviceStore::grant_pending`.
pub enum GrantOutcome {
    Granted(Box<Device>),
    NoSuchDevice,
    NotPending,
}

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::StoreError;
use crate::time::unix_seconds;

/// Minimum seconds between two persisted `last_seen_at` writes.
const TOUCH_PERSIST_INTERVAL_SECONDS: f64 = 60.0;

#[derive(Clone)]
struct EnrollmentCode {
    created_at: f64,
    expires_at: f64,
    used: bool,
    /// Minted by this PC's own app to pair itself: the device it makes is not a stranger.
    local: bool,
}

impl EnrollmentCode {
    fn valid_at(&self, now: f64) -> bool {
        !self.used && now < self.expires_at
    }
}

struct Inner {
    devices: BTreeMap<String, Device>,
    codes: BTreeMap<String, EnrollmentCode>,
    tailnet_auto_accept: bool,
    stamp: Option<std::time::SystemTime>,
    /// The file was read once: from then on a file this host did not write is somebody else's.
    loaded: bool,
    /// Whether a file somebody else wrote goes through the quarantine (see `quarantine`).
    guard: bool,
    /// The digest of the last file content that was judged, so the same bytes are judged once.
    seen: Option<file::Digest>,
    /// Changes from outside held until an admin decides them.
    pending: Vec<quarantine::Pending>,
}

pub struct DeviceStore {
    path: Option<PathBuf>,
    inner: Mutex<Inner>,
    /// The digest of the last bytes this host wrote to the trust file.
    written: Mutex<Option<file::Digest>>,
    outbox: events::Outbox,
}

impl DeviceStore {
    /// Open a store. A file that cannot be read leaves the store empty and
    /// trusts nobody â€” it is never treated as "no devices, so allow all".
    pub fn open(path: Option<PathBuf>) -> Self {
        let store = Self {
            path,
            inner: Mutex::new(Inner {
                devices: BTreeMap::new(),
                codes: BTreeMap::new(),
                tailnet_auto_accept: false,
                stamp: None,
                loaded: false,
                guard: true,
                seen: None,
                pending: Vec::new(),
            }),
            written: Mutex::new(None),
            outbox: events::Outbox::default(),
        };
        store.reload();
        store
    }

    /// Turn the quarantine off: a file somebody else wrote is taken as it stands, as before.
    /// For tools and tests that stand for the host's own writer; the daemon never calls it.
    pub fn trust_external_writes(&self) {
        self.lock().guard = false;
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    pub fn len(&self) -> usize {
        self.lock().devices.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn list(&self) -> Vec<Device> {
        let mut devices: Vec<Device> = self.lock().devices.values().cloned().collect();
        devices.sort_by(|a, b| a.created_at.total_cmp(&b.created_at));
        devices
    }

    pub fn get(&self, device_id: &str) -> Option<Device> {
        self.lock().devices.get(device_id).cloned()
    }

    /// The device only when it exists and is not revoked.
    pub fn get_trusted(&self, device_id: &str) -> Option<Device> {
        self.get(device_id).filter(|device| !device.revoked)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Whether a code-less pairing from the host's tailnet owner gets the reader set at once.
    /// `false` by default: the new device waits for the operator's grant.
    pub fn tailnet_auto_accept(&self) -> bool {
        self.lock().tailnet_auto_accept
    }

    /// Persist the tailnet pairing policy. A write that fails puts the old value back, so memory and file agree.
    pub fn set_tailnet_auto_accept(&self, enabled: bool) -> Result<(), StoreError> {
        let mut inner = self.lock();
        let previous = std::mem::replace(&mut inner.tailnet_auto_accept, enabled);
        match self.save(&inner) {
            Ok(()) => Ok(()),
            Err(error) => {
                inner.tailnet_auto_accept = previous;
                Err(error)
            }
        }
    }

    /// Revocation marks; it never deletes, so a revoked device stays auditable.
    pub fn revoke(&self, device_id: &str) -> Result<bool, StoreError> {
        let mut inner = self.lock();
        let Some(device) = inner.devices.get_mut(device_id) else {
            return Ok(false);
        };
        device.revoked = true;
        device.fcm_token = None;
        self.save(&inner)?;
        Ok(true)
    }

    /// Host-side grant: widening access is an act performed at the machine.
    pub fn grant(&self, device_id: &str, permission: Permission) -> Result<bool, StoreError> {
        let mut inner = self.lock();
        let Some(device) = inner.devices.get_mut(device_id) else {
            return Ok(false);
        };
        if !device.has(permission) {
            device.permissions.push(permission);
        }
        self.save(&inner)?;
        Ok(true)
    }

    /// Grant a pending device its first permissions, in one write. A device with
    /// any permission is refused, so an admin cannot widen a device that already
    /// holds access: that stays a host-side act (`grant`).
    pub fn grant_pending(
        &self,
        device_id: &str,
        permissions: &[Permission],
    ) -> Result<GrantOutcome, StoreError> {
        let mut inner = self.lock();
        let Some(device) = inner
            .devices
            .get_mut(device_id)
            .filter(|device| !device.revoked)
        else {
            return Ok(GrantOutcome::NoSuchDevice);
        };
        if !device.permissions.is_empty() {
            return Ok(GrantOutcome::NotPending);
        }
        let mut granted = permissions.to_vec();
        granted.sort();
        granted.dedup();
        device.permissions = granted;
        let device = device.clone();
        self.save(&inner)?;
        Ok(GrantOutcome::Granted(Box::new(device)))
    }

    /// Record that a device was just seen. The in-memory stamp is always
    /// current; the file is rewritten at most once per interval.
    pub fn touch(&self, device_id: &str) -> Result<(), StoreError> {
        let now = unix_seconds();
        let mut inner = self.lock();
        let Some(device) = inner.devices.get_mut(device_id) else {
            return Ok(());
        };
        device.last_seen_at = Some(now);
        let previous = device.persisted_at;
        if previous.is_some_and(|previous| now - previous < TOUCH_PERSIST_INTERVAL_SECONDS) {
            return Ok(());
        }
        device.persisted_at = Some(now);
        // A device seen again is not news for the clients: no event.
        self.persist(&inner)
    }
}

#[cfg(test)]
mod quarantine_tests;
#[cfg(test)]
mod tests;
