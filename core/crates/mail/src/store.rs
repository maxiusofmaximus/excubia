//! Accounts at rest: one AES-256-GCM file per label, with the master key in
//! the Windows Credential Manager (reusing `excubia-persist`'s store, so this
//! crate keeps its `forbid(unsafe_code)`) or in an owner-only `0600` file on
//! other platforms.
//!
//! The plaintext of an account file never touches disk: [`AccountStore::save`]
//! encrypts the JSON first and the envelope holds only a nonce and ciphertext.

use std::fmt;
use std::path::PathBuf;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::auth::{Tenant, Tokens};
use crate::error::MailError;
use crate::redact::{Redacted, Secret};

const KEY_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
const FORMAT_VERSION: u8 = 1;
#[cfg(not(windows))]
const KEY_FILE: &str = "master.key";
const ACCOUNT_SUFFIX: &str = ".json";
const MAX_LABEL_BYTES: usize = 64;
const MAX_NAME_CHARS: usize = 64;

/// One signed-in mailbox. `send` holds the tokens of the send consent: present
/// only after the owner grants `Mail.Send` (MAIL2A), and removed by revoking it.
/// `rules` holds the tokens of the rules consent (F3A) in the same way.
#[derive(Clone)]
pub struct Account {
    /// The identifier: what the store file is named after. Always passes `validate_label`.
    pub label: String,
    /// The name the person typed («Prueba ficticia»), shown wherever the account shows. `None` for an
    /// account saved before names were free: its label is then what the person typed.
    pub display_name: Option<String>,
    pub tenant: Tenant,
    pub upn: String,
    pub tokens: Tokens,
    pub send: Option<Tokens>,
    pub rules: Option<Tokens>,
}

impl Account {
    pub fn new(
        label: impl Into<String>,
        tenant: Tenant,
        upn: impl Into<String>,
        tokens: Tokens,
    ) -> Self {
        Self {
            label: label.into(),
            display_name: None,
            tenant,
            upn: upn.into(),
            tokens,
            send: None,
            rules: None,
        }
    }

    /// The same account shown under the name the person typed.
    pub fn named(self, display_name: impl Into<String>) -> Self {
        Self {
            display_name: Some(display_name.into()),
            ..self
        }
    }

    /// What to show for this account: the typed name, or the label of an older account.
    pub fn shown_name(&self) -> &str {
        self.display_name.as_deref().unwrap_or(&self.label)
    }

    /// The same account with rotated login tokens; the send and rules consents
    /// are kept.
    pub fn renewed(&self, tokens: Tokens) -> Self {
        Self {
            tokens,
            ..self.clone()
        }
    }

    /// The same account with the send consent granted.
    pub fn with_send(&self, send: Tokens) -> Self {
        Self {
            send: Some(send),
            ..self.clone()
        }
    }

    /// The same account with the send consent revoked (its tokens forgotten).
    pub fn without_send(&self) -> Self {
        Self {
            send: None,
            ..self.clone()
        }
    }

    /// The same account with the rules consent granted.
    pub fn with_rules(&self, rules: Tokens) -> Self {
        Self {
            rules: Some(rules),
            ..self.clone()
        }
    }

    /// The same account with the rules consent revoked (its tokens forgotten).
    pub fn without_rules(&self) -> Self {
        Self {
            rules: None,
            ..self.clone()
        }
    }

    pub fn send_enabled(&self) -> bool {
        self.send.is_some()
    }

    pub fn rules_enabled(&self) -> bool {
        self.rules.is_some()
    }
}

impl fmt::Debug for Account {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Account")
            .field("label", &self.label)
            .field("display_name", &self.display_name)
            .field("tenant", &self.tenant)
            .field("upn", &self.upn)
            .field("tokens", &self.tokens)
            .field("send", &self.send)
            .field("rules", &self.rules)
            .finish()
    }
}

/// Where the AES key comes from. Implementations never log the key.
pub trait KeySource: Send + Sync {
    fn master_key(&self) -> Result<[u8; KEY_BYTES], MailError>;
}

/// An owner-only key file, for platforms without a credential store and for
/// tests. The file is created on first use and read unchanged afterwards.
pub struct FileKey {
    path: PathBuf,
}

impl FileKey {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }
}

impl KeySource for FileKey {
    fn master_key(&self) -> Result<[u8; KEY_BYTES], MailError> {
        match std::fs::read(&self.path) {
            Ok(raw) => key_from_bytes(&raw),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let key = random_bytes::<KEY_BYTES>()?;
                excubia_persist::write_secret_atomic(&self.path, &key).map_err(store_error)?;
                Ok(key)
            }
            Err(error) => Err(store_error(error)),
        }
    }
}

