//! A trust file rewritten by someone else: what is applied, what is held, what the audit hears.

use std::sync::mpsc::Receiver;

use super::*;
use crate::curve::Curve;
use excubia_test_dir::TestDir;
use serde_json::{json, Value};

fn key(byte: u8) -> String {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine as _;
    STANDARD.encode([byte; 65])
}

/// A running store with an admin (so there is somebody to ask), a paired phone that may read, and
/// the event stream.
fn running(name: &str) -> (DeviceStore, Receiver<StoreEvent>, String, TestDir) {
    let dir = TestDir::new(&format!("auth-quarantine-{name}"));
    let path = dir.join("devices.json");
    let store = DeviceStore::open(Some(path));
    let desktop = store
        .add_device(Curve::P256, &key(3), Some("Desktop".into()), "")
        .expect("add");
    store.grant(&desktop.device_id, Permission::Admin).expect("grant");
    let phone = store
        .add_device(Curve::P256, &key(4), Some("Phone".into()), "")
        .expect("add");
    store.grant(&phone.device_id, Permission::ReadState).expect("grant");
    let events = store.take_events().expect("events");
    (store, events, phone.device_id, dir)
}

/// Somebody else rewrites the file by hand.
fn edit(dir: &TestDir, change: impl FnOnce(&mut Value)) {
    let path = dir.join("devices.json");
    let mut json: Value =
        serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
    change(&mut json);
    std::fs::write(&path, serde_json::to_string_pretty(&json).expect("write")).expect("write");
}

fn drain(events: &Receiver<StoreEvent>) -> Vec<StoreEvent> {
    events.try_iter().collect()
}

fn held(events: &[StoreEvent]) -> Vec<&QuarantineView> {
    events
        .iter()
        .filter_map(|event| match event {
            StoreEvent::Quarantined(view) => Some(view),
            _ => None,
        })
        .collect()
}

/// The record of one device inside the file (the order of the records is not the order they were added).
fn record<'a>(json: &'a mut Value, device_id: &str) -> &'a mut Value {
    json["devices"]
        .as_array_mut()
        .expect("devices")
        .iter_mut()
        .find(|device| device["device_id"] == json!(device_id))
        .expect("the device is in the file")
}

fn on_disk(dir: &TestDir) -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir.join("devices.json")).expect("read"))
        .expect("json")
}

#[test]
fn what_the_host_wrote_itself_is_never_held() {
    let (store, events, phone, _dir) = running("own");
    drain(&events);
    store.grant(&phone, Permission::Respond).expect("grant");
    store.reload();
    store.reload();
    let seen = drain(&events);
    assert!(held(&seen).is_empty(), "{seen:?}");
    assert!(store.quarantined().is_empty());
    assert!(store.get(&phone).expect("phone").has(Permission::Respond));
}

#[test]
fn a_hand_edit_that_raises_permissions_is_held_and_the_file_goes_back() {
    let (store, events, phone, dir) = running("raise");
    drain(&events);
    edit(&dir, |json| {
        record(json, &phone)["permissions"] = json!(["read_state", "admin"]);
    });
    store.reload();

    let device = store.get(&phone).expect("phone");
    assert!(device.has(Permission::ReadState));
    assert!(!device.has(Permission::Admin), "the raise must wait");
    let seen = drain(&events);
    let views = held(&seen);
    assert_eq!(views.len(), 1, "{seen:?}");
    assert_eq!(views[0].reasons, ["more_permissions"]);
    assert_eq!(views[0].added_permissions, ["admin"]);
    assert_eq!(views[0].device_id.as_deref(), Some(phone.as_str()));
    // A restart must not absorb it: the file is back to what the host accepted.
    assert_eq!(
        record(&mut on_disk(&dir), &phone)["permissions"],
        json!(["read_state"])
    );
    let reopened = DeviceStore::open(Some(dir.join("devices.json")));
    assert!(!reopened.get(&phone).expect("phone").has(Permission::Admin));

    // Allowing it makes it real, in memory and in the file.
    let view = store
        .allow_quarantined(&views[0].id.clone(), Some("desktop"))
        .expect("allow");
    assert_eq!(view.kind, QuarantineKind::Device);
    assert!(store.get(&phone).expect("phone").has(Permission::Admin));
    assert!(store.quarantined().is_empty());
    assert!(record(&mut on_disk(&dir), &phone)["permissions"]
        .as_array()
        .expect("permissions")
        .contains(&json!("admin")));
    let resolved = drain(&events);
    assert!(resolved.iter().any(|event| matches!(
        event,
        StoreEvent::Resolved { allowed: true, by: Some(by), .. } if by == "desktop"
    )));
}

