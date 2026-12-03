//! The mail login service behind the API routes, over a scripted transport. The
//! answers may carry no device code, token or upload URL.

mod mail_support;

use std::sync::Arc;
use std::time::Duration;

use excubia_chat::ChatStore;
use excubia_host::mail_api::{LoginStatus, MailLogins};
use excubia_mail::auth::Tenant;
use excubia_mail::{AccountStore, FileKey, HttpResponse, HttpTransport, MailError};
use excubia_test_dir::TestDir;
use mail_support::{device_answer, ok, token_answer, Scripted, ACCESS, DEVICE, REFRESH, USER_CODE};
use serde_json::json;

fn service(dir: &TestDir, transport: &Arc<Scripted>, client_id: Option<&str>) -> MailLogins {
    let store =
        AccountStore::open(dir.join("accounts"), &FileKey::new(dir.join("key"))).expect("store");
    let transport: Arc<dyn HttpTransport> = transport.clone();
    MailLogins::new(
        transport,
        Arc::new(store),
        client_id.map(str::to_owned),
        Arc::new(ChatStore::in_memory().expect("chat")),
    )
}

/// Polls the status until the background login has an answer.
async fn settled(logins: &MailLogins, login_id: &str) -> LoginStatus {
    for _ in 0..500 {
        let status = logins.status(login_id).expect("a known login");
        if status != LoginStatus::Pending {
            return status;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the login never settled");
}

#[tokio::test]
async fn the_start_answer_has_the_user_code_and_never_the_device_code() {
    let dir = TestDir::new("mail-api-start");
    let transport = Arc::new(Scripted::new(vec![device_answer()]));
    let logins = service(&dir, &transport, Some("app"));

    let start = logins
        .start("trabajo", Tenant::Organizations, None)
        .await
        .expect("start");

    assert_eq!(start.user_code, USER_CODE);
    assert_eq!(start.verification_uri, "https://microsoft.com/devicelogin");
    let wire = serde_json::to_string(&start).expect("json");
    assert!(!wire.contains(DEVICE), "{wire}");
    settled(&logins, &start.login_id).await;
}

#[tokio::test]
async fn a_finished_login_saves_the_account_and_lists_it_without_tokens() {
    let dir = TestDir::new("mail-api-ok");
    let transport = Arc::new(Scripted::new(vec![
        device_answer(),
        token_answer(),
        ok(json!({"userPrincipalName": "ana@example.com"})),
    ]));
    let logins = service(&dir, &transport, Some("app"));
    let start = logins
        .start("trabajo", Tenant::Organizations, None)
        .await
        .expect("start");

    let status = settled(&logins, &start.login_id).await;

    assert_eq!(
        status,
        LoginStatus::Ok {
            label: "trabajo".to_owned(),
            upn: "ana@example.com".to_owned(),
        }
    );
    let accounts = logins.accounts().expect("accounts");
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0].upn, "ana@example.com");
    let wire = serde_json::to_string(&accounts).expect("json");
    assert!(!wire.contains(ACCESS) && !wire.contains(REFRESH), "{wire}");
}

#[tokio::test]
async fn a_login_the_user_refuses_ends_as_denied() {
    let dir = TestDir::new("mail-api-denied");
    let refused = HttpResponse {
        status: 400,
        body: json!({"error": "access_denied"}).to_string(),
    };
    let transport = Arc::new(Scripted::new(vec![device_answer(), refused]));
    let logins = service(&dir, &transport, Some("app"));
    let start = logins
        .start("trabajo", Tenant::Organizations, None)
        .await
        .expect("start");

    assert_eq!(settled(&logins, &start.login_id).await, LoginStatus::Denied);
    assert!(logins.accounts().expect("accounts").is_empty());
}

#[tokio::test]
async fn a_login_id_this_host_never_issued_is_invalid_input() {
    let dir = TestDir::new("mail-api-unknown");
    let transport = Arc::new(Scripted::new(vec![]));
    let logins = service(&dir, &transport, Some("app"));

    let error = logins.status("no-existe").expect_err("unknown");

    assert!(matches!(error, MailError::InvalidInput(_)));
    assert_eq!(error.code(), "mail_invalid_input");
}

#[tokio::test]
async fn without_a_client_id_no_login_starts() {
    let dir = TestDir::new("mail-api-unconfigured");
    let transport = Arc::new(Scripted::new(vec![]));
    let logins = service(&dir, &transport, None);

    let error = logins
        .start("trabajo", Tenant::Organizations, None)
        .await
        .expect_err("not configured");

    assert_eq!(error.code(), "mail_not_configured");
    assert!(transport.asked().is_empty());
}