#[cfg(windows)]
pub use windows_key::CredentialKey;

#[cfg(windows)]
mod windows_key {
    use excubia_persist::credential::{CredentialManager, SecretStore};

    use super::{key_from_bytes, random_bytes, store_error, KeySource, KEY_BYTES};
    use crate::error::MailError;
    use crate::master_key::adopt_master_key;

    const TARGET: &str = "excubia/mail-master-key";
    /// legacy: the name before the rename; its key is moved to `TARGET` once.
    const LEGACY_TARGET: &str = "herdr-notify/mail-master-key";

    /// The Windows secret store that holds the master key.
    pub struct CredentialKey {
        store: CredentialManager,
        legacy: CredentialManager,
    }

    impl CredentialKey {
        pub fn new() -> Self {
            Self {
                store: CredentialManager::new(TARGET),
                legacy: CredentialManager::new(LEGACY_TARGET),
            }
        }
    }

    impl Default for CredentialKey {
        fn default() -> Self {
            Self::new()
        }
    }

    impl KeySource for CredentialKey {
        fn master_key(&self) -> Result<[u8; KEY_BYTES], MailError> {
            if let Some(raw) = adopt_master_key(&self.store, &self.legacy).map_err(store_error)? {
                return key_from_bytes(&raw);
            }
            let key = random_bytes::<KEY_BYTES>()?;
            self.store.write(&key).map_err(store_error)?;
            Ok(key)
        }
    }
}

/// The account files of one host. The key is loaded once at `open`.
pub struct AccountStore {
    dir: PathBuf,
    cipher: Aes256Gcm,
}

impl AccountStore {
    pub fn open(dir: impl Into<PathBuf>, key_source: &dyn KeySource) -> Result<Self, MailError> {
        let dir = dir.into();
        let key = key_source.master_key()?;
        let cipher = Aes256Gcm::new_from_slice(&key)
            .map_err(|_| MailError::Store(Redacted::new("the master key has an invalid length")))?;
        std::fs::create_dir_all(&dir).map_err(store_error)?;
        Ok(Self { dir, cipher })
    }

    /// Open with the platform key: Credential Manager on Windows, a `0600`
    /// file next to the accounts elsewhere.
    pub fn open_default(dir: impl Into<PathBuf>) -> Result<Self, MailError> {
        let dir = dir.into();
        #[cfg(windows)]
        {
            Self::open(dir, &CredentialKey::new())
        }
        #[cfg(not(windows))]
        {
            let key = FileKey::new(dir.join(KEY_FILE));
            Self::open(dir, &key)
        }
    }

    pub fn save(&self, account: &Account) -> Result<(), MailError> {
        let path = self.path(&account.label)?;
        let stored = StoredAccount::from(account);
        let plaintext = serde_json::to_vec(&stored).map_err(store_error)?;
        let nonce = Nonce::from(random_bytes::<NONCE_BYTES>()?);
        let ciphertext = self
            .cipher
            .encrypt(&nonce, plaintext.as_slice())
            .map_err(|_| MailError::Store(Redacted::new("the account could not be encrypted")))?;
        let envelope = SealedFile {
            v: FORMAT_VERSION,
            nonce: STANDARD.encode(nonce),
            data: STANDARD.encode(ciphertext),
        };
        let json = serde_json::to_vec(&envelope).map_err(store_error)?;
        excubia_persist::write_secret_atomic(&path, &json).map_err(store_error)
    }

    /// `Ok(None)` means this host has no account under that label.
    pub fn load(&self, label: &str) -> Result<Option<Account>, MailError> {
        let path = self.path(label)?;
        let raw = match std::fs::read(&path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(store_error(error)),
        };
        let envelope: SealedFile = serde_json::from_slice(&raw).map_err(|_| {
            MailError::Store(Redacted::new("the account file is not a valid envelope"))
        })?;
        if envelope.v != FORMAT_VERSION {
            return Err(MailError::Store(Redacted::new(
                "the account file uses an unsupported format version",
            )));
        }
        let nonce = STANDARD
            .decode(&envelope.nonce)
            .map_err(|_| MailError::Store(Redacted::new("the account nonce is not base64")))?;
        let nonce: [u8; NONCE_BYTES] = nonce.try_into().map_err(|_| {
            MailError::Store(Redacted::new("the account nonce has an invalid length"))
        })?;
        let ciphertext = STANDARD
            .decode(&envelope.data)
            .map_err(|_| MailError::Store(Redacted::new("the account data is not base64")))?;
        let plaintext = self
            .cipher
            .decrypt(&Nonce::from(nonce), ciphertext.as_slice())
            .map_err(|_| {
                MailError::Store(Redacted::new(
                    "the account file cannot be decrypted with this master key",
                ))
            })?;
        let stored: StoredAccount = serde_json::from_slice(&plaintext).map_err(|_| {
            MailError::Store(Redacted::new("the decrypted account is not valid JSON"))
        })?;
        if stored.label != label {
            return Err(MailError::Store(Redacted::new(
                "the account file names a different label",
            )));
        }
        Ok(Some(stored.into_account()))
    }

