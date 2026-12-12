//! Changes to the trust file that this host did not make.
//!
//! The file is shared with the CLI, and anything running as the same user can write it, so a
//! rewritten file is a proposal, not a fact. Compared with what the host holds:
//!
//! * what only takes access away is applied at once: a revocation, a removed device, fewer
//!   permissions, `tailnet_auto_accept` turned off, a pairing code gone;
//! * what gives access is held, and the file goes back to what the host accepted: a new device,
//!   more permissions, another key or owner for a device, a revoked device brought back,
//!   `tailnet_auto_accept` turned on, pairing codes the host did not mint. An admin allows or
//!   rejects each one (`allow_quarantined`, `reject_quarantined`).
//!
//! Limits, so nobody reads more into this than it does:
//!
//! * the host knows its own writes by the digest of the last bytes it wrote, kept in memory. A
//!   change made while the host is stopped is the baseline when it starts; a held change lives
//!   in memory and is lost on a restart (the file no longer has it, so nothing is let in);
//! * a rollback to a file the host once wrote is judged like any other file: what it gives back
//!   (a revoked device alive again, permissions taken away earlier) is held, what it takes away
//!   is applied. A rollback cannot be told apart from a hand edit, and is not meant to be;
//! * with no admin device there is nobody to ask, so the file is taken as it stands until one
//!   exists (the desktop pairs on its first run and is granted its permissions by the host, through the
//!   admin pipe: an order the host applies with its own stores is not a change from outside);
//! * the CLI no longer writes the file while the host runs: `devices grant`, `pair-code` and
//!   `pairing-policy auto` are orders to the running host (admin pipe), not changes from outside;
//! * the digest is kept in memory only. No secret store (Credential Manager) holds it: a program of the same
//!   user reads both alike, so it would only add a dependency (`tests/trust_digest_in_memory.rs`);
//! * a device may allow a held change about itself, but the desktop asks Windows Hello first when it
//!   raises its own permissions; reducing or revoking never asks.

use super::events::{QuarantineKind, QuarantineView, StoreEvent};
use super::file::{CodeRecord, TrustFile};
use super::{Device, DeviceStore, EnrollmentCode, Inner, Permission};
use sha2::{Digest as _, Sha256};

/// The most changes held at once. An attacker writing without end cannot grow the memory.
const MAX_PENDING: usize = 64;

/// What a held change would do once allowed.
#[derive(Clone)]
pub(super) enum Change {
    Device(Box<Device>),
    TailnetAutoAccept,
    Codes(Vec<(String, EnrollmentCode)>),
}

#[derive(Clone)]
pub(super) struct Pending {
    pub view: QuarantineView,
    change: Change,
}

pub(super) struct Outcome {
    pub changed: bool,
    pub events: Vec<StoreEvent>,
}

/// Why an allow or a reject did not happen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuarantineError {
    /// No such change is held (already decided, or lost on a restart).
    NotFound,
    /// The device was revoked after the change was proposed: a revocation wins.
    Revoked,
}

fn labels(permissions: &[Permission]) -> Vec<String> {
    let mut labels: Vec<String> = permissions
        .iter()
        .map(|permission| permission.label().to_string())
        .collect();
    labels.sort();
    labels
}

/// A stable id from the kind and the subject, so the same proposal found twice is one item. It
/// never carries what the file said, because the file is not trusted: the subject is hashed.
fn id_of(kind: QuarantineKind, subject: &str) -> String {
    let digest = hex::encode(Sha256::digest(format!("{}:{subject}", kind.name()).as_bytes()));
    format!("q-{}", &digest[..16])
}