/// alpha.15/16 sandbox: the person typed «Prueba ficticia» and the store refused it as a file name. Now the
/// name is free: the label is made from it and the name stays as the one shown.
#[tokio::test]
async fn a_natural_name_signs_in_under_a_safe_label_and_is_shown_as_typed() {
    let dir = TestDir::new("mail-api-natural");
    let transport = Arc::new(Scripted::new(vec![
        device_answer(),
        token_answer(),
        ok(json!({"userPrincipalName": "ana@example.com"})),
    ]));
    let logins = service(&dir, &transport, Some("app"));

    let start = logins
        .start("  Prueba ficticia ", Tenant::Consumers, None)
        .await
        .expect("start");
    let status = settled(&logins, &start.login_id).await;

    assert_eq!(
        status,
        LoginStatus::Ok {
            label: "Prueba-ficticia".to_owned(),
            upn: "ana@example.com".to_owned(),
        }
    );
    // The client polls with what it typed, and also finds it by the label.
    assert_eq!(logins.status_of("Prueba ficticia").expect("typed"), status);
    assert_eq!(logins.status_of("Prueba-ficticia").expect("label"), status);
    let accounts = logins.accounts().expect("accounts");
    assert_eq!(accounts[0].label, "Prueba-ficticia");
    assert_eq!(accounts[0].display_name, "Prueba ficticia");
    assert!(dir.join("accounts").join("Prueba-ficticia.json").exists());
}

#[tokio::test]
async fn two_names_with_the_same_label_both_sign_in_without_error() {
    let dir = TestDir::new("mail-api-collision");
    let transport = Arc::new(Scripted::new(vec![
        device_answer(),
        token_answer(),
        ok(json!({"userPrincipalName": "uno@example.com"})),
        device_answer(),
        token_answer(),
        ok(json!({"userPrincipalName": "dos@example.com"})),
    ]));
    let logins = service(&dir, &transport, Some("app"));

    let first = logins
        .start("Correo de Ana", Tenant::Consumers, None)
        .await
        .expect("first");
    settled(&logins, &first.login_id).await;
    let second = logins
        .start("Correo-de-Ana", Tenant::Consumers, None)
        .await
        .expect("a second name with the same label is not an error");
    settled(&logins, &second.login_id).await;

    let accounts = logins.accounts().expect("accounts");
    let shown: Vec<_> = accounts
        .iter()
        .map(|a| (a.label.as_str(), a.display_name.as_str()))
        .collect();
    assert_eq!(
        shown,
        [
            ("Correo-de-Ana", "Correo de Ana"),
            ("Correo-de-Ana-2", "Correo-de-Ana"),
        ]
    );
}

#[tokio::test]
async fn signing_in_again_under_the_same_name_renews_that_account() {
    let dir = TestDir::new("mail-api-renew");
    let transport = Arc::new(Scripted::new(vec![
        device_answer(),
        token_answer(),
        ok(json!({"userPrincipalName": "ana@example.com"})),
        device_answer(),
        token_answer(),
        ok(json!({"userPrincipalName": "ana@example.com"})),
    ]));
    let logins = service(&dir, &transport, Some("app"));
    for _ in 0..2 {
        let start = logins
            .start("Trabajo personal", Tenant::Consumers, None)
            .await
            .expect("start");
        settled(&logins, &start.login_id).await;
    }
    assert_eq!(logins.accounts().expect("accounts").len(), 1);
}

#[tokio::test]
async fn an_empty_or_control_name_is_still_refused_before_microsoft_is_asked() {
    for name in ["", "   ", "a\nb", &"x".repeat(65)] {
        let dir = TestDir::new("mail-api-bad-name");
        let transport = Arc::new(Scripted::new(vec![device_answer()]));
        let logins = service(&dir, &transport, Some("app"));

        let error = logins
            .start(name, Tenant::Consumers, None)
            .await
            .expect_err(name);

        assert_eq!(error.code(), "mail_invalid_input", "{name:?}");
        assert!(transport.asked().is_empty(), "{name:?} reached Microsoft");
    }
}

#[tokio::test]
async fn a_plain_name_and_an_address_still_sign_in() {
    for label in [
        "Personal",
        "trabajo-1",
        "ana.perez@outlook.com",
        "Día libre ñandú",
    ] {
        let dir = TestDir::new("mail-api-good-label");
        let transport = Arc::new(Scripted::new(vec![device_answer()]));
        let logins = service(&dir, &transport, Some("app"));
        let start = logins
            .start(label, Tenant::Consumers, None)
            .await
            .expect(label);
        settled(&logins, &start.login_id).await;
    }
}

// --- Label reservation while Microsoft is asked (alpha.17 account review) ---

/// What the device-code endpoint does in these tests; every other call goes to the script.
enum DeviceStep {
    /// Holds each start until `n` of them are inside the call, so they overlap for certain.
    Meet(tokio::sync::Barrier),
    /// The first start fails; later ones go through.
    FailFirst(std::sync::atomic::AtomicBool),
    /// The first start never answers (the caller gives up); later ones go through.
    HangFirst(std::sync::atomic::AtomicBool),
}

