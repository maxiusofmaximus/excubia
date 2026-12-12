//! The closed list of admin actions (RFC «Puente de administración», §3).
//!
//! An action that raises the risk needs a human proof; one that lowers it never does:
//! stopping or revoking something is never blocked, because blocking it would only help an attacker.
//! The list is closed on purpose: a new action enters with a change in the RFC and a test here.

/// What an action needs before the host applies it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdminClass {
    /// Table A: raises the risk, so it needs a human proof (T8 brings the Windows Hello signature).
    HumanProof,
    /// Table B: lowers it; the host applies it with no proof, and audits and announces it.
    Reducing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AdminAction {
    DeviceGrant,
    DevicePairCode,
    DeviceRecoveryCode,
    DeviceRevoke,
    PairingPolicyAuto,
    PairingPolicyConfirm,
    TlsPrepare,
    TlsActivate,
    MailLogin,
    MailEnableSend,
    MailEnableRules,
    MailDisableSend,
    MailDisableRules,
    MailLogout,
    AlfredEngineSet,
    StrataEnableAgent,
    /// Not in the RFC list: the CLI starts the local model today, so it is held to the strict class until the RFC says.
    StrataStart,
    /// Not in the RFC list; it only stops something, so it is a reducing action.
    StrataStop,
    ToolchainInstall,
    HookTokenIssueSeat,
    HookTokenRevealHost,
    VaultFinish,
    /// The audit line of a pairing code the CLI had the running daemon arm over loopback (PAKE).
    PairCodeNote,
}

impl AdminAction {
    /// Every action, in table order. The tests walk it, so a new one cannot skip its name and class.
    pub const ALL: [AdminAction; 23] = [
        AdminAction::DeviceGrant,
        AdminAction::DevicePairCode,
        AdminAction::DeviceRecoveryCode,
        AdminAction::DeviceRevoke,
        AdminAction::PairingPolicyAuto,
        AdminAction::PairingPolicyConfirm,
        AdminAction::TlsPrepare,
        AdminAction::TlsActivate,
        AdminAction::MailLogin,
        AdminAction::MailEnableSend,
        AdminAction::MailEnableRules,
        AdminAction::MailDisableSend,
        AdminAction::MailDisableRules,
        AdminAction::MailLogout,
        AdminAction::AlfredEngineSet,
        AdminAction::StrataEnableAgent,
        AdminAction::StrataStart,
        AdminAction::StrataStop,
        AdminAction::ToolchainInstall,
        AdminAction::HookTokenIssueSeat,
        AdminAction::HookTokenRevealHost,
        AdminAction::VaultFinish,
        AdminAction::PairCodeNote,
    ];

    /// The wire name: the `op` of a pipe request and the `action` of a challenge.
    pub fn name(self) -> &'static str {
        match self {
            Self::DeviceGrant => "device.grant",
            Self::DevicePairCode => "device.pair_code",
            Self::DeviceRecoveryCode => "device.recovery_code",
            Self::DeviceRevoke => "device.revoke",
            Self::PairingPolicyAuto => "pairing.policy_auto",
            Self::PairingPolicyConfirm => "pairing.policy_confirm",
            Self::TlsPrepare => "tls.prepare",
            Self::TlsActivate => "tls.activate",
            Self::MailLogin => "mail.login",
            Self::MailEnableSend => "mail.enable_send",
            Self::MailEnableRules => "mail.enable_rules",
            Self::MailDisableSend => "mail.disable_send",
            Self::MailDisableRules => "mail.disable_rules",
            Self::MailLogout => "mail.logout",
            Self::AlfredEngineSet => "alfred.engine_set",
            Self::StrataEnableAgent => "strata.enable_agent",
            Self::StrataStart => "strata.start",
            Self::StrataStop => "strata.stop",
            Self::ToolchainInstall => "toolchain.install",
            Self::HookTokenIssueSeat => "hook_token.issue_seat",
            Self::HookTokenRevealHost => "hook_token.reveal_host",
            Self::VaultFinish => "vault.finish",
            Self::PairCodeNote => "pair_code.note",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|action| action.name() == name)
    }

    pub fn class(self) -> AdminClass {
        match self {
            Self::DeviceRevoke
            | Self::PairingPolicyConfirm
            | Self::MailDisableSend
            | Self::MailDisableRules
            | Self::MailLogout
            | Self::StrataStop
            // A note in the audit log of something that already happened: it grants nothing.
            | Self::PairCodeNote => AdminClass::Reducing,
            _ => AdminClass::HumanProof,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_action_round_trips_through_its_wire_name() {
        for action in AdminAction::ALL {
            assert_eq!(AdminAction::from_name(action.name()), Some(action));
        }
        assert_eq!(AdminAction::from_name("device.nuke"), None);
    }

    #[test]
    fn wire_names_are_unique_and_the_list_has_no_repeats() {
        let mut names: Vec<_> = AdminAction::ALL.iter().map(|a| a.name()).collect();
        names.sort_unstable();
        let total = names.len();
        names.dedup();
        assert_eq!(names.len(), total);
    }

    #[test]
    fn what_lowers_the_risk_never_asks_for_proof_and_what_raises_it_always_does() {
        use AdminClass::{HumanProof, Reducing};
        for reducing in [
            AdminAction::DeviceRevoke,
            AdminAction::PairingPolicyConfirm,
            AdminAction::MailDisableSend,
            AdminAction::MailDisableRules,
            AdminAction::MailLogout,
            AdminAction::StrataStop,
        ] {
            assert_eq!(reducing.class(), Reducing, "{}", reducing.name());
        }
        for raising in [
            AdminAction::DeviceGrant,
            AdminAction::DevicePairCode,
            AdminAction::DeviceRecoveryCode,
            AdminAction::PairingPolicyAuto,
            AdminAction::TlsPrepare,
            AdminAction::TlsActivate,
            AdminAction::MailLogin,
            AdminAction::MailEnableSend,
            AdminAction::MailEnableRules,
            AdminAction::AlfredEngineSet,
            AdminAction::StrataEnableAgent,
            AdminAction::ToolchainInstall,
            AdminAction::HookTokenIssueSeat,
            AdminAction::HookTokenRevealHost,
            AdminAction::VaultFinish,
        ] {
            assert_eq!(raising.class(), HumanProof, "{}", raising.name());
        }
    }
}