    /// The labels of the accounts on this host, sorted. No token is read.
    pub fn labels(&self) -> Result<Vec<String>, MailError> {
        let mut labels = Vec::new();
        for entry in std::fs::read_dir(&self.dir).map_err(store_error)? {
            let name = entry.map_err(store_error)?.file_name();
            if let Some(label) = name.to_string_lossy().strip_suffix(ACCOUNT_SUFFIX) {
                labels.push(label.to_owned());
            }
        }
        labels.sort();
        Ok(labels)
    }

    /// Every account on this host, in label order.
    pub fn all(&self) -> Result<Vec<Account>, MailError> {
        let mut accounts = Vec::new();
        for label in self.labels()? {
            accounts.extend(self.load(&label)?);
        }
        Ok(accounts)
    }

    /// Forgets the account under `label`. An absent label is not an error.
    pub fn remove(&self, label: &str) -> Result<(), MailError> {
        let path = self.path(label)?;
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(store_error(error)),
        }
    }

    /// The label to save a login under for the name the person typed, and the name to show (`None`
    /// when the name already is the label, as for every account saved before free names).
    ///
    /// - An account that already shows that name keeps its label: signing in again renews it.
    /// - Otherwise the label is the name made safe (`label_for_name`), with `-2`, `-3`… added when
    ///   another account or a login in progress (`reserved`) already uses it, ignoring case because
    ///   the label is a file name and Windows does not tell «Work» from «work».
    pub fn resolve_label(
        &self,
        name: &str,
        reserved: &[String],
    ) -> Result<(String, Option<String>), MailError> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > MAX_NAME_CHARS || name.chars().any(char::is_control)
        {
            return Err(MailError::InvalidInput(Redacted::new(
                "an account name is 1-64 printable characters",
            )));
        }
        let accounts = self.names()?;
        if let Some((label, _)) = accounts
            .iter()
            .find(|(label, shown)| shown == name && !is_reserved(label, reserved))
        {
            let shown = (label != name).then(|| name.to_owned());
            return Ok((label.clone(), shown));
        }
        let base = label_for_name(name);
        let taken = |candidate: &str| {
            accounts
                .iter()
                .any(|(label, _)| label.eq_ignore_ascii_case(candidate))
                || is_reserved(candidate, reserved)
        };
        let mut label = base.clone();
        let mut n = 2u32;
        while taken(&label) {
            label = format!("{base}-{n}");
            n += 1;
        }
        let shown = (label != name).then(|| name.to_owned());
        Ok((label, shown))
    }

    /// `(label, shown name)` of every account, read from the files (no token kept).
    fn names(&self) -> Result<Vec<(String, String)>, MailError> {
        let mut out = Vec::new();
        for label in self.labels()? {
            // An unreadable file still holds its label, so a new name never lands on it.
            let shown = match self.load(&label) {
                Ok(Some(account)) => account.shown_name().to_owned(),
                _ => label.clone(),
            };
            out.push((label, shown));
        }
        Ok(out)
    }

    fn path(&self, label: &str) -> Result<PathBuf, MailError> {
        validate_label(label)?;
        Ok(self.dir.join(format!("{label}{ACCOUNT_SUFFIX}")))
    }
}

fn is_reserved(label: &str, reserved: &[String]) -> bool {
    reserved
        .iter()
        .any(|other| other.eq_ignore_ascii_case(label))
}

