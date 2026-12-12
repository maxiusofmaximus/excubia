//! What the trust store tells its owner: changes of devices, and changes made to the trust file
//! by someone other than this host. The store only queues these on a channel (`std::sync::mpsc`,
//! which never blocks and never calls back), so a slow consumer cannot hold the store's lock.

use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;

use super::file::Digest;
use super::DeviceStore;

/// What a held change is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QuarantineKind {
    /// A new device, or a device with more access or another identity than the host gave it.
    Device,
    /// `tailnet_auto_accept` turned on.
    TailnetAutoAccept,
    /// Pairing codes the host did not mint.
    PairingCodes,
}

impl QuarantineKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Device => "device",
            Self::TailnetAutoAccept => "tailnet_auto_accept",
            Self::PairingCodes => "pairing_codes",
        }
    }
}

/// A change held back, as a client sees it: never a public key, never a code or its hash.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct QuarantineView {
    pub id: String,
    pub kind: QuarantineKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Why it is held: `new_device`, `more_permissions`, `identity_changed`, `unrevoked`,
    /// `recovery_code_changed`, `push_token_changed`, `tailnet_auto_accept`, `pairing_code`.
    pub reasons: Vec<String>,
    /// The permissions the device would hold if the change were allowed.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub permissions: Vec<String>,
    /// Of those, the ones it does not hold now.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub added_permissions: Vec<String>,
    /// How many pairing codes (only for `pairing_codes`).
    #[serde(skip_serializing_if = "is_zero")]
    pub codes: usize,
    /// Unix seconds.
    pub detected_at: f64,
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

#[derive(Clone, Debug, PartialEq)]
pub enum StoreEvent {
    /// Devices, their permissions or the pairing policy changed: clients read them again.
    Changed,
    /// A change made outside the host is on hold until an admin allows or rejects it.
    Quarantined(QuarantineView),
    /// Somebody else's change that only took access away was applied (`revoked`, `removed`,
    /// `permissions_removed`).
    ExternalRestriction {
        device_id: String,
        label: Option<String>,
        what: &'static str,
    },
    /// An admin decided a held change. `by` is the deciding device.
    Resolved {
        view: QuarantineView,
        allowed: bool,
        by: Option<String>,
    },
}

/// The sending half, shared by every clone of the store's handle.
#[derive(Default)]
pub(super) struct Outbox {
    sender: Mutex<Option<Sender<StoreEvent>>>,
}

impl Outbox {
    fn lock(&self) -> MutexGuard<'_, Option<Sender<StoreEvent>>> {
        self.sender.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl DeviceStore {
    /// The one stream of events. Only the first caller gets it; events queue until it is read.
    /// A store nobody listens to drops its events.
    pub fn take_events(&self) -> Option<Receiver<StoreEvent>> {
        let mut sender = self.outbox.lock();
        if sender.is_some() {
            return None;
        }
        let (tx, rx) = mpsc::channel();
        *sender = Some(tx);
        Some(rx)
    }

    pub(super) fn emit(&self, event: StoreEvent) {
        let mut sender = self.outbox.lock();
        if let Some(tx) = sender.as_ref() {
            if tx.send(event).is_err() {
                // The consumer is gone: stop queueing for nobody.
                *sender = None;
            }
        }
    }

    /// The digest of the last bytes this host wrote to the trust file.
    pub(super) fn written(&self) -> MutexGuard<'_, Option<Digest>> {
        self.written
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}