struct Controlled {
    script: Arc<Scripted>,
    step: DeviceStep,
}

impl Controlled {
    fn new(script: &Arc<Scripted>, step: DeviceStep) -> Arc<Self> {
        Arc::new(Self {
            script: script.clone(),
            step,
        })
    }
}

#[async_trait::async_trait]
impl HttpTransport for Controlled {
    async fn post_form(&self, url: &str, form: &[(&str, &str)]) -> Result<HttpResponse, MailError> {
        use std::sync::atomic::Ordering;
        if url.ends_with("oauth2/v2.0/devicecode") {
            match &self.step {
                DeviceStep::Meet(barrier) => {
                    barrier.wait().await;
                }
                DeviceStep::FailFirst(first) => {
                    if first.swap(false, Ordering::SeqCst) {
                        return Err(MailError::BadResponse(excubia_mail::Redacted::new(
                            "scripted start failure",
                        )));
                    }
                }
                DeviceStep::HangFirst(first) => {
                    if first.swap(false, Ordering::SeqCst) {
                        std::future::pending::<()>().await;
                    }
                }
            }
        }
        // Answered by address, not by queue, so logins running together cannot take each other's answer.
        if url.ends_with("oauth2/v2.0/devicecode") {
            return Ok(device_answer());
        }
        if url.ends_with("oauth2/v2.0/token") {
            return Ok(token_answer());
        }
        self.script.post_form(url, form).await
    }
    async fn get_json(&self, url: &str, bearer: &str) -> Result<HttpResponse, MailError> {
        self.script.get_json(url, bearer).await
    }
    async fn post_json(
        &self,
        url: &str,
        bearer: &str,
        body: &serde_json::Value,
    ) -> Result<HttpResponse, MailError> {
        self.script.post_json(url, bearer, body).await
    }
    async fn patch_json(
        &self,
        url: &str,
        bearer: &str,
        body: &serde_json::Value,
    ) -> Result<HttpResponse, MailError> {
        self.script.patch_json(url, bearer, body).await
    }
    async fn post_action(&self, url: &str, bearer: &str) -> Result<HttpResponse, MailError> {
        self.script.post_action(url, bearer).await
    }
    async fn put_bytes(
        &self,
        url: &str,
        content_type: &str,
        bytes: &[u8],
    ) -> Result<HttpResponse, MailError> {
        self.script.put_bytes(url, content_type, bytes).await
    }
    async fn put_range(
        &self,
        url: &str,
        content_range: &str,
        bytes: Vec<u8>,
    ) -> Result<HttpResponse, MailError> {
        self.script.put_range(url, content_range, bytes).await
    }
    async fn get_upload_status(&self, url: &str) -> Result<HttpResponse, MailError> {
        self.script.get_upload_status(url).await
    }
}

fn service_over(dir: &TestDir, transport: Arc<dyn HttpTransport>) -> MailLogins {
    let store =
        AccountStore::open(dir.join("accounts"), &FileKey::new(dir.join("key"))).expect("store");
    MailLogins::new(
        transport,
        Arc::new(store),
        Some("app".to_owned()),
        Arc::new(ChatStore::in_memory().expect("chat")),
    )
}

/// Two logins started together, both held inside the Microsoft call, with names that become the
/// same label («Día libre» and «Dia libre» both give `Dia-libre`): each gets its own label, and
/// both accounts are saved. Before the label was reserved ahead of the network call, both picked
/// `Dia-libre` and the second sign-in overwrote the first account.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_logins_started_together_with_the_same_label_keep_both_accounts() {
    let dir = TestDir::new("mail-api-concurrent");
    let script = Arc::new(Scripted::new(vec![
        ok(json!({"userPrincipalName": "uno@example.com"})),
        ok(json!({"userPrincipalName": "dos@example.com"})),
    ]));
    let transport = Controlled::new(&script, DeviceStep::Meet(tokio::sync::Barrier::new(2)));
    let logins = service_over(&dir, transport);

    let (a, b) = (logins.clone(), logins.clone());
    let first = tokio::spawn(async move { a.start("Día libre", Tenant::Consumers, None).await });
    let second = tokio::spawn(async move { b.start("Dia libre", Tenant::Consumers, None).await });
    // The barrier only opens when both starts are inside the call at the same time.
    let both = tokio::time::timeout(Duration::from_secs(10), async {
        (first.await, second.await)
    })
    .await
    .expect("both starts were in flight together");
    let first = both.0.expect("task").expect("first start");
    let second = both.1.expect("task").expect("second start");
    let one = settled(&logins, &first.login_id).await;
    let two = settled(&logins, &second.login_id).await;

    let (LoginStatus::Ok { label: l1, .. }, LoginStatus::Ok { label: l2, .. }) = (&one, &two)
    else {
        panic!("both logins should save: {one:?} / {two:?}");
    };
    assert_ne!(
        l1.to_lowercase(),
        l2.to_lowercase(),
        "the two logins chose one label"
    );
    let mut labels = vec![l1.clone(), l2.clone()];
    labels.sort();
    assert_eq!(labels, ["Dia-libre", "Dia-libre-2"]);
    let accounts = logins.accounts().expect("accounts");
    assert_eq!(
        accounts.len(),
        2,
        "one account overwrote the other: {accounts:?}"
    );
    let mut shown: Vec<_> = accounts.iter().map(|a| a.display_name.as_str()).collect();
    shown.sort();
    assert_eq!(shown, ["Dia libre", "Día libre"]);
    let mut upns: Vec<_> = accounts.iter().map(|a| a.upn.as_str()).collect();
    upns.sort();
    assert_eq!(upns, ["dos@example.com", "uno@example.com"]);
}