#[test]
fn a_new_device_added_by_hand_is_held_and_rejecting_drops_it() {
    let (store, events, _phone, dir) = running("new-device");
    drain(&events);
    edit(&dir, |json| {
        json["devices"].as_array_mut().expect("devices").push(json!({
            "device_id": "evil",
            "curve": "p256",
            "public_key": key(9),
            "label": "Backdoor",
            "permissions": ["read_state", "respond", "send_key", "approve", "admin"],
        }));
    });
    store.reload();

    assert!(store.get("evil").is_none());
    assert_eq!(store.len(), 2);
    let seen = drain(&events);
    let views = held(&seen);
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].reasons, ["new_device"]);
    assert_eq!(views[0].added_permissions.len(), 5);
    let serialized = serde_json::to_string(views[0]).expect("json");
    assert!(!serialized.contains(&key(9)), "a view never carries a key");
    assert_eq!(on_disk(&dir)["devices"].as_array().expect("devices").len(), 2);

    store
        .reject_quarantined(&views[0].id.clone(), Some("desktop"))
        .expect("reject");
    assert!(store.get("evil").is_none());
    assert!(store.quarantined().is_empty());
    assert!(drain(&events)
        .iter()
        .any(|event| matches!(event, StoreEvent::Resolved { allowed: false, .. })));
}

#[test]
fn an_external_revocation_is_applied_at_once() {
    let (store, events, phone, dir) = running("revoke");
    drain(&events);
    // The CLI, as a second process, revokes.
    let cli = DeviceStore::open(Some(dir.join("devices.json")));
    assert!(cli.revoke(&phone).expect("revoke"));
    store.reload();

    assert!(store.get(&phone).expect("phone").revoked);
    assert!(store.get_trusted(&phone).is_none());
    assert!(store.quarantined().is_empty());
    let seen = drain(&events);
    assert!(seen.iter().any(|event| matches!(
        event,
        StoreEvent::ExternalRestriction { what: "revoked", .. }
    )));
    assert!(seen.contains(&StoreEvent::Changed));
    assert!(held(&seen).is_empty());
}

#[test]
fn fewer_permissions_and_a_removed_device_are_applied_and_a_raise_in_the_same_edit_is_not() {
    let (store, events, phone, dir) = running("mixed");
    store.grant(&phone, Permission::Respond).expect("grant");
    let second = store
        .add_device(Curve::P256, &key(5), Some("Tablet".into()), "")
        .expect("add");
    drain(&events);
    edit(&dir, |json| {
        // The phone loses respond and asks for admin; the tablet is deleted.
        json["devices"]
            .as_array_mut()
            .expect("devices")
            .retain(|device| device["device_id"] != json!(second.device_id));
        record(json, &phone)["permissions"] = json!(["read_state", "admin"]);
    });
    store.reload();

    let device = store.get(&phone).expect("phone");
    assert!(device.has(Permission::ReadState));
    assert!(!device.has(Permission::Respond), "taking away is applied");
    assert!(!device.has(Permission::Admin), "the raise waits");
    assert!(store.get(&second.device_id).is_none(), "a removal is applied");
    let seen = drain(&events);
    assert_eq!(held(&seen).len(), 1);
    assert!(seen.iter().any(|event| matches!(
        event,
        StoreEvent::ExternalRestriction { what: "removed", .. }
    )));
}

#[test]
fn turning_tailnet_auto_accept_on_is_held_and_turning_it_off_is_applied() {
    let (store, events, _phone, dir) = running("auto");
    drain(&events);
    edit(&dir, |json| json["tailnet_auto_accept"] = json!(true));
    store.reload();
    assert!(!store.tailnet_auto_accept());
    let seen = drain(&events);
    let views = held(&seen);
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].kind, QuarantineKind::TailnetAutoAccept);
    assert_eq!(on_disk(&dir)["tailnet_auto_accept"], json!(false));

    store
        .allow_quarantined(&views[0].id.clone(), None)
        .expect("allow");
    assert!(store.tailnet_auto_accept());

    edit(&dir, |json| json["tailnet_auto_accept"] = json!(false));
    store.reload();
    assert!(!store.tailnet_auto_accept(), "less trust is applied");
    assert!(store.quarantined().is_empty());
}

#[test]
fn a_pairing_code_the_host_did_not_mint_is_held_and_its_own_are_not() {
    let (store, events, _phone, dir) = running("codes");
    let own = store.issue_enrollment_code(600.0).expect("own code");
    drain(&events);
    // The CLI mints a code from another process.
    let cli = DeviceStore::open(Some(dir.join("devices.json")));
    let foreign = cli.issue_enrollment_code(600.0).expect("foreign code");
    store.reload();

    let seen = drain(&events);
    let views = held(&seen);
    assert_eq!(views.len(), 1, "{seen:?}");
    assert_eq!(views[0].kind, QuarantineKind::PairingCodes);
    assert_eq!(views[0].codes, 1);
    let serialized = serde_json::to_string(views[0]).expect("json");
    assert!(!serialized.contains(&foreign), "a view never carries a code");
    assert!(store
        .enroll(&foreign, Curve::P256, &key(6), None, "")
        .is_err());
    // The host's own code still works.
    assert!(store.enroll(&own, Curve::P256, &key(7), None, "").is_ok());

    // Allowing the held code lets it in.
    let cli_code = foreign;
    store
        .allow_quarantined(&views[0].id.clone(), Some("desktop"))
        .expect("allow");
    assert!(store
        .enroll(&cli_code, Curve::P256, &key(6), Some("Phone 2".into()), "")
        .is_ok());
}

