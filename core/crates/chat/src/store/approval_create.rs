//! Creating an approval (CORE9-F). The rules and the scorer answer before the
//! write lock is taken, so a scorer that takes its 200 ms never holds the
//! database. The write then checks again what the answer depended on, and asks
//! again when the rules, the mode or the seat moved meanwhile.

use rusqlite::{params, Connection, Transaction};
use serde_json::Value;

use crate::clock::iso;
use crate::error::ChatError;
use crate::id;
use crate::model_approval::{
    max_ttl_seconds, Approval, ApprovalStatus, NewApproval, ATTACH_PATH_MAX_TTL_SECONDS,
    MAIL_ACTIONS, MAX_PENDING_PER_CONVERSATION, MAX_PENDING_STYLE_RULES,
};
use crate::model_mode::ApprovalMode;
use crate::policy::Category;
use crate::scorer::Judgement;

use super::agenda::delete_key;

/// The tool of a file outside the workspace (`excubia-host::mail_approval::ACTION`).
const ATTACH_PATH_ACTION: &str = "mail.attach_path";
use super::approval_level::ApprovalLevel;
use super::approval_mode;
use super::approval_policy::{Assessment, Placement, SCORER_ACTOR};
use super::approval_rules::{
    approval_by_id, digest_holder, frame_of, pending_in_conversation, pending_of_tool,
    project_of_seat, resolve_context, write_audit, ApprovalContext, Decider,
};
use super::approval_settle;
use super::company_id;

/// How many times a request is judged when the rules moved while the scorer
/// answered. The rules change by the operator's hand, so a retry almost always
/// lands; a run of changes is refused rather than looped on.
const MAX_JUDGEMENTS: usize = 3;

/// What a new approval depends on, read before the scorer is asked. The write
/// reads it again and places the approval only when it is unchanged.
#[derive(PartialEq)]
struct Basis {
    context: ApprovalContext,
    project_id: Option<String>,
    mode: ApprovalMode,
    assessment: Assessment,
}

/// The read side of a creation: the request is already here, or it may be
/// placed on this basis.
enum Admission {
    /// The same seat asks again, in the same task, for an action it still waits on.
    Existing(String),
    Open(Basis),
}

/// The pending question that already asks to delete the same note or contact, whatever
/// the conversation. Such an object belongs to the company, so one question stands for
/// it. Each request carries its own digest, so the digest cannot find it.
fn pending_delete(connection: &Connection, new: &NewApproval) -> Result<Option<String>, ChatError> {
    let Some(key) = delete_key(&new.tool) else {
        return Ok(None);
    };
    let Some(object) = new
        .payload_redacted
        .as_ref()
        .and_then(|payload| payload[key].as_str())
    else {
        return Ok(None);
    };
    let mut statement = connection.prepare(
        "SELECT id, payload_redacted FROM approval
          WHERE tool = ?1 AND status = 'pending' AND seat_id IS NULL",
    )?;
    let rows = statement.query_map([new.tool.as_str()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
    })?;
    for row in rows {
        let (approval_id, payload) = row?;
        let asks_for_object = payload
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .is_some_and(|payload| payload[key].as_str() == Some(object));
        if asks_for_object {
            return Ok(Some(approval_id));
        }
    }
    Ok(None)
}