impl DeviceStore {
    /// Compare a file nobody told us about with the state and apply the safe part.
    pub(super) fn quarantine(&self, inner: &mut Inner, file: TrustFile, now: f64) -> Outcome {
        let mut outcome = Outcome {
            changed: false,
            events: Vec::new(),
        };
        let mut proposals: Vec<Pending> = Vec::new();

        let mut seen_ids: Vec<String> = Vec::new();
        for record in file.devices {
            let Ok(proposed) = record.into_device() else {
                continue;
            };
            seen_ids.push(proposed.device_id.clone());
            match inner.devices.get_mut(&proposed.device_id) {
                None => {
                    // A device that arrives revoked grants nothing: not worth a card.
                    if proposed.revoked {
                        continue;
                    }
                    let permissions = labels(&proposed.permissions);
                    proposals.push(Pending {
                        view: QuarantineView {
                            id: id_of(QuarantineKind::Device, &proposed.device_id),
                            kind: QuarantineKind::Device,
                            device_id: Some(proposed.device_id.clone()),
                            label: proposed.label.clone(),
                            reasons: vec!["new_device".to_string()],
                            added_permissions: permissions.clone(),
                            permissions,
                            codes: 0,
                            detected_at: now,
                        },
                        change: Change::Device(Box::new(proposed)),
                    });
                }
                Some(current) => {
                    let mut reasons = Vec::new();
                    if proposed.public_key != current.public_key
                        || proposed.curve != current.curve
                        || proposed.owner_id != current.owner_id
                    {
                        reasons.push("identity_changed");
                    }
                    if proposed.recovery_code_hash.is_some()
                        && proposed.recovery_code_hash != current.recovery_code_hash
                    {
                        reasons.push("recovery_code_changed");
                    }
                    if proposed.fcm_token.is_some() && proposed.fcm_token != current.fcm_token {
                        reasons.push("push_token_changed");
                    }
                    let added: Vec<Permission> = proposed
                        .permissions
                        .iter()
                        .copied()
                        .filter(|permission| !current.has(*permission))
                        .collect();
                    if !added.is_empty() {
                        reasons.push("more_permissions");
                    }
                    if current.revoked && !proposed.revoked {
                        reasons.push("unrevoked");
                    }

                    // What takes access away is applied now, whatever else the file asks.
                    let before = current.permissions.len();
                    current
                        .permissions
                        .retain(|permission| proposed.has(*permission));
                    if current.permissions.len() != before {
                        outcome.changed = true;
                        outcome.events.push(StoreEvent::ExternalRestriction {
                            device_id: current.device_id.clone(),
                            label: current.label.clone(),
                            what: "permissions_removed",
                        });
                    }
                    if proposed.revoked && !current.revoked {
                        current.revoked = true;
                        current.fcm_token = None;
                        outcome.changed = true;
                        outcome.events.push(StoreEvent::ExternalRestriction {
                            device_id: current.device_id.clone(),
                            label: current.label.clone(),
                            what: "revoked",
                        });
                    }
                    if proposed.fcm_token.is_none() && current.fcm_token.is_some() {
                        current.fcm_token = None;
                        outcome.changed = true;
                    }

                    if !reasons.is_empty() {
                        let permissions = labels(&proposed.permissions);
                        proposals.push(Pending {
                            view: QuarantineView {
                                id: id_of(QuarantineKind::Device, &proposed.device_id),
                                kind: QuarantineKind::Device,
                                device_id: Some(proposed.device_id.clone()),
                                label: current.label.clone(),
                                reasons: reasons.iter().map(|reason| reason.to_string()).collect(),
                                added_permissions: labels(&added),
                                permissions,
                                codes: 0,
                                detected_at: now,
                            },
                            change: Change::Device(Box::new(proposed)),
                        });
                    }
                }
            }
        }

        // A device the file no longer lists is gone: less access, applied.
        let removed: Vec<String> = inner
            .devices
            .keys()
            .filter(|id| !seen_ids.contains(id))
            .cloned()
            .collect();
        for device_id in removed {
            if let Some(device) = inner.devices.remove(&device_id) {
                outcome.changed = true;
                outcome.events.push(StoreEvent::ExternalRestriction {
                    device_id,
                    label: device.label,
                    what: "removed",
                });
            }
        }

        if file.tailnet_auto_accept && !inner.tailnet_auto_accept {
            proposals.push(Pending {
                view: QuarantineView {
                    id: id_of(QuarantineKind::TailnetAutoAccept, ""),
                    kind: QuarantineKind::TailnetAutoAccept,
                    device_id: None,
                    label: None,
                    reasons: vec!["tailnet_auto_accept".to_string()],
                    permissions: Vec::new(),
                    added_permissions: Vec::new(),
                    codes: 0,
                    detected_at: now,
                },
                change: Change::TailnetAutoAccept,
            });
        } else if !file.tailnet_auto_accept && inner.tailnet_auto_accept {
            inner.tailnet_auto_accept = false;
            outcome.changed = true;
        }

        let (unknown, gone) = split_codes(inner, file.codes, now);
        if !gone.is_empty() {
            for hash in gone {
                inner.codes.remove(&hash);
            }
            outcome.changed = true;
        }
        if !unknown.is_empty() {
            proposals.push(Pending {
                view: QuarantineView {
                    id: id_of(QuarantineKind::PairingCodes, ""),
                    kind: QuarantineKind::PairingCodes,
                    device_id: None,
                    label: None,
                    reasons: vec!["pairing_code".to_string()],
                    permissions: Vec::new(),
                    added_permissions: Vec::new(),
                    codes: unknown.len(),
                    detected_at: now,
                },
                change: Change::Codes(unknown),
            });
        }

        for proposal in proposals {
            outcome.changed = true;
            hold(inner, proposal, &mut outcome.events);
        }
        outcome
    }