#[test]
fn a_revoked_device_brought_back_or_given_another_key_is_held() {
    let (store, events, phone, dir) = running("identity");
    store.revoke(&phone).expect("revoke");
    drain(&events);
    edit(&dir, |json| {
        record(json, &phone)["revoked"] = json!(false);
        record(json, &phone)["public_key"] = json!(key(8));
    });
    store.reload();

    assert!(store.get(&phone).expect("phone").revoked, "a revocation is not undone");
    let seen = drain(&events);
    let views = held(&seen);
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].reasons, ["identity_changed", "unrevoked"]);
}

#[test]
fn the_same_edit_found_twice_is_one_held_change_and_one_notice() {
    let (store, events, phone, dir) = running("twice");
    drain(&events);
    let raise = |json: &mut Value| {
        record(json, &phone)["permissions"] = json!(["read_state", "admin"]);
    };
    edit(&dir, raise);
    store.reload();
    edit(&dir, raise);
    store.reload();

    assert_eq!(store.quarantined().len(), 1);
    assert_eq!(held(&drain(&events)).len(), 1, "one notice for one proposal");
    assert!(!store.get(&phone).expect("phone").has(Permission::Admin));
}

#[test]
fn a_change_for_a_device_revoked_in_the_meantime_cannot_be_allowed() {
    let (store, events, phone, dir) = running("moot");
    drain(&events);
    edit(&dir, |json| {
        record(json, &phone)["permissions"] = json!(["read_state", "admin"]);
    });
    store.reload();
    let id = store.quarantined()[0].id.clone();
    store.revoke(&phone).expect("revoke");

    assert_eq!(
        store.allow_quarantined(&id, None).err(),
        Some(QuarantineError::Revoked)
    );
    assert!(store.get(&phone).expect("phone").revoked);
    assert!(!store.get(&phone).expect("phone").has(Permission::Admin));
    assert!(store.quarantined().is_empty());
    assert_eq!(
        store.allow_quarantined(&id, None).err(),
        Some(QuarantineError::NotFound)
    );
}

#[test]
fn the_first_read_is_the_baseline_and_a_store_that_trusts_writes_takes_them() {
    let dir = TestDir::new("auth-quarantine-baseline");
    let path = dir.join("devices.json");
    let writer = DeviceStore::open(Some(path.clone()));
    let phone = writer
        .add_device(Curve::P256, &key(4), None, "")
        .expect("add");
    writer.grant(&phone.device_id, Permission::Admin).expect("grant");

    let started = DeviceStore::open(Some(path.clone()));
    assert!(started.get(&phone.device_id).expect("phone").has(Permission::Admin));
    assert!(started.quarantined().is_empty());

    let trusting = DeviceStore::open(Some(path));
    trusting.trust_external_writes();
    writer.add_device(Curve::P256, &key(5), None, "").expect("add");
    trusting.reload();
    assert_eq!(trusting.len(), 2, "no quarantine when it is switched off");
}

#[test]
fn every_own_change_tells_the_clients_but_a_sighting_does_not() {
    let (store, events, phone, _dir) = running("changed");
    drain(&events);
    store.touch(&phone).expect("touch");
    assert!(drain(&events).is_empty(), "last_seen is not news");
    store.set_tailnet_auto_accept(true).expect("policy");
    assert_eq!(drain(&events), [StoreEvent::Changed]);
}

#[test]
fn with_no_admin_there_is_nobody_to_ask_and_the_file_is_taken() {
    let dir = TestDir::new("auth-quarantine-bootstrap");
    let path = dir.join("devices.json");
    let daemon = DeviceStore::open(Some(path.clone()));
    let events = daemon.take_events().expect("events");
    // The desktop's first run: the CLI mints a code, and later grants the new device.
    let cli = DeviceStore::open(Some(path));
    let code = cli.issue_enrollment_code_for(600.0, true).expect("code");
    daemon.reload();
    let device = daemon
        .enroll(&code, Curve::P256, &key(4), Some("Desktop".into()), "")
        .expect("the code is good");
    let cli = DeviceStore::open(Some(dir.join("devices.json")));
    cli.grant(&device.device_id, Permission::Admin).expect("grant");
    daemon.reload();

    assert!(daemon.get(&device.device_id).expect("device").has(Permission::Admin));
    assert!(held(&drain(&events)).is_empty());

    // From now on there is somebody to ask.
    let cli = DeviceStore::open(Some(dir.join("devices.json")));
    cli.grant(&device.device_id, Permission::Approve).expect("grant");
    daemon.reload();
    assert!(!daemon.get(&device.device_id).expect("device").has(Permission::Approve));
    assert_eq!(daemon.quarantined().len(), 1);
}