/// A name already saved keeps its label when it signs in again while another login is pending.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_old_account_renews_in_place_while_a_new_name_is_pending() {
    let dir = TestDir::new("mail-api-concurrent-renew");
    let script = Arc::new(Scripted::new(vec![
        ok(json!({"userPrincipalName": "ana@example.com"})),
        ok(json!({"userPrincipalName": "ana@example.com"})),
        ok(json!({"userPrincipalName": "luis@example.com"})),
    ]));
    let transport = Controlled::new(&script, DeviceStep::Meet(tokio::sync::Barrier::new(1)));
    let logins = service_over(&dir, transport);
    let old = logins
        .start("Trabajo", Tenant::Consumers, None)
        .await
        .expect("old");
    settled(&logins, &old.login_id).await;

    let (again, new) = tokio::join!(
        logins.start("Trabajo", Tenant::Consumers, None),
        logins.start("Trabajo 2", Tenant::Consumers, None)
    );
    let (again, new) = (again.expect("again"), new.expect("new"));
    settled(&logins, &again.login_id).await;
    settled(&logins, &new.login_id).await;

    let labels: Vec<_> = logins
        .accounts()
        .expect("accounts")
        .into_iter()
        .map(|a| a.label)
        .collect();
    assert_eq!(labels, ["Trabajo", "Trabajo-2"]);
}

/// A start that fails at Microsoft gives its label back: the next start of that name gets it.
#[tokio::test]
async fn a_failed_start_gives_its_label_back() {
    let dir = TestDir::new("mail-api-release-failed");
    let script = Arc::new(Scripted::new(vec![ok(
        json!({"userPrincipalName": "ana@example.com"}),
    )]));
    let transport = Controlled::new(
        &script,
        DeviceStep::FailFirst(std::sync::atomic::AtomicBool::new(true)),
    );
    let logins = service_over(&dir, transport);

    let error = logins
        .start("Correo de Ana", Tenant::Consumers, None)
        .await
        .expect_err("the first start fails");
    assert_eq!(error.code(), "mail_bad_response");
    assert!(
        logins.status_of("Correo de Ana").is_err(),
        "a failed start left a login behind"
    );

    let start = logins
        .start("Correo-de-Ana", Tenant::Consumers, None)
        .await
        .expect("second start");
    let status = settled(&logins, &start.login_id).await;
    assert_eq!(
        status,
        LoginStatus::Ok {
            label: "Correo-de-Ana".to_owned(),
            upn: "ana@example.com".to_owned(),
        },
        "the label of the failed start was not released"
    );
}

/// A start the caller drops while Microsoft has not answered gives its label back too.
#[tokio::test]
async fn a_cancelled_start_gives_its_label_back() {
    let dir = TestDir::new("mail-api-release-cancelled");
    let script = Arc::new(Scripted::new(vec![ok(
        json!({"userPrincipalName": "ana@example.com"}),
    )]));
    let transport = Controlled::new(
        &script,
        DeviceStep::HangFirst(std::sync::atomic::AtomicBool::new(true)),
    );
    let logins = service_over(&dir, transport);

    let cancelled = tokio::time::timeout(
        Duration::from_millis(100),
        logins.start("Correo de Ana", Tenant::Consumers, None),
    )
    .await;
    assert!(
        cancelled.is_err(),
        "the first start should have been left hanging"
    );
    assert!(
        logins.status_of("Correo de Ana").is_err(),
        "a cancelled start left a login behind"
    );

    let start = logins
        .start("Correo-de-Ana", Tenant::Consumers, None)
        .await
        .expect("second start");
    let status = settled(&logins, &start.login_id).await;
    assert_eq!(
        status,
        LoginStatus::Ok {
            label: "Correo-de-Ana".to_owned(),
            upn: "ana@example.com".to_owned(),
        },
        "the label of the cancelled start was not released"
    );
}