impl super::ChatStore {
    /// Create one approval in `pending` (or decided by the policy). The digest
    /// is the identity of the action: a digest that already exists is never
    /// approved twice.
    pub fn create_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.create_approval_with_headline(new, None)
    }

    /// The same creation, with the tool's one-line description of the action, which
    /// is stored with the row. The caller bounds it (`headline_of`).
    pub fn create_approval_with_headline(
        &self,
        new: NewApproval,
        headline: Option<&str>,
    ) -> Result<Approval, ChatError> {
        // A mail action is placed by the host with its own category; a caller cannot file one.
        if MAIL_ACTIONS.contains(&new.tool.as_str()) {
            return Err(ChatError::ApprovalScopeDenied);
        }
        let approval = self.create_placed(new, None, headline)?;
        self.apply_task_grant(approval)
    }

    /// Create an approval that reaches outside the workspace (MAIL1D §0). Its
    /// category is set by the host, whatever the seat and its project: the
    /// rules send it to the operator, so no agent can decide it.
    pub fn create_outside_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.expire_now()?;
        // Each attach is its own question: the same file may go to another draft, or be
        // asked again after the card expired unanswered.
        self.hold_mail_digest(&new.action_digest, true)?;
        self.create_placed(new, Some(Category::OutsideWorkspace), None)
    }

    /// Create the question for deleting user data, such as a note (F2). Forced to
    /// `DeleteUserData`, which no rule reaches: the operator's device decides it,
    /// never the lead.
    pub fn create_delete_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.expire_now()?;
        self.create_placed(new, Some(Category::DeleteUserData), None)
    }

    /// Create the question for linking a GitHub account (GITHUB-INTEGRACION). Forced to
    /// `Credentials`, which no rule reaches: only the operator's device decides it.
    pub fn create_github_link_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.expire_now()?;
        self.retire_ended_digest(&new.action_digest)?;
        self.create_placed(new, Some(Category::Credentials), None)
    }

    /// Frees the digest of an ended question, so the same purpose can ask again. The purpose's
    /// digest is fixed, and the column is unique: an expired, consumed or denied row would
    /// block every later question. The row keeps its audit under `{digest}#{status}:{id}`; the
    /// host finds its history by that prefix. A pending or approved row keeps its digest, so
    /// the host shares that question instead.
    fn retire_ended_digest(&self, digest: &str) -> Result<(), ChatError> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        if let Some(holder) = digest_holder(&transaction, digest)? {
            let open = holder.status == ApprovalStatus::Pending.as_str()
                || holder.status == ApprovalStatus::Approved.as_str();
            if !open {
                transaction.execute(
                    "UPDATE approval SET action_digest = ?1 WHERE id = ?2",
                    params![
                        format!("{digest}#{}:{}", holder.status, holder.id),
                        holder.id
                    ],
                )?;
            }
        }
        transaction.commit()?;
        Ok(())
    }

    /// Create the question for sending one mail (MAIL2A). Forced to `MailSend`,
    /// which is never delegable: only a device with APPROVE can let it through.
    pub fn create_mail_send_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.create_mail_approval(new, Category::MailSend)
    }

    /// Create the question for a batch of mail moves (F2b-1). Forced to
    /// `MailOrganize`: one approval covers the whole batch, and only a device
    /// with APPROVE can let it through.
    pub fn create_mail_organize_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.create_mail_approval(new, Category::MailOrganize)
    }

    /// Create the question for one mailbox rule (F3B). Forced to `MailRule`:
    /// one approval covers one rule, and only a device with APPROVE can let it
    /// through.
    pub fn create_mail_rule_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.create_mail_approval(new, Category::MailRule)
    }

    /// Create the question for one line of the writing rules (RFC estilo-aprendido §3).
    /// Forced to `StyleRule`: only a device with APPROVE can let it through.
    pub fn create_style_rule_approval(&self, new: NewApproval) -> Result<Approval, ChatError> {
        self.expire_now()?;
        self.create_placed(new, Some(Category::StyleRule), None)
    }

    fn create_mail_approval(
        &self,
        new: NewApproval,
        category: Category,
    ) -> Result<Approval, ChatError> {
        self.expire_now()?;
        self.hold_mail_digest(&new.action_digest, false)?;
        self.create_placed(new, Some(category), None)
    }

    /// Decides what an earlier mail question on the same content leaves behind
    /// (MAILUX-HOST §C). An expired one can no longer be answered, so it lets the
    /// content be asked again: its digest is renamed, which frees the unique index
    /// and keeps the digest in its audit lines. A denied one refuses the content
    /// until the draft changes. Anything else keeps the content held as before,
    /// except a spent one when `reask_spent`: then it is renamed like an expired one.
    fn hold_mail_digest(&self, digest: &str, reask_spent: bool) -> Result<(), ChatError> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        if let Some(holder) = digest_holder(&transaction, digest)? {
            let spent = reask_spent && holder.status == ApprovalStatus::Consumed.as_str();
            if spent || holder.status == ApprovalStatus::Expired.as_str() {
                transaction.execute(
                    "UPDATE approval SET action_digest = ?1 WHERE id = ?2",
                    params![
                        format!("{digest}#{}:{}", holder.status, holder.id),
                        holder.id
                    ],
                )?;
            } else if holder.status == ApprovalStatus::Denied.as_str() {
                return Err(ChatError::ApprovalDigestRefused);
            }
        }
        transaction.commit()?;
        Ok(())
    }

    /// `reach` is the category the host forces on the action, when it knows
    /// one the payload cannot show. `None` leaves the category to the payload.
    fn create_placed(
        &self,
        new: NewApproval,
        reach: Option<Category>,
        headline: Option<&str>,
    ) -> Result<Approval, ChatError> {
        self.expire_now()?;
        for _ in 0..MAX_JUDGEMENTS {
            let basis = match self.read_admission(&new, reach)? {
                Admission::Existing(approval_id) => return self.approval(&approval_id),
                Admission::Open(basis) => basis,
            };
            let judged = self.judge(&basis.assessment, &new);
            if let Some(approval_id) = self.place(&new, &basis, judged, reach, headline)? {
                return self.approval(&approval_id);
            }
        }
        Err(ChatError::ApprovalRaced)
    }

    fn read_admission(
        &self,
        new: &NewApproval,
        reach: Option<Category>,
    ) -> Result<Admission, ChatError> {
        let connection = self.lock();
        self.admit(&connection, new, reach)
    }


    /// What a creation depends on, read from `connection`. A digest held by the
    /// same seat's pending approval answers with that approval; a digest held by
    /// anyone else, or a full conversation, is refused.
    fn admit(
        &self,
        connection: &Connection,
        new: &NewApproval,
        reach: Option<Category>,
    ) -> Result<Admission, ChatError> {
        let context = resolve_context(connection, new)?;
        let seat = seat_of(&context, new);
        if let Some(holder) = digest_holder(connection, &new.action_digest)? {
            // Shared only inside the same task scope: the row's delegation is its
            // permission context and its audit, so another task's row is never reused.
            // A row of a finished task (its CLI may still run) is refused, not moved.
            if holder.status == ApprovalStatus::Pending.as_str()
                && holder.seat_id.as_deref() == seat.as_deref()
            {
                if holder.delegation_id == context.delegation_id {
                    return Ok(Admission::Existing(holder.id));
                }
                return Err(ChatError::ApprovalDigestReused);
            }
            return Err(ChatError::ApprovalDigestReused);
        }
        if let Some(approval_id) = pending_delete(connection, new)? {
            return Ok(Admission::Existing(approval_id));
        }
        // Writing-rule questions have their own room, so Alfred's batch of proposals fits.
        let full = match reach {
            Some(Category::StyleRule) => {
                pending_of_tool(connection, context.conversation_id.as_deref(), &new.tool)?
                    >= MAX_PENDING_STYLE_RULES
            }
            _ => {
                pending_in_conversation(connection, context.conversation_id.as_deref())?
                    >= MAX_PENDING_PER_CONVERSATION
            }
        };
        if full {
            return Err(ChatError::ApprovalLimit);
        }
        let assessment = self.assess(connection, new, seat.as_deref(), reach)?;
        let project_id = match seat.as_deref() {
            Some(seat) => project_of_seat(connection, seat)?,
            None => None,
        };
        let mode = approval_mode::effective(connection, project_id.as_deref())?;
        Ok(Admission::Open(Basis {
            context,
            project_id,
            mode,
            assessment,
        }))
    }

    /// Write the approval if the basis still holds. `None` when the rules, the
    /// mode or the seat moved since the basis was read: nothing is written and
    /// the request is judged again.
    fn place(
        &self,
        new: &NewApproval,
        basis: &Basis,
        judged: Option<(Judgement, bool)>,
        reach: Option<Category>,
        headline: Option<&str>,
    ) -> Result<Option<String>, ChatError> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let fresh = match self.admit(&transaction, new, reach)? {
            Admission::Existing(approval_id) => return Ok(Some(approval_id)),
            Admission::Open(fresh) => fresh,
        };
        if fresh != *basis {
            return Ok(None);
        }
        let now_ms = self.now_ms();
        let now = iso(now_ms);
        let mut placement = Placement::of(&basis.assessment.verdict, basis.assessment.risk);
        if let Some((judgement, approves)) = judged {
            placement = placement.scored(judgement, approves);
        }
        let mut placement = placement.under(basis.mode);
        let max_ttl = if new.tool == ATTACH_PATH_ACTION {
            ATTACH_PATH_MAX_TTL_SECONDS
        } else {
            max_ttl_seconds(reach)
        };
        let ttl_seconds = i64::from(new.ttl_seconds.clamp(1, max_ttl));
        // Provisional until a UI shows the card: the TTL runs from `shown_at` (v29).
        let expires_ms = now_ms + ttl_seconds * 1000;
        approval_settle::route(
            &transaction,
            &mut placement,
            basis.project_id.as_deref(),
            seat_of(&basis.context, new).as_deref(),
            basis.context.conversation_id.is_some(),
            now_ms,
            expires_ms,
        )?;
        let approval_id = id::new_id("apr");
        insert_approval(
            &transaction,
            &approval_id,
            new,
            &basis.context,
            &placement,
            (&iso(expires_ms), &now),
            headline,
            ttl_seconds,
            basis.assessment.category,
        )?;
        if let Some(rule) = &placement.rule {
            let decider = Decider {
                kind: "policy",
                id: rule,
                level: Some(placement.level.as_str()),
                reason: None,
                scorer_version: None,
            };
            write_audit(
                &transaction,
                &approval_id,
                &new.action_digest,
                &decider,
                placement.status.as_str(),
                &now,
            )?;
        }
        if let Some(judgement) = &placement.judgement {
            // An escalated scorer row is audited as `escalated`: it is not
            // pending, the request climbs to the lead.
            let decision = if placement.status.is_pending() {
                "escalated"
            } else {
                placement.status.as_str()
            };
            let decider = Decider {
                kind: "scorer",
                id: SCORER_ACTOR,
                level: Some(ApprovalLevel::Scorer.as_str()),
                reason: placement.reason,
                scorer_version: Some(judgement.version()),
            };
            write_audit(
                &transaction,
                &approval_id,
                &new.action_digest,
                &decider,
                decision,
                &now,
            )?;
        }
        // Pending or decided, the conversation sees the approval at once.
        let created_row = approval_by_id(&transaction, &approval_id)?;
        approval_settle::record_timeline_line(&transaction, &created_row)?;
        let change = if placement.status.is_pending() {
            "created"
        } else {
            "decided"
        };
        let frame = frame_of(&transaction, &approval_id, change)?;
        transaction.commit()?;
        self.publish(frame);
        Ok(Some(approval_id))
    }
}