    /// The changes held, oldest first.
    pub fn quarantined(&self) -> Vec<QuarantineView> {
        self.lock()
            .pending
            .iter()
            .map(|pending| pending.view.clone())
            .collect()
    }

    /// Allow a held change: it becomes part of the state and the file. `by` is the deciding
    /// device, for the audit.
    pub fn allow_quarantined(
        &self,
        id: &str,
        by: Option<&str>,
    ) -> Result<QuarantineView, QuarantineError> {
        let mut inner = self.lock();
        let position = inner
            .pending
            .iter()
            .position(|pending| pending.view.id == id)
            .ok_or(QuarantineError::NotFound)?;
        let pending = inner.pending[position].clone();
        match &pending.change {
            Change::Device(proposed) => {
                let unrevoke = pending.view.reasons.iter().any(|reason| reason == "unrevoked");
                let mut device = (**proposed).clone();
                if let Some(current) = inner.devices.get(&device.device_id) {
                    if current.revoked && !unrevoke {
                        // Revoked after it was proposed: the revocation stands, the card is moot.
                        inner.pending.remove(position);
                        return Err(QuarantineError::Revoked);
                    }
                    device.last_seen_at = match (current.last_seen_at, device.last_seen_at) {
                        (Some(a), Some(b)) => Some(a.max(b)),
                        (a, b) => a.or(b),
                    };
                }
                inner.devices.insert(device.device_id.clone(), device);
            }
            Change::TailnetAutoAccept => inner.tailnet_auto_accept = true,
            Change::Codes(codes) => {
                for (hash, code) in codes {
                    inner.codes.insert(hash.clone(), code.clone());
                }
            }
        }
        inner.pending.remove(position);
        if let Err(error) = self.save(&inner) {
            // The state is accepted in memory; the file catches up with the next write.
            eprintln!("auth: could not write the trust store after an allow: {error}");
        }
        drop(inner);
        self.emit(StoreEvent::Resolved {
            view: pending.view.clone(),
            allowed: true,
            by: by.map(str::to_string),
        });
        Ok(pending.view)
    }

    /// Reject a held change: it is dropped. The file already went back to what the host accepted.
    pub fn reject_quarantined(
        &self,
        id: &str,
        by: Option<&str>,
    ) -> Result<QuarantineView, QuarantineError> {
        let mut inner = self.lock();
        let position = inner
            .pending
            .iter()
            .position(|pending| pending.view.id == id)
            .ok_or(QuarantineError::NotFound)?;
        let pending = inner.pending.remove(position);
        drop(inner);
        self.emit(StoreEvent::Resolved {
            view: pending.view.clone(),
            allowed: false,
            by: by.map(str::to_string),
        });
        self.emit(StoreEvent::Changed);
        Ok(pending.view)
    }
}

/// Splits the file's live codes into the ones the host does not know and the hashes the host
/// holds that the file no longer lists.
fn split_codes(
    inner: &Inner,
    records: Vec<CodeRecord>,
    now: f64,
) -> (Vec<(String, EnrollmentCode)>, Vec<String>) {
    let mut listed = Vec::new();
    let mut unknown = Vec::new();
    for record in records {
        if record.code_hash.is_empty() {
            continue;
        }
        let code = EnrollmentCode {
            created_at: record.created_at,
            expires_at: record.expires_at,
            used: false,
            local: record.local,
        };
        if !code.valid_at(now) {
            continue;
        }
        listed.push(record.code_hash.clone());
        if !inner.codes.contains_key(&record.code_hash) {
            unknown.push((record.code_hash, code));
        }
    }
    let gone = inner
        .codes
        .keys()
        .filter(|hash| !listed.contains(hash))
        .cloned()
        .collect();
    (unknown, gone)
}

/// Puts a proposal on hold. The same proposal found again replaces itself without a new notice.
fn hold(inner: &mut Inner, proposal: Pending, events: &mut Vec<StoreEvent>) {
    if let Some(existing) = inner
        .pending
        .iter_mut()
        .find(|pending| pending.view.id == proposal.view.id)
    {
        let same = existing.view.reasons == proposal.view.reasons
            && existing.view.permissions == proposal.view.permissions
            && existing.view.codes == proposal.view.codes;
        let detected_at = existing.view.detected_at;
        *existing = proposal;
        if same {
            existing.view.detected_at = detected_at;
            return;
        }
        events.push(StoreEvent::Quarantined(existing.view.clone()));
        return;
    }
    events.push(StoreEvent::Quarantined(proposal.view.clone()));
    inner.pending.push(proposal);
    if inner.pending.len() > MAX_PENDING {
        inner.pending.remove(0);
    }
}

