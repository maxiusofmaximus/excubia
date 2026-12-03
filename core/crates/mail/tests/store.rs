mod support;

use excubia_mail::{Account, AccountStore, FileKey, MailError, Secret, Tenant, Tokens};
use excubia_test_dir::TestDir;

const ACCESS: &str = "access-token-en-claro-que-no-debe-tocar-el-disco";
const REFRESH: &str = "refresh-token-en-claro-que-no-debe-tocar-el-disco";

fn account(label: &str) -> Account {
    Account::new(
        label,
        Tenant::Organizations,
        "ana@example.com",
        Tokens::new(ACCESS, Some(Secret::new(REFRESH)), 3600),
    )
}

#[test]
fn an_account_round_trips_and_never_lands_in_clear_on_disk() {
    let dir = TestDir::new("mail-store");
    let accounts = dir.join("accounts");
    let key_path = dir.join("master.key");
    let store = AccountStore::open(&accounts, &FileKey::new(&key_path)).expect("store");
    store.save(&account("trabajo")).expect("save");

    let raw = std::fs::read(accounts.join("trabajo.json")).expect("account file");
    let text = String::from_utf8_lossy(&raw);
    assert!(
        !text.contains(ACCESS),
        "the access token is in clear: {text}"
    );
    assert!(
        !text.contains(REFRESH),
        "the refresh token is in clear: {text}"
    );
    assert!(text.contains("\"nonce\""));
    assert!(text.contains("\"data\""));
    assert!(key_path.exists(), "the master key file must exist");

    let reopened = AccountStore::open(&accounts, &FileKey::new(&key_path)).expect("reopen");
    let loaded = reopened.load("trabajo").expect("load").expect("account");
    assert_eq!(loaded.label, "trabajo");
    assert_eq!(loaded.tenant, Tenant::Organizations);
    assert_eq!(loaded.upn, "ana@example.com");
    assert_eq!(loaded.tokens.access_token(), ACCESS);
    assert_eq!(loaded.tokens.refresh_token(), Some(REFRESH));
    assert_eq!(loaded.tokens.expires_in(), 3600);
}

#[test]
fn a_label_is_made_from_a_natural_name() {
    use excubia_mail::{check_account_label, label_for_name};
    for (name, label) in [
        ("Prueba ficticia", "Prueba-ficticia"),
        ("Trabajo personal", "Trabajo-personal"),
        ("Correo de Ana", "Correo-de-Ana"),
        ("Día Ñandú «único»", "Dia-Nandu-unico"),
        ("Trabajo", "Trabajo"),
        ("ana.perez@outlook.com", "ana.perez@outlook.com"),
        ("  .oculta/../x  ", "oculta-..-x"),
        ("日本語", "cuenta"),
        ("¿¿??", "cuenta"),
    ] {
        assert_eq!(label_for_name(name), label, "{name}");
        check_account_label(label).expect(label);
    }
    let long = label_for_name(&"ñ".repeat(64));
    assert!(long.len() <= 56 && check_account_label(&long).is_ok(), "{long}");
}

#[test]
fn resolve_label_keeps_old_accounts_and_never_collides() {
    let dir = TestDir::new("mail-store-resolve");
    let store =
        AccountStore::open(dir.join("accounts"), &FileKey::new(dir.join("key"))).expect("store");
    // An account saved before free names: no display name, the label is the name.
    store.save(&account("Trabajo")).expect("save");
    let legacy = store.load("Trabajo").expect("load").expect("account");
    assert_eq!(legacy.display_name, None);
    assert_eq!(legacy.shown_name(), "Trabajo");

    // The same name renews it; the same name in another case is a new account, not a clash on disk.
    assert_eq!(
        store.resolve_label("Trabajo", &[]).expect("same"),
        ("Trabajo".to_owned(), None)
    );
    assert_eq!(
        store.resolve_label("trabajo", &[]).expect("case"),
        ("trabajo-2".to_owned(), Some("trabajo".to_owned()))
    );
    // A login still waiting holds its label.
    assert_eq!(
        store
            .resolve_label("Correo de Ana", &["correo-de-ana".to_owned()])
            .expect("reserved"),
        ("Correo-de-Ana-2".to_owned(), Some("Correo de Ana".to_owned()))
    );
    assert!(store.resolve_label("  ", &[]).is_err());
}