fn seat_of(context: &ApprovalContext, new: &NewApproval) -> Option<String> {
    context.seat_id.clone().or_else(|| new.seat_id.clone())
}

/// The row of a new approval, placed where the policy and the routing put it.
fn insert_approval(
    transaction: &Transaction<'_>,
    approval_id: &str,
    new: &NewApproval,
    context: &ApprovalContext,
    placement: &Placement,
    (deadline, now): (&str, &str),
    headline: Option<&str>,
    ttl_seconds: i64,
    category: Option<Category>,
) -> Result<(), ChatError> {
    let paths = serde_json::to_string(&new.paths).map_err(ChatError::from)?;
    let payload = new.payload_redacted.as_ref().map(|value| value.to_string());
    let decider = placement.decider();
    let decided_at = decider.map(|_| now);
    let decider_kind = decider.map(|(kind, _)| kind);
    let decider_id = decider.map(|(_, id)| id);
    let risk_score = placement.judgement.as_ref().and_then(Judgement::risk_score);
    let scorer_version = placement.judgement.as_ref().map(Judgement::version);
    transaction.execute(
        "INSERT INTO approval
            (id, company_id, conversation_id, delegation_id, seat_id, agent_label, run_id,
             pane_id, kind, tool, summary, cwd, paths_json, risk, action_digest,
             payload_redacted, status, scope, expires_at, decided_at, decider_kind,
             decider_id, level, escalated_from, reason, level_expires_at, risk_score,
             scorer_version, created_at, updated_at, headline, ttl_seconds, category)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
                 'once', ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?28, ?29, ?30, ?31)",
        params![
            approval_id,
            company_id(transaction)?,
            context.conversation_id,
            context.delegation_id,
            seat_of(context, new),
            new.agent_label,
            new.run_id,
            new.pane_id,
            new.kind.as_str(),
            new.tool,
            new.summary,
            new.cwd,
            paths,
            placement.risk.as_str(),
            new.action_digest,
            payload,
            placement.status.as_str(),
            deadline,
            decided_at,
            decider_kind,
            decider_id,
            placement.level.as_str(),
            placement.escalated_from.map(ApprovalLevel::as_str),
            placement.reason,
            placement.level_expires_at,
            risk_score,
            scorer_version,
            now,
            headline,
            ttl_seconds,
            category.map(Category::as_str)
        ],
    )?;
    Ok(())
}