/// A safe label for a name the person typed: accents dropped («Correo de Ana» → `Correo-de-Ana`,
/// «Día» → `Dia`), every other run of unusual characters turned into one `-`, at most 56 bytes so
/// `-NN` still fits. A name with no usable letter («日本語») becomes `cuenta`.
pub fn label_for_name(name: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in name.trim().nfd().filter(|ch| !is_combining(*ch)) {
        if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '@') || (ch == '.' && !out.is_empty()) {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(ch);
        } else {
            pending_dash = true;
        }
    }
    let mut out: String = out.trim_matches(['.', '-']).to_owned();
    out.truncate(56);
    let out = out.trim_end_matches(['.', '-']).to_owned();
    if out.is_empty() {
        "cuenta".to_owned()
    } else {
        out
    }
}

fn is_combining(ch: char) -> bool {
    matches!(ch as u32, 0x0300..=0x036F)
}

/// The rule for an account label, which is also its file name in the store. Checked when a sign-in
/// starts, so a name the store would refuse is never found out after the user signed in at Microsoft.
pub fn validate_label(label: &str) -> Result<(), MailError> {
    let valid = !label.is_empty()
        && label.len() <= MAX_LABEL_BYTES
        && !label.starts_with('.')
        && label
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '@'));
    if valid {
        Ok(())
    } else {
        Err(MailError::InvalidInput(Redacted::new(
            "an account label is 1-64 ASCII letters, digits, '-', '_', '.' or '@' and does not start with '.'",
        )))
    }
}

#[derive(Serialize, Deserialize)]
struct StoredAccount {
    label: String,
    /// Absent in files written before free names: the label is then the name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    display_name: Option<String>,
    tenant: Tenant,
    upn: String,
    #[serde(flatten)]
    login: StoredTokens,
    /// Absent in files written before MAIL2A, which means no send consent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    send: Option<StoredTokens>,
    /// Absent in files written before F3A, which means no rules consent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rules: Option<StoredTokens>,
}

#[derive(Serialize, Deserialize)]
struct StoredTokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
}

impl From<&Tokens> for StoredTokens {
    fn from(tokens: &Tokens) -> Self {
        Self {
            access_token: tokens.access_token().to_owned(),
            refresh_token: tokens.refresh_token().map(str::to_owned),
            expires_in: tokens.expires_in(),
        }
    }
}

impl StoredTokens {
    fn into_tokens(self) -> Tokens {
        Tokens::new(
            self.access_token,
            self.refresh_token.map(Secret::new),
            self.expires_in,
        )
    }
}

impl From<&Account> for StoredAccount {
    fn from(account: &Account) -> Self {
        Self {
            label: account.label.clone(),
            display_name: account.display_name.clone(),
            tenant: account.tenant,
            upn: account.upn.clone(),
            login: StoredTokens::from(&account.tokens),
            send: account.send.as_ref().map(StoredTokens::from),
            rules: account.rules.as_ref().map(StoredTokens::from),
        }
    }
}

impl StoredAccount {
    fn into_account(self) -> Account {
        Account {
            label: self.label,
            display_name: self.display_name,
            tenant: self.tenant,
            upn: self.upn,
            tokens: self.login.into_tokens(),
            send: self.send.map(StoredTokens::into_tokens),
            rules: self.rules.map(StoredTokens::into_tokens),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct SealedFile {
    v: u8,
    nonce: String,
    data: String,
}

fn key_from_bytes(raw: &[u8]) -> Result<[u8; KEY_BYTES], MailError> {
    raw.try_into()
        .map_err(|_| MailError::Store(Redacted::new("the master key has an invalid length")))
}

fn random_bytes<const N: usize>() -> Result<[u8; N], MailError> {
    let mut bytes = [0u8; N];
    excubia_persist::fill_random(&mut bytes).map_err(store_error)?;
    Ok(bytes)
}

fn store_error(error: impl fmt::Display) -> MailError {
    MailError::Store(Redacted::new(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::StoredAccount;

    /// A file written before F3A has no `rules` field at all.
    #[test]
    fn an_account_file_written_before_the_rules_consent_has_none() {
        let old = r#"{
            "label": "trabajo",
            "tenant": "organizations",
            "upn": "ana@example.com",
            "access_token": "access",
            "refresh_token": null,
            "expires_in": 3600,
            "send": {"access_token": "send", "refresh_token": null, "expires_in": 3600}
        }"#;
        let stored: StoredAccount = serde_json::from_str(old).expect("an old account file");
        let account = stored.into_account();
        assert!(!account.rules_enabled());
        assert!(account.send_enabled());
        assert_eq!(account.tokens.access_token(), "access");
        assert_eq!(account.send.as_ref().expect("send").access_token(), "send");
    }
}