#[test]
fn a_display_name_round_trips_and_an_old_file_has_none() {
    let dir = TestDir::new("mail-store-display");
    let store =
        AccountStore::open(dir.join("accounts"), &FileKey::new(dir.join("key"))).expect("store");
    store
        .save(&account("Prueba-ficticia").named("Prueba ficticia"))
        .expect("save");
    store.save(&account("viejo")).expect("save");

    let named = store.load("Prueba-ficticia").expect("load").expect("account");
    assert_eq!(named.display_name.as_deref(), Some("Prueba ficticia"));
    assert_eq!(named.shown_name(), "Prueba ficticia");
    assert_eq!(
        store.resolve_label("Prueba ficticia", &[]).expect("again").0,
        "Prueba-ficticia"
    );
    let old = store.load("viejo").expect("load").expect("account");
    assert_eq!(old.display_name, None);
}

#[test]
fn labels_list_the_accounts_and_remove_forgets_one() {
    let dir = TestDir::new("mail-store-labels");
    let store =
        AccountStore::open(dir.join("accounts"), &FileKey::new(dir.join("key"))).expect("store");
    store.save(&account("trabajo")).expect("save");
    store.save(&account("personal")).expect("save");
    assert_eq!(store.labels().expect("labels"), ["personal", "trabajo"]);

    store.remove("trabajo").expect("remove");
    store.remove("trabajo").expect("removing twice is fine");

    assert_eq!(store.labels().expect("labels"), ["personal"]);
    assert!(store.load("trabajo").expect("load").is_none());
}

#[test]
fn a_missing_account_is_none() {
    let dir = TestDir::new("mail-store-missing");
    let store =
        AccountStore::open(dir.join("accounts"), &FileKey::new(dir.join("key"))).expect("store");
    assert!(store.load("nadie").expect("load").is_none());
}

#[test]
fn an_account_saved_before_the_rules_consent_still_loads_without_it() {
    let dir = TestDir::new("mail-store-old-rules");
    let accounts = dir.join("accounts");
    let key_path = dir.join("key");
    let store = AccountStore::open(&accounts, &FileKey::new(&key_path)).expect("store");
    let with_send = account("trabajo").with_send(Tokens::new("send-access", None, 3600));
    store.save(&with_send).expect("save");

    let reopened = AccountStore::open(&accounts, &FileKey::new(&key_path)).expect("reopen");
    let loaded = reopened.load("trabajo").expect("load").expect("account");
    assert!(!loaded.rules_enabled());
    assert!(loaded.send_enabled());
    assert_eq!(loaded.tokens.access_token(), ACCESS);
    assert_eq!(
        loaded.send.as_ref().expect("send").access_token(),
        "send-access"
    );
}

#[test]
fn the_rules_consent_joins_an_account_without_touching_login_or_send() {
    let original = account("trabajo").with_send(Tokens::new("send-access", None, 3600));
    let consented = original
        .clone()
        .with_rules(Tokens::new("rules-access", None, 3600));

    assert!(consented.rules_enabled());
    assert!(consented.send_enabled());
    assert_eq!(consented.tokens.access_token(), ACCESS);
    assert_eq!(
        consented.send.as_ref().expect("send").access_token(),
        "send-access"
    );
    assert_eq!(
        consented.rules.as_ref().expect("rules").access_token(),
        "rules-access"
    );

    let revoked = consented.without_rules();
    assert!(!revoked.rules_enabled());
    assert!(revoked.send_enabled());
    assert_eq!(revoked.tokens.access_token(), ACCESS);
    assert_eq!(
        revoked.send.as_ref().expect("send").access_token(),
        "send-access"
    );
}

#[test]
fn a_tampered_account_file_is_refused() {
    let dir = TestDir::new("mail-store-tampered");
    let accounts = dir.join("accounts");
    let store = AccountStore::open(&accounts, &FileKey::new(dir.join("key"))).expect("store");
    store.save(&account("trabajo")).expect("save");

    let path = accounts.join("trabajo.json");
    let text = std::fs::read_to_string(&path).expect("read");
    let tampered = text.replacen("\"data\":\"", "\"data\":\"AAAA", 1);
    std::fs::write(&path, tampered).expect("write");
    let error = store.load("trabajo").expect_err("tampered");
    assert!(matches!(error, MailError::Store(_)));
    assert_eq!(error.code(), "mail_store_error");
}

#[test]
fn a_label_cannot_escape_the_accounts_directory() {
    let dir = TestDir::new("mail-store-label");
    let accounts = dir.join("accounts");
    let store = AccountStore::open(&accounts, &FileKey::new(dir.join("key"))).expect("store");
    let error = store.save(&account("../fuera")).expect_err("bad label");
    assert!(matches!(error, MailError::InvalidInput(_)));
    assert_eq!(error.code(), "mail_invalid_input");
    assert!(!dir.join("fuera.json").exists());
}
